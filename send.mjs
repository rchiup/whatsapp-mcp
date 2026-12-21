import {z} from 'zod';
const schema=z.object({
 phone:z.string().regex(/^\+[1-9]\d{7,14}$/),
 text:z.string().min(1).max(2000).refine(s=>s.trim().length>0),
 request_id:z.string().uuid()
}).strict();
export function createSender({getSocket,getOutbox,now=Date.now}){
 let last=[],sending=false;
 return async args=>{
  const parsed=schema.safeParse(args);
  if(!parsed.success)return {ok:false,status:'invalid_request',message:'Provide the exact international phone number, text and unique request UUID.'};
  const {phone,text,request_id}=parsed.data,active=getSocket(),outbox=getOutbox();
  if(!active||!outbox)return {ok:false,status:'disconnected'};
  if(sending)return {ok:false,status:'busy'};
  last=last.filter(t=>now()-t<60000);
  if(last.length>=5)return {ok:false,status:'rate_limited'};
  sending=true;
  let reservation;
  try{
   reservation=await outbox.reserve(request_id,{phone,text,status:'reserved',at:now()});
   if(!reservation.fresh){
    const r=reservation.record;
    if(!r||r.phone!==phone||r.text!==text)return {ok:false,status:'request_id_conflict'};
    return {ok:r.status==='submitted',status:r.status==='submitted'?'already_submitted':'uncertain_or_previously_attempted',message_id:r.message_id};
   }
   last.push(now());
   const matches=await active.onWhatsApp(phone);
   const expected=phone.slice(1)+'@s.whatsapp.net';
   if(!matches?.some(m=>m.exists===true&&m.jid===expected)){
    await outbox.complete(reservation.id,{phone,text,status:'number_not_verified',at:now()});
    return {ok:false,status:'number_not_verified'};
   }
   if(getSocket()!==active)return {ok:false,status:'disconnected'};
   const response=await active.sendMessage(expected,{text});
   if(!response?.key?.id)return {ok:false,status:'uncertain',message:'Do not retry automatically.'};
   const message_id=response.key.id;
   await outbox.complete(reservation.id,{phone,text,status:'submitted',message_id,at:now()});
   return {ok:true,status:'submitted',message_id,delivery_confirmed:false};
  }catch{
   return {ok:false,status:reservation?'uncertain':'storage_unavailable',message:'Do not retry automatically.'};
  }finally{sending=false;}
 };
}
