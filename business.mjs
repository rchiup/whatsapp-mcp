import { createHmac, randomUUID } from 'node:crypto';

export const directChat = id => typeof id==='string' && /^\d{1,24}@(s\.whatsapp\.net|lid)$/.test(id);
const validText = text => typeof text==='string' && text.trim().length>0 && text.length<=2000;
const validId = id => typeof id==='string' && /^[a-f0-9]{64}$/.test(id);

// The pilot deliberately ignores history sync, groups, status, media and expired messages.
export function businessEvent(m, now=Date.now()) {
 const chat=m?.key?.remoteJid, id=m?.key?.id, ts=Number(m?.messageTimestamp);
 if(!directChat(chat)||typeof id!=='string'||id.length>200||!Number.isSafeInteger(ts)||ts<now/1000-86400||ts>now/1000+300)return null;
 const b=m.message;
 if(!b||b.ephemeralMessage||b.viewOnceMessage||b.viewOnceMessageV2||b.viewOnceMessageV2Extension||b.messageContextInfo?.expiration||b.extendedTextMessage?.contextInfo?.expiration)return null;
 const text=b.conversation??b.extendedTextMessage?.text;
 // Non-text outbound activity still closes pending conversations to avoid bot/human conflicts.
 if(typeof text!=='string'&&!m.key.fromMe)return null;
 if(typeof text==='string'&&!text.trim())return null;
 return {chat,id,ts,fromMe:!!m.key.fromMe,text:typeof text==='string'?text.slice(0,4000):'[Mensaje no textual enviado por el negocio]',name:String(m.pushName||'').slice(0,120)};
}

export function updateThread(old,event,revision=randomUUID()) {
 if(old && (old.seen.includes(event.id)||event.ts<old.lastTs))return null;
 const context=[...(old?.context||[]),{fromMe:event.fromMe,text:event.text,ts:event.ts}].slice(-8);
 // An echo of our own in-flight reply must not erase its reservation.
 const status=event.fromMe?(old?.status==='attempted'?'attempted':'handled'):'pending';
 return {chat:event.chat,name:!event.fromMe?event.name:(old?.name||''),lastTs:event.ts,
  seen:[...(old?.seen||[]),event.id].slice(-100),context,status,
  revision:status==='attempted'?old.revision:revision};
}

export function createBusinessStore({pool,key,encrypt,decrypt}) {
 const keyFor=chat=>createHmac('sha256',key).update('business:chat:'+chat).digest('hex');
 const decode=row=>decrypt(row.payload,'business:'+row.id);
 async function atomic(id,fn) {
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',['business:'+id]);
   const row=(await client.query('SELECT id,payload FROM public.wa_business_inbox WHERE id=$1',[id])).rows[0];
   const out=await fn(row?decode(row):null);
   if(out?.record){const v=out.record;await client.query('INSERT INTO public.wa_business_inbox(id,ts,status,payload) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET ts=EXCLUDED.ts,status=EXCLUDED.status,payload=EXCLUDED.payload',[id,v.lastTs,v.status,encrypt(v,'business:'+id)])}
   await client.query('COMMIT');
   return out?.result;
  }catch(e){try{await client.query('ROLLBACK')}catch{}throw e}finally{client.release()}
 }
 return {
  async capture(event){
   if(!event)return;
   return atomic(keyFor(event.chat),old=>({record:updateThread(old,event)}));
  },
  async list(limit=10,status='pending'){
   const rows=(await pool.query('SELECT id,payload FROM public.wa_business_inbox WHERE status=$1 AND ts >= $2 ORDER BY ts ASC,id ASC LIMIT $3',[status,Math.floor(Date.now()/1000)-86400,limit])).rows;
   return rows.map(row=>{const v=decode(row);return {thread_id:row.id,revision:v.revision,customer:v.name,context:v.context,status:v.status,reason:v.reason??null}});
  },
  async reserve(id,revision,text,mode){
   if(!validId(id)||typeof revision!=='string'||!validText(text))return {ok:false,status:'invalid_request'};
   return atomic(id,old=>{
    if(!old||old.revision!==revision||old.status!=='pending'||old.lastTs<Date.now()/1000-86400)return {result:{ok:false,status:'stale_or_handled'}};
    if(mode!=='send')return {result:{ok:false,status:'reply_disabled'}};
    const record={...old,status:'attempted',reply:text};
    return {record,result:{ok:true,chat:old.chat}};
   });
  },
  async finish(id,revision,status,messageId){
   return atomic(id,old=>old?.revision===revision&&old.status==='attempted'?{record:{...old,status,messageId},result:true}:{result:false});
  },
  async handoff(id,revision,reason){
   if(!validId(id)||typeof reason!=='string'||!reason.trim()||reason.length>500)return {ok:false,status:'invalid_request'};
   return atomic(id,old=>old?.revision===revision&&old.status==='pending'?{record:{...old,status:'handoff',reason},result:{ok:true,status:'handoff'}}:{result:{ok:false,status:'stale_or_handled'}});
  }
 };
}

export function createBusinessReply({getSocket,getInbox,mode,now=Date.now}) {
 let busy=false,times=[];
 return async ({thread_id,revision,text})=>{
  if(mode!=='send')return {ok:false,status:'reply_disabled'};
  const active=getSocket(),inbox=getInbox();
  if(!active||!inbox)return {ok:false,status:'disconnected'};
  if(busy)return {ok:false,status:'busy'};
  times=times.filter(t=>now()-t<60000);
  if(times.length>=5)return {ok:false,status:'rate_limited'};
  busy=true;
  try{
   const r=await inbox.reserve(thread_id,revision,text,mode);
   if(!r.ok)return r;
   if(!directChat(r.chat)||getSocket()!==active){await inbox.finish(thread_id,revision,'uncertain');return {ok:false,status:'uncertain'};}
   times.push(now());
   try{
    const sent=await active.sendMessage(r.chat,{text});
    const messageId=sent?.key?.id;
    if(!messageId){await inbox.finish(thread_id,revision,'uncertain');return {ok:false,status:'uncertain'};}
    await inbox.finish(thread_id,revision,'submitted',messageId);
    return {ok:true,status:'submitted',message_id:messageId,delivery_confirmed:false};
   }catch{await inbox.finish(thread_id,revision,'uncertain').catch(()=>{});return {ok:false,status:'uncertain',message:'Never retry automatically.'};}
  }catch{return {ok:false,status:'uncertain',message:'Review manually; never retry automatically.'};}
  finally{busy=false}
 };
}
