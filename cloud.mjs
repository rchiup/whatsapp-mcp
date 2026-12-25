// Official WhatsApp Business Platform (Cloud API) channel.
import {createHmac,timingSafeEqual} from 'node:crypto';
import express from 'express';

const DAY=86400;
const BSUID=/^[A-Z]{2}\.[A-Za-z0-9]{1,128}$/;
const address=(phone,userId)=>/^\d{6,20}$/.test(phone||'')?phone+'@s.whatsapp.net':BSUID.test(userId||'')?userId:null;
const media={image:'una imagen',audio:'un audio',video:'un video',document:'un documento',sticker:'un sticker',location:'una ubicación',contacts:'un contacto'};
const equal=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};

export const validSignature=(raw,header,appSecret)=>
 Buffer.isBuffer(raw)&&typeof header==='string'&&equal(header,'sha256='+createHmac('sha256',appSecret).update(raw).digest('hex'));

function textOf(m){
 const text=m.text?.body??m.button?.text??m.interactive?.button_reply?.title??m.interactive?.list_reply?.title;
 if(typeof text==='string')return text;
 if(!media[m.type])return null;
 const caption=m[m.type]?.caption;
 return '[El cliente envió '+media[m.type]+']'+(typeof caption==='string'?' '+caption:'');
}

export function parseWebhook(body,{phoneNumberId,now=Date.now()}){
 const events=[],failures=[];
 for(const entry of body?.entry||[])for(const change of entry?.changes||[]){
  const v=change?.value;
  if(v?.metadata?.phone_number_id!==phoneNumberId)continue;
  const add=(m,fromMe,phone,userId)=>{
   const chat=address(phone,userId),ts=Number(m?.timestamp),text=textOf(m||{});
   if(!chat||typeof m.id!=='string'||m.id.length>300||!Number.isSafeInteger(ts)||ts<now/1000-DAY||ts>now/1000+300)return;
   if(!text?.trim())return;
   const contact=(v.contacts||[]).find(c=>(phone&&c.wa_id===phone)||(userId&&c.user_id===userId));
   events.push({chat,id:m.id,ts,fromMe,text:text.slice(0,4000),name:String(contact?.profile?.name||'').slice(0,120)});
  };
  if(change.field==='messages'){
   // Group messages carry a group_id; this product only answers direct chats.
   for(const m of v.messages||[])if(m&&!m.group_id)add(m,false,m.from,m.from_user_id);
   for(const s of v.statuses||[])if(s?.status==='failed'&&typeof s.id==='string'){
    const chat=address(s.recipient_id,s.recipient_user_id);
    if(chat)failures.push({chat,id:s.id,reason:'WhatsApp no entregó el mensaje (código '+(Number(s.errors?.[0]?.code)||'desconocido')+')'});
   }
  }
  // Replies the owner writes in the WhatsApp Business app when it coexists with the API.
  if(change.field==='smb_message_echoes')for(const m of v.message_echoes||[])if(m)add(m,true,m.to,m.to_user_id);
 }
 return {events,failures};
}

export function installWebhook(app,{appSecret,verifyToken,phoneNumberId,getInbox,onIncoming=()=>{}}){
 app.get('/webhooks/whatsapp',(req,res)=>{
  const q=req.query;
  if(q['hub.mode']==='subscribe'&&typeof q['hub.challenge']==='string'&&equal(q['hub.verify_token'],verifyToken))return res.type('text/plain').send(q['hub.challenge']);
  res.sendStatus(403);
 });
 app.post('/webhooks/whatsapp',express.raw({type:()=>true,limit:'3mb'}),async(req,res)=>{
  if(!validSignature(req.body,req.get('x-hub-signature-256'),appSecret))return res.sendStatus(401);
  let body;try{body=JSON.parse(req.body.toString('utf8'))}catch{return res.sendStatus(400)}
  const inbox=getInbox();
  if(!inbox)return res.sendStatus(503);
  const {events,failures}=parseWebhook(body,{phoneNumberId});
  try{
   // Store before acknowledging. On error Meta retries, and message ids deduplicate the retry.
   for(const e of events){const id=await inbox.capture(e);if(!e.fromMe)onIncoming(id);}
   for(const f of failures)await inbox.failed(f.chat,f.id,f.reason);
   res.sendStatus(200);
  }catch{console.warn('Webhook storage failed; WhatsApp will retry');res.sendStatus(500)}
 });
}

// Same shape as the Baileys socket, so the reply logic does not depend on the channel.
export function createCloudClient({token,phoneNumberId,version='v26.0',baseUrl='https://graph.facebook.com',timeout=20000}){
 return {
  async sendMessage(chat,{text}){
   const to=chat.endsWith('@s.whatsapp.net')?{to:chat.split('@')[0]}:{recipient:chat};
   const r=await fetch(baseUrl+'/'+version+'/'+phoneNumberId+'/messages',{method:'POST',signal:AbortSignal.timeout(timeout),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',...to,type:'text',text:{body:text,preview_url:false}})});
   const body=await r.json().catch(()=>null);
   if(r.ok)return {key:{id:body?.messages?.[0]?.id}};
   const err=new Error('WhatsApp rechazó el envío (código '+(Number(body?.error?.code)||r.status)+')');
   // A 4xx means that nothing was sent. After a 5xx or a timeout we cannot know.
   err.rejected=r.status>=400&&r.status<500;
   throw err;
  }
 };
}
