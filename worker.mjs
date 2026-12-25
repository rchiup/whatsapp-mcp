// Runs the agent on conversations as messages arrive, and on a sweep that recovers after restarts.
import {profileReady,unverified} from './agent.mjs';

const WINDOW=86400,HOUR=3600000;
export function createWorker({getInbox,getProfile,decide,reply,mode,healthy=()=>true,notify=async()=>{},delay=5000,retryDelay=20000,concurrency=4,maxPerHour=30,now=Date.now}){
 const timers=new Map(),running=new Set(),failures=new Map(),recent=new Map();
 function schedule(id,ms=delay){
  if(!id)return;
  clearTimeout(timers.get(id));
  const t=setTimeout(()=>{timers.delete(id);run(id).catch(()=>console.warn('Agent run failed'))},ms);
  t.unref?.();timers.set(id,t);
 }
 function overLimit(id){
  const list=(recent.get(id)||[]).filter(t=>now()-t<HOUR);
  if(list.length>=maxPerHour){recent.set(id,list);return true}
  recent.set(id,[...list,now()]);return false;
 }
 async function handoff(inbox,t,reason,draft){
  const r=await inbox.handoff(t.id,t.revision,reason.slice(0,500),draft);
  if(r.ok)await notify(reason);
 }
 async function run(id){
  // A newer message waits for the current run, so replies to one customer never overlap.
  if(running.has(id)||running.size>=concurrency)return schedule(id,1000);
  running.add(id);
  try{
   const inbox=getInbox();if(!inbox||!healthy())return;
   const profile=await getProfile();if(!profileReady(profile)||profile.paused)return;
   const t=await inbox.get(id);
   if(!t||t.status!=='pending'||t.draft||t.lastInTs<now()/1000-WINDOW)return;
   if(overLimit(id))return await handoff(inbox,t,'Demasiados mensajes seguidos en una hora');
   let d;
   try{d=await decide(profile,t.context);failures.delete(id)}
   catch(e){
    const n=(failures.get(id)||0)+1;failures.set(id,n);
    console.warn('Agent attempt failed:',Number(e?.status)||(/^model-[a-z_]+$/.test(e?.message)?e.message:'unexpected'));
    if(n<3)return schedule(id,n*retryDelay);
    failures.delete(id);return await handoff(inbox,t,'El agente no pudo responder esta consulta');
   }
   const doubt=d.respuesta?unverified(d.respuesta,profile):null;
   if(d.accion==='derivar'&&(mode!=='send'||doubt||!d.respuesta))return await handoff(inbox,t,d.motivo||'El agente pidió ayuda de una persona',d.respuesta);
   if(mode!=='send')return await inbox.draft(id,t.revision,d.respuesta,doubt);
   if(doubt)return await handoff(inbox,t,doubt,d.respuesta);
   const reason=d.accion==='derivar'?d.motivo||'El agente pidió ayuda de una persona':undefined;
   const r=await reply({thread_id:id,revision:t.revision,text:d.respuesta,handoff:reason});
   if(['disconnected','rate_limited','busy'].includes(r.status))schedule(id,retryDelay);
   else if(r.ok&&reason)await notify(reason);
   else if(['uncertain','rejected'].includes(r.status))await notify('Un envío necesita revisión');
  }finally{running.delete(id)}
 }
 async function sweep(){
  const inbox=getInbox();if(!inbox)return;
  for(const t of await inbox.list(200))if(!t.draft&&!timers.has(t.thread_id)&&!running.has(t.thread_id))schedule(t.thread_id,0);
  for(const [id,list] of recent)if(now()-list.at(-1)>HOUR)recent.delete(id);
 }
 return {schedule,sweep,run};
}

export function createNotifier({url,panel}){
 return async()=>{
  if(!url)return;
  // No customer data leaves the server: only the panel link.
  try{await fetch(url,{method:'POST',signal:AbortSignal.timeout(10000),headers:{'Content-Type':'application/json'},body:JSON.stringify({text:'Hay una conversación de WhatsApp que necesita a una persona. Revisa el panel: '+panel})})}
  catch{console.warn('Owner notification failed')}
 };
}
