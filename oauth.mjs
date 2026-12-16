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
export function installOAuth(app,secret){
 const clients=new Map(), pending=new Map(), codes=new Map(), tokens=new Map();
 const enabled=secret.length>=24;
 const clean=()=>{for(const m of [clients,pending,codes,tokens])for(const [k,v] of m)if(v.exp<Date.now())m.delete(k)};
 const tick=setInterval(clean,60000);tick.unref();
 const metadata={issuer:origin,authorization_response_iss_parameter_supported:true,authorization_endpoint:origin+'/oauth/authorize',token_endpoint:origin+'/oauth/token',registration_endpoint:origin+'/oauth/register',response_types_supported:['code'],grant_types_supported:['authorization_code'],code_challenge_methods_supported:['S256'],token_endpoint_auth_methods_supported:['none','client_secret_post','client_secret_basic'],scopes_supported:[scope]};
 const protectedMeta={resource,authorization_servers:[origin],scopes_supported:[scope],bearer_methods_supported:['header']};
 app.get('/.well-known/oauth-authorization-server',(q,r)=>r.json(metadata));
 app.get(['/.well-known/oauth-protected-resource','/.well-known/oauth-protected-resource/mcp'],(q,r)=>r.json(protectedMeta));
 app.post('/oauth/register',(q,r)=>{
  clean();if(!enabled||clients.size>=100)return r.status(429).json({error:'temporarily_unavailable'});
  const b=q.body||{},uris=b.redirect_uris,method=b.token_endpoint_auth_method||'client_secret_basic';
  if(!Array.isArray(uris)||!uris.length||uris.length>3||!uris.every(validRedirect)||!metadata.token_endpoint_auth_methods_supported.includes(method)){console.warn('DCR rejected: redirect or auth method unsupported');return r.status(400).json({error:'invalid_client_metadata'});}
  const id=rand(),cs=method==='none'?undefined:rand();
  clients.set(id,{uris,method,cs:cs?hash(cs):null,exp:Date.now()+30*86400000});
  console.log('DCR registration accepted');r.status(201).json({client_id:id,client_id_issued_at:Math.floor(Date.now()/1000),...(cs?{client_secret:cs,client_secret_expires_at:0}:{}),redirect_uris:uris,token_endpoint_auth_method:method,grant_types:['authorization_code'],response_types:['code'],scope});
 });
 const authBasic=q=>{const h=q.get('authorization')||'';return enabled&&eq(h,'Basic '+Buffer.from('owner:'+secret).toString('base64'))};
 const form=express.urlencoded({extended:false,limit:'8kb'});
 app.get('/oauth/authorize',(q,r)=>{
  clean();const b=q.query,c=clients.get(b.client_id);
  if(!enabled||!c||!c.uris.includes(b.redirect_uri)||b.response_type!=='code'||b.code_challenge_method!=='S256'||typeof b.code_challenge!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(b.code_challenge)|| (b.resource&&b.resource!==resource)|| (b.scope&&b.scope!==scope)||typeof b.state!=='string'||b.state.length>2048)return r.status(400).send('Invalid authorization request');
  if(pending.size>=100)return r.status(429).send('Too many requests');
  const nonce=rand();pending.set(nonce,{client:b.client_id,uri:b.redirect_uri,challenge:b.code_challenge,state:b.state,exp:Date.now()+300000});
  r.set('Content-Security-Policy',"default-src 'none'; form-action 'self'; frame-ancestors 'none'").type('html').send('<meta charset="utf-8"><title>Autorizar WhatsApp</title><h1>Autorizar acceso de lectura a WhatsApp</h1><p>ChatGPT podrá consultar tus mensajes recientes. No podrá enviar mensajes.</p><form method="POST" action="/oauth/authorize"><input type="hidden" name="nonce" value="'+nonce+'"><label>Contraseña privada <input type="password" name="password" required autocomplete="current-password"></label><button>Autorizar</button></form>');
 });
 app.post('/oauth/authorize',form,(q,r)=>{
  clean();const n=q.body?.nonce,p=pending.get(n);pending.delete(n);
  if(!enabled||!p||!eq(q.body?.password||'',secret))return r.status(403).send('Autorización rechazada. Reinicia la conexión desde ChatGPT.');
  const code=rand();codes.set(hash(code),{...p,exp:Date.now()+60000});
  const u=new URL(p.uri);u.searchParams.set('code',code);u.searchParams.set('state',p.state);u.searchParams.set('iss',origin);r.redirect(303,u.toString());
 });
 app.post('/oauth/token',form,(q,r)=>{
  clean();const b=q.body||{};let id=b.client_id,cs=b.client_secret;const h=q.get('authorization')||'';
  if(h.startsWith('Basic ')){try{const raw=Buffer.from(h.slice(6),'base64').toString();const i=raw.indexOf(':');id=decodeURIComponent(raw.slice(0,i));cs=decodeURIComponent(raw.slice(i+1))}catch{return r.status(401).json({error:'invalid_client'})}}
  const c=clients.get(id);
  if(!enabled||!c||(c.method!=='none'&&(!cs||!eq(hash(cs),c.cs))))return r.status(401).json({error:'invalid_client'});
  if(b.grant_type!=='authorization_code'||typeof b.code!=='string'||typeof b.code_verifier!=='string'||!/^[A-Za-z0-9._~-]{43,128}$/.test(b.code_verifier)||(b.resource&&b.resource!==resource))return r.status(400).json({error:'invalid_grant'});
  const k=hash(b.code),v=codes.get(k);if(!v||v.client!==id||v.uri!==b.redirect_uri||!eq(hash(b.code_verifier),v.challenge))return r.status(400).json({error:'invalid_grant'});
  codes.delete(k);if(tokens.size>=100)return r.status(429).json({error:'temporarily_unavailable'});
  const t=rand();tokens.set(hash(t),{exp:Date.now()+3600000});r.json({access_token:t,token_type:'Bearer',expires_in:3600,scope});
 });
 return (q,r,next)=>{clean();const h=q.get('authorization')||'';if(enabled&&h.startsWith('Bearer ')&&tokens.has(hash(h.slice(7))))return next();r.set('WWW-Authenticate','Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp", scope="'+scope+'"');return r.status(401).json({error:'invalid_token'})};
}
