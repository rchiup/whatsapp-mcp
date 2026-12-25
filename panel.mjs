// Owner panel: business profile, drafts to approve, conversations that need a person, and a test chat.
import express from 'express';
import {cleanProfile,profileFields,profileReady,unverified} from './agent.mjs';

const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const WEEK=7*86400;
const css=`:root{color-scheme:light dark;--bg:#f4f5f2;--card:#fff;--ink:#1d2320;--soft:#5d6761;--line:#d9ddd8;--brand:#0b6b50;--mine:#dcefe6;--warn:#8a4b00}
@media(prefers-color-scheme:dark){:root{--bg:#141816;--card:#1d2320;--ink:#e8ece9;--soft:#a3ada7;--line:#343c38;--brand:#5cc7a3;--mine:#1f4437;--warn:#f0b266}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:auto;padding:16px}nav{display:flex;gap:16px;flex-wrap:wrap;align-items:baseline;padding:8px 0 16px;border-bottom:1px solid var(--line)}
nav strong{margin-right:auto}a{color:var(--brand)}h1{font-size:1.4rem;margin:24px 0 4px}h2{font-size:1.1rem;margin:28px 0 8px}
p{margin:6px 0}.soft{color:var(--soft)}.warn{color:var(--warn)}.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:12px 0}
.msg{white-space:pre-wrap;overflow-wrap:anywhere;padding:8px 12px;border-radius:10px;margin:6px 0;max-width:85%;width:fit-content;border:1px solid var(--line)}
.mine{margin-left:auto;background:var(--mine);border-color:transparent}label{display:block;font-weight:600;margin:16px 0 4px}
textarea,input[type=text]{width:100%;font:inherit;color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:10px}
button{font:inherit;padding:9px 16px;border-radius:8px;border:1px solid var(--line);background:transparent;color:inherit;cursor:pointer}
button.main{background:var(--brand);color:var(--card);border-color:transparent;font-weight:600}.row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
:focus-visible{outline:3px solid var(--brand);outline-offset:2px}`;
const page=(title,body)=>'<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(title)+'</title><style>'+css+'</style><main><nav><strong>Agente de WhatsApp</strong><a href="/panel">Conversaciones</a><a href="/panel/negocio">Mi negocio</a><a href="/panel/probar">Probar</a></nav>'+body+'</main></html>';

const results={submitted:'Mensaje enviado.',released:'Listo, conversación actualizada.',saved:'Cambios guardados.',
 stale_or_handled:'La conversación cambió o pasaron más de 24 horas desde el último mensaje del cliente. Revisa la versión actual.',
 disconnected:'WhatsApp no está conectado. El mensaje no se envió.',rate_limited:'Se alcanzó el límite de envíos por minuto. Intenta de nuevo en un momento.',busy:'Hay otro envío en curso. Intenta de nuevo.',
 rejected:'WhatsApp rechazó el mensaje y no se envió. El motivo aparece en la conversación.',uncertain:'No pudimos confirmar el envío. Revisa el chat en WhatsApp antes de escribir de nuevo.',invalid_request:'El mensaje debe tener entre 1 y 2.000 caracteres.'};
const sections=[['handoff','Necesitan a una persona'],['pending','Pendientes'],['uncertain','Envío sin confirmar'],['attempted','Enviando']];

function card(t){
 const canReply=['pending','handoff'].includes(t.status);
 const button=(action,label,main)=>'<button'+(main?' class="main"':'')+' formaction="/panel/'+action+'"'+(action==='responder'?'':' formnovalidate')+'>'+label+'</button>';
 return '<article class="card"><strong>'+esc(t.customer||'Cliente sin nombre')+'</strong>'+(t.reason?'<p class="warn">'+esc(t.reason)+'</p>':'')+
  t.context.slice(-8).map(m=>'<div class="msg'+(m.fromMe?' mine':'')+'">'+esc(m.text)+'</div>').join('')+
  '<form method="POST"><input type="hidden" name="thread_id" value="'+esc(t.thread_id)+'"><input type="hidden" name="revision" value="'+esc(t.revision)+'">'+
  (canReply?'<label for="t-'+esc(t.thread_id)+'">'+(t.draft?'Borrador del agente':'Tu respuesta')+'</label><textarea id="t-'+esc(t.thread_id)+'" name="text" rows="3" maxlength="2000" required>'+esc(t.draft||'')+'</textarea>':'')+
  '<div class="row">'+(canReply?button('responder','Enviar',true):'')+(t.status==='handoff'?button('devolver','Devolver al agente'):'')+button('cerrar','Marcar como resuelta')+'</div></form></article>';
}

export function installPanel(app,{authorized,mode,channel,decide,getStorage,getStatus,reply,onResume=()=>{}}){
 const router=express.Router(),form=express.urlencoded({extended:false,limit:'2mb'});
 router.use(authorized,(req,res,next)=>{
  res.set({'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff'});
  // The browser resends the password on its own, so a form on another site must not be accepted.
  if(req.method==='POST'){let host;try{host=new URL(req.get('origin')).host}catch{}if(!host||host!==req.get('host'))return res.status(403).send('Origen no permitido')}
  if(!getStorage()?.business)return res.status(503).type('html').send(page('Iniciando','<h1>El servicio está iniciando</h1><p>Vuelve a cargar en unos segundos.</p>'));
  next();
 });
 const wrap=fn=>(req,res)=>fn(req,res).catch(()=>{console.warn('Panel request failed');if(!res.headersSent)res.status(500).type('html').send(page('Error','<h1>Algo falló</h1><p>No se pudo completar la acción. Vuelve a las conversaciones y revisa el estado antes de repetirla.</p>'))});
 const done=(res,status,path='/panel')=>res.redirect(303,path+'?r='+encodeURIComponent(status));
 const notice=req=>Object.hasOwn(results,String(req.query.r))?'<p class="card" role="status">'+results[req.query.r]+'</p>':'';

 router.get('/',wrap(async(req,res)=>{
  const {business,profile}=getStorage(),p=await profile.load(),counts=await business.counts();
  const lists=await Promise.all(sections.map(([s])=>business.list(50,s,WEEK)));
  const state=!decide?'El agente está apagado: falta la clave de Anthropic.':!profileReady(p)?'El agente está en espera: completa <a href="/panel/negocio">Mi negocio</a>.':p.paused?'El agente está en pausa.':mode==='send'?'El agente responde solo.':'El agente prepara borradores y tú los envías.';
  res.type('html').send(page('Conversaciones',notice(req)+'<h1>Conversaciones</h1><p>'+state+'</p><p class="soft">WhatsApp: '+(getStatus()==='connected'?'conectado':esc(getStatus()))+(channel==='web'?' · conexión de prueba, no oficial':'')+'. Conversaciones en 30 días: '+Object.values(counts).reduce((a,b)=>a+b,0)+'. Esperan a una persona: '+(counts.handoff||0)+'.</p>'+
   (lists.some(l=>l.length)?sections.map(([,label],i)=>lists[i].length?'<h2>'+label+'</h2>'+lists[i].map(card).join(''):'').join(''):'<p class="card">No hay conversaciones pendientes.</p>')));
 }));
 router.post('/responder',form,wrap(async(req,res)=>{
  const {thread_id,revision,text}=req.body;
  done(res,(await reply({thread_id,revision,text:String(text||'').trim()})).status);
 }));
 for(const [path,resume] of [['/devolver',true],['/cerrar',false]])router.post(path,form,wrap(async(req,res)=>{
  const r=await getStorage().business.release(req.body.thread_id,req.body.revision,resume);
  if(r.ok&&r.status==='pending')onResume(req.body.thread_id);
  done(res,r.ok?'released':r.status);
 }));

 router.get('/negocio',wrap(async(req,res)=>{
  const p=cleanProfile(await getStorage().profile.load()||{});
  res.type('html').send(page('Mi negocio',notice(req)+'<h1>Mi negocio</h1><p>El agente responde solo con lo que escribas aquí. Todo esto lo puede leer un cliente en una respuesta, así que no pongas claves ni datos internos.</p><form method="POST">'+
   Object.entries(profileFields).map(([k,label])=>'<label for="'+k+'">'+label+(['nombre','catalogo'].includes(k)?' (obligatorio)':'')+'</label>'+(k==='nombre'?'<input type="text" id="nombre" name="nombre" required value="'+esc(p.nombre)+'">':'<textarea id="'+k+'" name="'+k+'" rows="'+(k==='catalogo'?12:4)+'"'+(k==='catalogo'?' required':'')+'>\n'+esc(p[k])+'</textarea>')).join('')+
   '<label><input type="checkbox" name="paused" value="si"'+(p.paused?' checked':'')+'> Pausar el agente</label><div class="row"><button class="main">Guardar</button></div></form>'));
 }));
 router.post('/negocio',form,wrap(async(req,res)=>{
  await getStorage().profile.save(cleanProfile({...req.body,paused:req.body.paused==='si'}));
  done(res,'saved','/panel/negocio');
 }));

 const tryForm=(q='')=>'<h1>Probar el agente</h1><p>Escribe como si fueras un cliente. No se envía nada por WhatsApp.</p><form method="POST"><label for="q">Mensaje del cliente</label><textarea id="q" name="q" rows="3" maxlength="2000" required>'+esc(q)+'</textarea><div class="row"><button class="main">Ver respuesta</button></div></form>';
 router.get('/probar',wrap(async(req,res)=>res.type('html').send(page('Probar',tryForm()))));
 router.post('/probar',form,wrap(async(req,res)=>{
  const q=String(req.body.q||'').trim().slice(0,2000),p=await getStorage().profile.load();let out;
  if(!decide)out='<p class="warn">Falta la clave de Anthropic en la configuración del servidor.</p>';
  else if(!profileReady(p))out='<p class="warn">Primero completa <a href="/panel/negocio">Mi negocio</a>.</p>';
  else if(!q)out='<p class="warn">Escribe un mensaje.</p>';
  else try{
   const d=await decide(p,[{fromMe:false,text:q}]),doubt=unverified(d.respuesta,p);
   out='<div class="msg">'+esc(q)+'</div><div class="msg mine">'+esc(d.respuesta)+'</div>'+(d.accion==='derivar'?'<p class="warn">Pasaría a una persona: '+esc(d.motivo)+'</p>':'')+(doubt?'<p class="warn">No se enviaría sola. '+esc(doubt)+'</p>':'');
  }catch(e){out='<p class="warn">El agente no pudo responder'+(Number(e?.status)?' (error '+Number(e.status)+' de la API)':'')+'. Revisa la clave y el saldo de Anthropic.</p>'}
  res.type('html').send(page('Probar',tryForm(q)+'<div class="card" role="status">'+out+'</div>'));
 }));
 app.use('/panel',router);
}
