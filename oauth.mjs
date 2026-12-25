import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
export const defaultOrigin='https://rchiup-whatsapp-mcp.onrender.com';
export function publicOrigin(value=process.env.PUBLIC_ORIGIN||defaultOrigin){
 const u=new URL(value);
 if(u.protocol!=='https:'||u.username||u.password||u.pathname!=='/'||u.search||u.hash)throw Error('PUBLIC_ORIGIN must be an HTTPS origin without a path');
 return u.origin;
}
const scope='whatsapp.read', sendScope='whatsapp.send';
const supported=[scope,sendScope];
const parseScope=s=>{if(s===undefined||s==='')return [scope];if(typeof s!=='string')return null;const values=[...new Set(s.trim().split(/\s+/))];return values.every(v=>supported.includes(v))?values:null;};
const granted=v=>Array.isArray(v?.scopes)?v.scopes:[scope];
const validScope=s=>parseScope(s)!==null;
const rand=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const eq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const allowed=new Set(['https://chatgpt.com/connector_platform_oauth_redirect','https://chat.openai.com/connector_platform_oauth_redirect','https://platform.openai.com/connector_platform_oauth_redirect','https://claude.ai/api/mcp/auth_callback']);
const validRedirect=u=>typeof u==='string'&&(allowed.has(u)||/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(u));
export function installOAuth(app,secret,getStore,{origin=publicOrigin(),businessMode=false}={}){
 const resource=origin+'/mcp';
 const enabled=secret.length>=24,owner=hash('oauth-owner:'+secret);
 const minute=60000,day=86400000;
 const token=()=>rand();
 const kindOf=k=>k==='access'?'token':k;
 const idOf=(kind,t)=>typeof t==='string'&&/^[A-Za-z0-9_-]{43}$/.test(t)?(['client','pending'].includes(kind)?t:hash(t)):null;
 const ttl={client:180*day,pending:10*minute,code:5*minute,access:60*minute,refresh:30*day};
 const read=async(kind,t,take=false)=>{const id=idOf(kind,t);if(!id)return null;const db=getStore();const v=await (take?db.take(kindOf(kind),id):db.get(kindOf(kind),id));return v?.owner===owner?v:null};
 const write=async(kind,t,v)=>{const id=idOf(kind,t);if(!id)throw Error('Invalid token');if(!await getStore().save(kindOf(kind),id,{...v,owner,exp:Date.now()+ttl[kind]})){const err=new Error('Capacity');err.code='CAPACITY';throw err}};
 const route=fn=>(q,r,next)=>{if(!enabled||!getStore())return r.status(503).json({error:'temporarily_unavailable'});Promise.resolve(fn(q,r,next)).catch(err=>{if(err?.code==='CAPACITY'&&!r.headersSent)return r.status(429).json({error:'temporarily_unavailable'});console.warn('OAuth storage or request error');if(!r.headersSent)r.status(503).json({error:'temporarily_unavailable'});else r.end()})};
 let registrations=0,registeredAt=Date.now(),failedPasswords=0,passwordWindow=Date.now(),requests=0,requestWindow=Date.now();
 const metadata={issuer:origin,authorization_response_iss_parameter_supported:true,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],scopes_supported:supported};
 const protectedMeta={resource,authorization_servers:[origin],scopes_supported:supported,bearer_methods_supported:['header']};
 app.get('/.well-known/oauth-authorization-server',(q,r)=>r.json(metadata));
 app.get(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'],(q,r)=>r.json(protectedMeta));
 app.post('/oauth/register',route(async(q,r)=>{
  if(Date.now()-registeredAt>60*minute){registeredAt=Date.now();registrations=0}
  if(registrations>=30)return r.status(429).json({error:'temporarily_unavailable'});
  const b=q.body||{},uris=b.redirect_uris,method=b.token_endpoint_auth_method||'client_secret_basic';
  if(!Array.isArray(uris)||!uris.length||uris.length>3||!uris.every(validRedirect)||!metadata.token_endpoint_auth_methods_supported.includes(method)||!validScope(b.scope)){console.warn('DCR rejected: redirect or auth method unsupported');return r.status(400).json({error:'invalid_client_metadata'});}
  registrations++;
  const id=token(365*day),cs=method==='none'?undefined:rand();
  await write('client',id,{uris,method,cs:cs?hash(cs):null});
  console.log('DCR registration accepted');r.status(201).json({client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),...(cs?{client_secret:cs,client_secret_expires_at:0}:{}),redirect_uris:uris,token_endpoint_auth_method:method,grant_types:metadata.grant_types_supported,response_types:['code'],scope:parseScope(b.scope).join(' ')});
 }));
 const form=express.urlencoded({extended:false,limit:'8kb'});
 app.get('/oauth/authorize',route(async(q,r)=>{
  if(Date.now()-requestWindow>5*minute){requestWindow=Date.now();requests=0}
  if(++requests>200)return r.status(429).send('Too many requests');
  const b=q.query,c=await read('client',b.client_id);
  if(!c||!validRedirect(b.redirect_uri)||!c.uris.includes(b.redirect_uri)||b.response_type!=='code'||b.code_challenge_method!=='S256'||typeof b.code_challenge!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(b.code_challenge)||(b.resource&&b.resource!==resource)||!validScope(b.scope)||(b.state!==undefined&&(typeof b.state!=='string'||b.state.length>2048)))return r.status(400).send('Invalid authorization request');
  const nonce=token(5*minute);await write('pending',nonce,{client:b.client_id,uri:b.redirect_uri,challenge:b.code_challenge,state:b.state,scopes:parseScope(b.scope)});
  console.log('OAuth consent form served');
  r.set('Referrer-Policy','no-referrer').set('Content-Security-Policy',"default-src 'none'; form-action 'self' "+new URL(b.redirect_uri).origin+"; frame-ancestors 'none'").type('html').send('<meta charset="utf-8"><title>Autorizar WhatsApp</title><h1>Autorizar acceso a WhatsApp</h1><p>La conexión volverá a <strong>'+new URL(b.redirect_uri).hostname+'</strong>.</p><p>'+ (parseScope(b.scope).includes(sendScope)?'Tu asistente de IA solicita permiso para enviar mensajes de texto en tu nombre.':'Tu asistente de IA podrá consultar tus mensajes recientes. El envío es opcional.')+'</p><form method="POST" action="/oauth/authorize"><input type="hidden" name="nonce" value="'+nonce+'"><label>Contraseña privada <input type="password" name="password" required autocomplete="current-password"></label><p><label><input type="checkbox" name="allow_send" value="yes"> '+(businessMode?'Autorizo respuestas a conversaciones entrantes del negocio según mi configuración y las aprobaciones requeridas por el asistente.':'También autorizo al asistente a enviar mensajes de WhatsApp cuando yo confirme el destinatario y el texto.')+'</label></p><button>Autorizar</button></form>');
 }));
 app.post('/oauth/authorize',form,route(async(q,r)=>{
  if(Date.now()-passwordWindow>5*minute){passwordWindow=Date.now();failedPasswords=0}
  if(failedPasswords>=20)return r.status(429).send('Demasiados intentos. Vuelve a intentarlo en unos minutos.');
  const p=await read('pending',q.body?.nonce,true);
  if(!p||typeof q.body?.password!=='string'||!eq(q.body.password,secret)){failedPasswords++;return r.status(403).send('Autorización rechazada. Reinicia la conexión desde tu asistente.')}
  failedPasswords=0;
  const scopes=q.body?.allow_send==='yes'?[scope,sendScope]:[scope];
  if(granted(p).includes(sendScope)&&!scopes.includes(sendScope)) {const u=new URL(p.uri);u.searchParams.set('error','access_denied');if(p.state!==undefined)u.searchParams.set('state',p.state);return r.redirect(303,u.toString());}
  const code=token(minute);await write('code',code,{...p,scopes});
  const u=new URL(p.uri);u.searchParams.set('code',code);if(p.state!==undefined)u.searchParams.set('state',p.state);u.searchParams.set('iss',origin);console.log('OAuth consent granted');r.set('Referrer-Policy','no-referrer').redirect(303,u.toString());
 }));
 app.post('/oauth/token',form,route(async(q,r)=>{
  const b=q.body||{};let id=b.client_id,cs=b.client_secret;const h=q.get('authorization')||'';
  if(h.startsWith('Basic ')){try{const raw=Buffer.from(h.slice(6),'base64').toString();const i=raw.indexOf(':');if(i<0)throw Error();id=decodeURIComponent(raw.slice(0,i));cs=decodeURIComponent(raw.slice(i+1))}catch{return r.status(401).json({error:'invalid_client'})}}
  const c=await read('client',id);
  if(!c||(c.method==='client_secret_basic'&&!h.startsWith('Basic '))||(c.method==='client_secret_post'&&h.startsWith('Basic '))||(c.method!=='none'&&(typeof cs!=='string'||!eq(hash(cs),c.cs))))return r.status(401).json({error:'invalid_client'});
  if(b.resource&&b.resource!==resource||!validScope(b.scope))return r.status(400).json({error:'invalid_grant'});
  let scopes;
  if(b.grant_type==='authorization_code'){
   if(typeof b.code!=='string'||typeof b.code_verifier!=='string'||! /^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier))return r.status(400).json({error:'invalid_grant'});
   const v=await read('code',b.code);
   if(!v||v.client!==id||v.uri!==b.redirect_uri||!eq(hash(b.code_verifier),v.challenge))return r.status(400).json({error:'invalid_grant'});
   scopes=b.scope===undefined?granted(v):parseScope(b.scope);
   if(!scopes.every(s=>granted(v).includes(s))||!await read('code',b.code,true))return r.status(400).json({error:'invalid_grant'});
  }else if(b.grant_type==='refresh_token'){
   const v=await read('refresh',b.refresh_token);
   if(!v||v.client!==id)return r.status(400).json({error:'invalid_grant'});
   scopes=b.scope===undefined?granted(v):parseScope(b.scope);
   if(!scopes.every(s=>granted(v).includes(s))||!await read('refresh',b.refresh_token,true))return r.status(400).json({error:'invalid_grant'});
  }else return r.status(400).json({error:'unsupported_grant_type'});
  const t=token(60*minute),rt=token(30*day);
  await write('access',t,{client:id,scopes});await write('refresh',rt,{client:id,scopes});
  console.log('OAuth token issued');r.json({access_token:t,refresh_token:rt,token_type:'Bearer',expires_in:3600,scope:scopes.join(' ')});
 }));
 return async(q,r,next)=>{
  const h=q.get('authorization')||'';
  if(enabled&&getStore()&&h.startsWith('Bearer ')){try{const t=await read('access',h.slice(7));if(t&&(!t.client||await read('client',t.client))){r.locals.oauthScopes=granted(t);return next()}}catch{return r.status(503).json({error:'temporarily_unavailable'})}}
  r.set('WWW-Authenticate','Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="'+scope+'"');return r.status(401).json({error:'invalid_token'});
 };
}




