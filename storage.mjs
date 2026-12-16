import pg from 'pg';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { initAuthCreds, BufferJSON, proto } from '@whiskeysockets/baileys';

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
 await pool.query('CREATE TABLE IF NOT EXISTS wa_mcp_state (id text PRIMARY KEY, payload bytea NOT NULL)');
 async function get(id){const r=await pool.query('SELECT payload FROM wa_mcp_state WHERE id=$1',[id]);return r.rowCount?decrypt(r.rows[0].payload,id):null;}
 async function put(client,id,value){if(value==null)await client.query('DELETE FROM wa_mcp_state WHERE id=$1',[id]);else await client.query('INSERT INTO wa_mcp_state(id,payload) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload',[id,encrypt(value,id)]);}
 const probe='probe:'+randomBytes(16).toString('hex');
 try{await put(pool,probe,{ok:true});if(!(await get(probe))?.ok)throw new Error('Storage probe failed');}finally{await put(pool,probe,null);}
 const creds=(await get('creds'))||initAuthCreds();
 return {state:{creds,keys:{async get(type,ids){const out={};for(const id of ids){let v=await get('key:'+type+':'+id);if(v&&type==='app-state-sync-key')v=proto.Message.AppStateSyncKeyData.fromObject(v);out[id]=v;}return out;},async set(data){const c=await pool.connect();try{await c.query('BEGIN');for(const [type,entries] of Object.entries(data))for(const [id,value] of Object.entries(entries))await put(c,'key:'+type+':'+id,value);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}}},saveCreds:()=>put(pool,'creds',creds),close:()=>pool.end()};
}
