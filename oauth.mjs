import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
const origin='https://rchiup-whatsapp-mcp.onrender.com';
const resource=origin+'/mcp';
const scope='whatsapp.read';
const rand=()=>randomBytes(32).toString('base64url');
const hash=s=>createHash('sha256').update(s).digest('base64url');
const eq=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&timingSafeEqual(x,y)};
const allowed=new Set(['https://chatgpt.com/connector_platform_oauth_redirect','https://chat.openai.com/connector_platform_oauth_redirect','https://platform.openai.com/connector_platform_oauth_redirect']);
const validRedirect=u=>typeof u==='string'&&(allowed.has(u)||/^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(u));
export function installOAuth(app,secret,getStore){
 const enabled=secret.length>=24;
 const owner=hash('oauth-owner:'+secret);
 const wrap=fn=>async(q,r,next)=>{const raw=getStore();if(!raw)return r.status(503).json({error:'temporarily_unavailable'});const own=v=>v?.owner===owner?v:null;const db={get:async(k,id)=>own(await raw.get(k,id)),take:async(k,id)=>own(await raw.take(k,id)),save:(k,id,v)=>raw.save(k,id,{...v,owner})};try{await fn(q,r,db,next)}catch{console.error('OAuth storage unavailable');if(!r.headersSent)r.status(503).json({error:'temporarily_unavailable'});}};
 const metadata={issuer:origin,authorization_response_iss_parameter_supported:true,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],scopes_supported:[scope]};
 const protectedMeta={resource,authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header']};
 app.get('/.well-known/oauth-authorization-server',(q,r)=>r.json(metadata));
 app.get(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'],(q,r)=>r.json(protectedMeta));
 app.post('/oauth/register',wrap(async(q,r,db)=>{
  if(!enabled)return r.status(429).json({error:'temporarily_unavailable'});
  const b=q.body||{},uris=b.redirect_uris,method=b.token_endpoint_auth_method||'client_secret_basic';
  if(!Array.isArray(uris)||!uris.length||uris.length>3||!uris.every(validRedirect)||!metadata.token_endpoint_auth_methods_supported.includes(method)){console.warn('DCR rejected: redirect or auth method unsupported');return r.status(400).json({error:'invalid_client_metadata'});}
  const id=rand(),cs=method==='none'?undefined:rand();
  if(!await db.save('client',id,{uris,method,cs:cs?hash(cs):null,exp:Date.now()+30*86400000}))return r.status(429).json({error:'temporarily_unavailable'});
  console.log('DCR registration accepted');r.status(201).json({client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),...(cs?{client_secret:cs,client_secret_expires_at:0}:{}),redirect_uris:uris,token_endpoint_auth_method:method,grant_types:['authorization_code'],response_types:['code'],scope});
 }));
 const form=express.urlencoded({extended:false,limit:'8kb'});
 app.get('/oauth/authorize',wrap(async(q,r,db)=>{
  const b=q.query,c=await db.get('client',b.client_id);
  const reason=!enabled?'disabled':!c?'unknown_client':!c.uris.includes(b.redirect_uri)?'redirect_mismatch':b.response_type!=='code'?'response_type':b.code_challenge_method!=='S256'||typeof b.code_challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code_challenge)?'pkce':b.resource&&b.resource!==resource?'resource':b.scope&&b.scope!==scope?'scope':typeof b.state!=='string'||!b.state||b.state.length>2048?'state':null;
  if(reason){console.warn('OAuth authorization rejected: '+reason);return r.status(400).send('Invalid authorization request'+(reason==='unknown_client'?': reconnect the app to register again.':'') )}
  const nonce=rand();if(!await db.save('pending',nonce,{client:b.client_id,uri:b.redirect_uri,challenge:b.code_challenge,state:b.state,exp:Date.now()+300000}))return r.status(429).send('Too many requests');
  r.set('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'").type('html').send('<meta charset="utf-8"><title>Autorizar WhatsApp</title><h1>Autorizar acceso de lectura a WhatsApp</h1><p>ChatGPT podrá consultar tus mensajes recientes. No podrá enviar mensajes.</p><form method="POST" action="/oauth/authorize"><input type="hidden" name="nonce" value="'+nonce+'"><label>Contraseña privada <input type="password" name="password" required autocomplete="current-password"></label><button>Autorizar</button></form>');
 }));
 app.post('/oauth/authorize',form,wrap(async(q,r,db)=>{
  const p=await db.take('pending',q.body?.nonce);
  if(!enabled||!p||!eq(q.body?.password||'',secret))return r.status(403).send('Autorización rechazada. Reinicia la conexión desde ChatGPT.');
  const code=rand();if(!await db.save('code',hash(code),{...p,exp:Date.now()+60000}))return r.status(429).send('Too many requests');
  const u=new URL(p.uri);u.searchParams.set('code',code);u.searchParams.set('state',p.state);u.searchParams.set('iss',origin);r.redirect(303,u.toString());
 }));
 app.post('/oauth/token',form,wrap(async(q,r,db)=>{
  const b=q.body||{};let id=b.client_id,cs=b.client_secret;const h=q.get('authorization')||'';
  if(h.startsWith('Basic ')){try{const raw=Buffer.from(h.slice(6),'base64').toString();const i=raw.indexOf(':');id=decodeURIComponent(raw.slice(0,i));cs=decodeURIComponent(raw.slice(i+1))}catch{return r.status(401).json({error:'invalid_client'})}}
  const c=await db.get('client',id);
  if(!enabled||!c||(c.method!=='none'&&(!cs||!eq(hash(cs),c.cs))))return r.status(401).json({error:'invalid_client'});
  if(b.grant_type!=='authorization_code'||typeof b.code!=='string'||typeof b.code_verifier!=='string'||!/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier)||(b.resource&&b.resource!==resource))return r.status(400).json({error:'invalid_grant'});
  const k=hash(b.code),v=await db.get('code',k);if(!v||v.client!==id||v.uri!==b.redirect_uri||!eq(hash(b.code_verifier),v.challenge))return r.status(400).json({error:'invalid_grant'});
  if(!await db.take('code',k))return r.status(400).json({error:'invalid_grant'});
  const t=rand();if(!await db.save('token',hash(t),{exp:Date.now()+3600000}))return r.status(429).json({error:'temporarily_unavailable'});r.json({access_token:t,token_type:'Bearer',expires_in:3600,scope});
 }));
 return wrap(async(q,r,db,next)=>{const h=q.get('authorization')||'';if(enabled&&h.startsWith('Bearer ')&&await db.get('token',hash(h.slice(7))))return next();r.set('WWW-Authenticate','Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="'+scope+'"');return r.status(401).json({error:'invalid_token'})});
}
