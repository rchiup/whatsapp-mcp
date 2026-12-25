import { createHmac, randomUUID } from 'node:crypto';

// Phone or LID addresses, plus Cloud API business-scoped user ids such as CL.1349...
export const directChat = id => typeof id==='string' && (/^\d{1,24}@(s\.whatsapp\.net|lid)$/.test(id)||/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/.test(id));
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

const DAY=86400,CONTEXT=20;
const withContext=(list,item)=>[...list,item].sort((a,b)=>a.ts-b.ts).slice(-CONTEXT);

// human=true means a person owns the conversation: new customer messages stay in "handoff"
// until the owner releases it, or until the thread has been silent for a day.
export function updateThread(old,event,revision=randomUUID()) {
 if(old?.seen.includes(event.id))return null;
 const late=!!old&&event.ts<old.lastTs;
 const human=!!old?.human&&event.ts-old.lastTs<=DAY;
 const base={chat:event.chat,name:!event.fromMe?event.name:(old?.name||''),
  lastTs:Math.max(old?.lastTs||0,event.ts),
  lastInTs:event.fromMe?(old?.lastInTs??0):Math.max(old?.lastInTs??0,event.ts),
  seen:[...(old?.seen||[]),event.id].slice(-100),
  context:withContext(old?.context||[],{fromMe:event.fromMe,text:event.text,ts:event.ts})};
 // An echo of our own in-flight reply, or an old outgoing message, must not change the state.
 if(event.fromMe&&old&&(late||old.status==='attempted'))return {...old,...base};
 return {...base,revision,
  status:human?'handoff':event.fromMe?'handled':'pending',
  ...(human?{human:true,reason:old.reason}:{}),
  ...(old?.sending?{sending:old.sending}:{})};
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
   await atomic(keyFor(event.chat),old=>({record:updateThread(old,event)}));
   return keyFor(event.chat);
  },
  threadId:keyFor,
  async get(id){
   const row=(await pool.query('SELECT id,payload FROM public.wa_business_inbox WHERE id=$1',[id])).rows[0];
   return row?{id:row.id,...decode(row)}:null;
  },
  async list(limit=10,status='pending',seconds=DAY){
   const rows=(await pool.query('SELECT id,payload FROM public.wa_business_inbox WHERE status=$1 AND ts >= $2 ORDER BY ts ASC,id ASC LIMIT $3',[status,Math.floor(Date.now()/1000)-seconds,limit])).rows;
   return rows.map(row=>{const v=decode(row);return {thread_id:row.id,revision:v.revision,customer:v.name,context:v.context,status:v.status,reason:v.reason??null,draft:v.draft??null}});
  },
  async counts(seconds=30*DAY){
   const rows=(await pool.query('SELECT status,count(*) AS n FROM public.wa_business_inbox WHERE ts >= $1 GROUP BY status',[Math.floor(Date.now()/1000)-seconds])).rows;
   return Object.fromEntries(rows.map(r=>[r.status,Number(r.n)]));
  },
  async purge(days){
   return (await pool.query('DELETE FROM public.wa_business_inbox WHERE ts < $1',[Math.floor(Date.now()/1000)-days*DAY])).rowCount;
  },
  // owner=true: a person is answering from the panel, so handed-off threads are allowed too.
  async reserve(id,revision,text,mode,{owner=false,handoff}={}){
   if(!validId(id)||typeof revision!=='string'||!validText(text))return {ok:false,status:'invalid_request'};
   return atomic(id,old=>{
    const open=old&&(old.status==='pending'||(owner&&old.status==='handoff'));
    if(!open||old.revision!==revision||(old.lastInTs??old.lastTs)<Date.now()/1000-DAY)return {result:{ok:false,status:'stale_or_handled'}};
    if(mode!=='send')return {result:{ok:false,status:'reply_disabled'}};
    const {draft,...rest}=old;
    const record={...rest,status:'attempted',reply:text,sending:{revision,text,at:Math.floor(Date.now()/1000)},...(handoff?{human:true,reason:handoff}:{})};
    return {record,result:{ok:true,chat:old.chat}};
   });
  },
  // status: submitted, uncertain, or rejected (the provider confirmed that nothing was sent).
  async finish(id,revision,status,messageId,reason){
   return atomic(id,old=>{
    if(old?.sending?.revision!==revision)return {result:false};
    const {sending,...record}=old;
    if(status==='submitted'){
     record.messageId=messageId;
     // Keep our own reply in the context: neither channel reliably echoes it back.
     if(!record.seen.includes(messageId)){
      record.seen=[...record.seen,messageId].slice(-100);
      record.context=withContext(record.context,{fromMe:true,text:sending.text,ts:sending.at});
     }
    }
    // If the customer wrote while we were sending, that newer state wins.
    if(old.revision===revision&&old.status==='attempted'){
     record.revision=randomUUID();
     if(status==='rejected')Object.assign(record,{status:'handoff',human:true,reason:reason||'WhatsApp rechazó el envío',draft:sending.text});
     else record.status=status==='submitted'&&record.human?'handoff':status;
    }
    return {record,result:true};
   });
  },
  // Delivery failure reported by WhatsApp after it had accepted the message.
  async failed(chat,messageId,reason){
   return atomic(keyFor(chat),old=>{
    if(old?.status==='attempted')throw Error('Send still in progress');
    if(old?.messageId!==messageId||!['submitted','handoff'].includes(old.status))return {result:false};
    return {record:{...old,status:'handoff',human:true,reason,revision:randomUUID()},result:true};
   });
  },
  async draft(id,revision,text,reason=null){
   return atomic(id,old=>old?.revision===revision&&old.status==='pending'?{record:{...old,draft:text,reason},result:true}:{result:false});
  },
  async handoff(id,revision,reason,draft){
   if(!validId(id)||typeof reason!=='string'||!reason.trim()||reason.length>500)return {ok:false,status:'invalid_request'};
   return atomic(id,old=>old?.revision===revision&&old.status==='pending'?{record:{...old,status:'handoff',human:true,reason,...(draft?{draft}:{})},result:{ok:true,status:'handoff'}}:{result:{ok:false,status:'stale_or_handled'}});
  },
  // Close a thread, or give it back to the agent (resume) if the customer is still waiting.
  async release(id,revision,resume=false){
   if(!validId(id))return {ok:false,status:'invalid_request'};
   return atomic(id,old=>{
    if(!old||old.revision!==revision)return {result:{ok:false,status:'stale_or_handled'}};
    const {human,reason,draft,sending,...record}=old;
    record.status=resume&&!old.context.at(-1)?.fromMe?'pending':'handled';
    record.revision=randomUUID();
    return {record,result:{ok:true,status:record.status}};
   });
  }
 };
}

export function createBusinessReply({getSocket,getInbox,mode,now=Date.now,owner=false,perMinute=5,exclusive=true}) {
 let busy=false,times=[];
 return async ({thread_id,revision,text,handoff})=>{
  if(mode!=='send')return {ok:false,status:'reply_disabled'};
  const active=getSocket(),inbox=getInbox();
  if(!active||!inbox)return {ok:false,status:'disconnected'};
  if(exclusive&&busy)return {ok:false,status:'busy'};
  times=times.filter(t=>now()-t<60000);
  if(times.length>=perMinute)return {ok:false,status:'rate_limited'};
  busy=true;
  try{
   const r=await inbox.reserve(thread_id,revision,text,mode,{owner,handoff});
   if(!r.ok)return r;
   if(!directChat(r.chat)||getSocket()!==active){await inbox.finish(thread_id,revision,'uncertain');return {ok:false,status:'uncertain'};}
   times.push(now());
   try{
    const sent=await active.sendMessage(r.chat,{text});
    const messageId=sent?.key?.id;
    if(!messageId){await inbox.finish(thread_id,revision,'uncertain');return {ok:false,status:'uncertain'};}
    await inbox.finish(thread_id,revision,'submitted',messageId);
    return {ok:true,status:'submitted',message_id:messageId,delivery_confirmed:false};
   }catch(e){
    if(e?.rejected){await inbox.finish(thread_id,revision,'rejected',null,e.message);return {ok:false,status:'rejected',message:e.message};}
    await inbox.finish(thread_id,revision,'uncertain').catch(()=>{});return {ok:false,status:'uncertain',message:'Never retry automatically.'};
   }
  }catch{return {ok:false,status:'uncertain',message:'Review manually; never retry automatically.'};}
  finally{busy=false}
 };
}
