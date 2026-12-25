import pg from 'pg';
import {createBusinessStore} from './business.mjs';
import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { initAuthCreds, BufferJSON, proto } from '@whiskeysockets/baileys';

const instance=randomBytes(24).toString('hex');
export async function openStorage({pool:providedPool,businessMode=false,instanceOrigin}={}){
 const key=Buffer.from(process.env.STORAGE_KEY||'','base64');
 if(key.length!==32||!process.env.DATABASE_URL)throw new Error('Storage configuration missing');
 const pool=providedPool||new pg.Pool({connectionString:process.env.DATABASE_URL,max:2,connectionTimeoutMillis:10000});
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
 // Message identity is keyed, and chat, text, name and message ID are encrypted.
 // Timestamp is the only clear metadata, to support chronological pagination.
 await pool.query('SELECT id,ts,payload FROM public.wa_mcp_messages LIMIT 0');
 if(businessMode){
  if(!instanceOrigin)throw Error('Business origin missing');
  const c=await pool.connect();
  try{
   await c.query('BEGIN');
   await c.query("SELECT pg_advisory_xact_lock(hashtext('wa-business-instance'))");
   const row=(await c.query('SELECT origin FROM public.wa_business_instance WHERE id=1')).rows[0];
   if(row&&row.origin!==instanceOrigin)throw Error('Database belongs to a different business instance');
   if(!row){
    const existing=(await c.query('SELECT EXISTS(SELECT 1 FROM public.wa_mcp_state) OR EXISTS(SELECT 1 FROM public.wa_mcp_messages) AS occupied')).rows[0];
    if(existing?.occupied)throw Error('Business mode requires a fresh isolated database');
    await c.query('INSERT INTO public.wa_business_instance(id,origin) VALUES(1,$1)',[instanceOrigin]);
   }
   await c.query('COMMIT');
  }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
 }

 const messageId=id=>createHmac('sha256',key).update('message:'+id).digest('hex');
 const decodeMessage=row=>decrypt(row.payload,'message:'+row.id);
 // Reversible end-to-end probe of the archive table, without retaining test records.
 const probeClient=await pool.connect();
 try{
  await probeClient.query('BEGIN');
  const id=messageId('probe:'+randomBytes(16).toString('hex'));
  await probeClient.query('INSERT INTO public.wa_mcp_messages(id,ts,payload) VALUES($1,$2,$3)',[id,1,encrypt({ok:true},'message:'+id)]);
  const row=(await probeClient.query('SELECT id,payload FROM public.wa_mcp_messages WHERE id=$1',[id])).rows[0];
  if(!row||!decodeMessage(row).ok)throw Error('Message archive probe failed');
 }finally{try{await probeClient.query('ROLLBACK')}finally{probeClient.release()}}
 const history={
  async save(entries){
   if(!entries.length)return;
   const values=[],placeholders=[];
   for(const [id,m] of entries){
    const k=messageId(id),n=values.length;
    values.push(k,m.timestamp,encrypt({id,...m},'message:'+k));
    placeholders.push('($'+(n+1)+',$'+(n+2)+',$'+(n+3)+')');
   }
   await pool.query('INSERT INTO public.wa_mcp_messages(id,ts,payload) VALUES '+placeholders.join(',')+' ON CONFLICT(id) DO UPDATE SET ts=EXCLUDED.ts,payload=EXCLUDED.payload',values);
  },
  async latest(limit=3000){
   const r=await pool.query('SELECT id,payload FROM public.wa_mcp_messages ORDER BY ts DESC,id DESC LIMIT $1',[limit]);
   return r.rows.map(decodeMessage);
  },
  // Bootstrap contact names from the existing encrypted archive, newest first.
  async contactSeeds(){
   let cursor=null,scanned=0;const seen=new Map();
   while(scanned<50000){
    const sql=cursor?'SELECT id,ts,payload FROM public.wa_mcp_messages WHERE (ts,id)<($1,$2) ORDER BY ts DESC,id DESC LIMIT 250':'SELECT id,ts,payload FROM public.wa_mcp_messages ORDER BY ts DESC,id DESC LIMIT 250';
    const r=await pool.query(sql,cursor||[]);
    for(const row of r.rows){
     const m=decodeMessage(row);scanned++;
     if(m.fromMe||!m.name)continue;
     const id=/@(lid|s\.whatsapp\.net)$/.test(m.chat)?m.chat:m.key?.participant;
     if(id&&!seen.has(id))seen.set(id,{chat:m.chat,key:m.key,name:m.name,fromMe:false});
    }
    if(r.rows.length<250)break;
    const last=r.rows.at(-1);cursor=[last.ts,last.id];
   }
   return [...seen.values()];
  },
  async count(){return Number((await pool.query('SELECT count(*) AS n FROM public.wa_mcp_messages')).rows[0].n)},
  async search(query,limit){
   let cursor=null,out=[],scanned=0;
   const needle=query.toLowerCase();
   while(out.length<limit&&scanned<50000){
    const sql=cursor?'SELECT id,ts,payload FROM public.wa_mcp_messages WHERE (ts,id)<($1,$2) ORDER BY ts DESC,id DESC LIMIT 250':'SELECT id,ts,payload FROM public.wa_mcp_messages ORDER BY ts DESC,id DESC LIMIT 250';
    const r=await pool.query(sql,cursor||[]);
    for(const row of r.rows){
     const m=decodeMessage(row);scanned++;
     if((m.text+' '+m.name+' '+m.chat).toLowerCase().includes(needle)){
      const {id,key,...display}=m;out.push(display);if(out.length===limit)break;
     }
    }
    if(r.rows.length<250)break;
    const last=r.rows.at(-1);cursor=[last.ts,last.id];
   }
   return out;
  }
 };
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
 const outbox={
  async reserve(requestId,record){
   const id='send:'+createHmac('sha256',key).update(requestId).digest('hex');
   const r=await pool.query('INSERT INTO public.wa_mcp_state(id,payload) VALUES($1,$2) ON CONFLICT(id) DO NOTHING RETURNING id',[id,encrypt(record,id)]);
   return r.rowCount?{fresh:true,id}:{fresh:false,id,record:await get(id)};
  },
  async complete(id,record){await put(pool,id,record)}
 };
 const business=businessMode?createBusinessStore({pool,key,encrypt,decrypt}):null;
 if(businessMode)await pool.query('SELECT id,ts,status,payload FROM public.wa_business_inbox LIMIT 0');
 const contacts={load:()=>get('contacts:v1'),save:value=>put(pool,'contacts:v1',value)};
 const profile={load:()=>get('business:profile'),save:value=>put(pool,'business:profile',value)};
 return {claim,reload,oauth,profile,history,outbox,contacts,business,state:{creds,keys:{async get(type,ids){const out={};for(const id of ids){let v=await get('key:'+type+':'+id);if(v&&type==='app-state-sync-key')v=proto.Message.AppStateSyncKeyData.fromObject(v);out[id]=v;}return out;},async set(data){const c=await pool.connect();try{await c.query('BEGIN');for(const [type,entries] of Object.entries(data))for(const [id,value] of Object.entries(entries))await put(c,'key:'+type+':'+id,value);await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}}},saveCreds:()=>put(pool,'creds',creds),close:()=>pool.end()};
}



