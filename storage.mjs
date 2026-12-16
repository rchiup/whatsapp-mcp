import pg from 'pg';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { initAuthCreds, BufferJSON, proto } from '@whiskeysockets/baileys';

const instance=randomBytes(24).toString('hex');
export async function openStorage(){
 const key=Buffer.from(process.env.STORAGE_KEY||'','base64');
 if(key.length!==32||!process.env.DATABASE_URL)throw new Error('Storage configuration missing');
 const pool=new pg.Pool({connectionString:process.env.DATABASE_URL,max:2,connectionTimeoutMillis:10000});
 function encrypt(value,id){
  const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);
  c.setAAD(Buffer.from(id));
  return Buffer.concat([iv,c.update(JSON.stringify(value,BufferJSON.replacer),'utf8'),c.final(),c.getAuthTag()]);
 }
 function decrypt(buf,id){
  const c=createDecipheriv('aes-256-gcm',key,buf.subarray(0,12));
  c.setAAD(Buffer.from(id));c.setAuthTag(buf.subarray(-16));
  return JSON.parse(Buffer.concat([c.update(buf.subarray(12,-16)),c.final()]).toString('utf8'),BufferJSON.reviver);
 }
 await pool.query('SELECT id FROM public.wa_mcp_state LIMIT 0');
 async function get(id){const r=await pool.query('SELECT payload FROM wa_mcp_state WHERE id=$1',[id]);return r.rowCount?decrypt(r.rows[0].payload,id):null;}
 async function put(client,id,value){if(value==null)await client.query('DELETE FROM wa_mcp_state WHERE id=$1',[id]);else await client.query('INSERT INTO wa_mcp_state(id,payload) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload',[id,encrypt(value,id)]);}
 const probe='probe:'+randomBytes(16).toString('hex');
 try{await put(pool,probe,{ok:true});if(!(await get(probe))?.ok)throw new Error('Storage probe failed');}finally{await put(pool,probe,null);}
 // OAuth records are encrypted with the same key, but isolated from WA credentials.
 const oauthId=(kind,id)=>typeof id==='string'&&/^[A-Za-z0-9_-]{43}$/.test(id)?'oauth:'+kind+':'+id:null;
 const current=v=>v&&Number.isFinite(v.exp)&&v.exp>Date.now()?v:null;
 const oauth={
  async get(kind,id){const k=oauthId(kind,id);return k?current(await get(k)):null;},
  async take(kind,id){const k=oauthId(kind,id);if(!k)return null;const r=await pool.query('DELETE FROM wa_mcp_state WHERE id=$1 RETURNING payload',[k]);return r.rowCount?current(decrypt(r.rows[0].payload,k)):null;},
  async save(kind,id,value){
   const k=oauthId(kind,id);if(!k)throw new Error('Invalid OAuth key');
   const c=await pool.connect();
   try{
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',['wa_mcp_oauth:'+kind]);
    const r=await c.query('SELECT id,payload FROM wa_mcp_state WHERE id LIKE $1',['oauth:'+kind+':%']);
    let count=0;
    for(const row of r.rows){if(current(decrypt(row.payload,row.id)))count++;else await put(c,row.id,null);}
    if(count>=100){await c.query('COMMIT');return false;}
    await put(c,k,value);await c.query('COMMIT');return true;
   }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
  }
 };
 pool.on('error',()=>console.warn('Storage idle connection error'));
 const creds=(await get('creds'))||initAuthCreds();
 // A transaction lock works through pooled Neon connections.
 async function claim(){
  const c=await pool.connect(),id='lease:wa-receiver';
  try{
   await c.query('BEGIN');
   await c.query("SET LOCAL statement_timeout='5s'");
   await c.query("SELECT pg_advisory_xact_lock(hashtext('wa-receiver'))");
   const row=(await c.query('SELECT extract(epoch FROM clock_timestamp())::bigint AS ts,(SELECT payload FROM wa_mcp_state WHERE id=$1) AS payload',[id])).rows[0];
   const old=row.payload?decrypt(row.payload,id):null,now=Number(row.ts);
   const ok=!old||old.instance===instance||old.until<=now;
   if(ok)await put(c,id,{instance,until:now+90});
   await c.query('COMMIT');return ok;
  }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
 }
 async function reload(){const saved=await get('creds');if(saved)Object.assign(creds,saved)}
 return {claim,reload,oauth,state:{creds,keys:{async get(type,ids){const out={};for(const id of ids){let v=await get('key:'+type+':'+id);if(v&&type==='app-state-sync-key')v=proto.Message.AppStateSyncKeyData.fromObject(v);out[id]=v;}return out;},async set(data){const c=await pool.connect();try{await c.query('BEGIN');for(const [type,entries] of Object.entries(data))for(const [id,value] of Object.entries(entries))await put(c,'key:'+type+':'+id,value);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}}},saveCreds:()=>put(pool,'creds',creds),close:()=>pool.end()};
}
