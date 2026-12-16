import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import express from 'express';
import {installOAuth} from './oauth.mjs';
test('OAuth survives app restart, requires PKCE and owner approval, rejects replay and foreign redirects',async()=>{
 const rows=new Map();
 const key=(kind,id)=>kind+':'+id;
 const db={get:async(k,i)=>rows.get(key(k,i)),take:async(k,i)=>{const v=rows.get(key(k,i));rows.delete(key(k,i));return v;},save:async(k,i,v)=>{rows.set(key(k,i),v);return true;}};
 const secret='test-owner-password-1234567890';
 const redirect='https://chatgpt.com/connector_platform_oauth_redirect';
 const verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
 let server,base;
 const boot=async(owner=secret)=>{if(server)await new Promise(r=>server.close(r));const app=express();app.use(express.json());const auth=installOAuth(app,owner,()=>db);app.get('/mcp',auth,(q,r)=>r.send('ok'));server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});base='http://127.0.0.1:'+server.address().port;};
 const post=(path,data,json=false)=>fetch(base+path,{method:'POST',headers:{'content-type':json?'application/json':'application/x-www-form-urlencoded'},body:json?JSON.stringify(data):new URLSearchParams(data),redirect:'manual'});
 try{
  await boot();
  assert.equal((await fetch(base+'/mcp')).status,401);
  assert.equal((await post('/oauth/register',{redirect_uris:['https://evil.example/callback'],token_endpoint_auth_method:'none'},true)).status,400);
  const r=await post('/oauth/register',{redirect_uris:[redirect],token_endpoint_auth_method:'none'},true);assert.equal(r.status,201);const {client_id}=await r.json();
  await boot();
  const q={client_id,redirect_uri:redirect,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'csrf-state'};
  assert.equal((await fetch(base+'/oauth/authorize?'+new URLSearchParams({...q,redirect_uri:'https://evil.example'}))).status,400);
  assert.equal((await fetch(base+'/oauth/authorize?'+new URLSearchParams({...q,code_challenge_method:'plain'}))).status,400);
  const a=await fetch(base+'/oauth/authorize?'+new URLSearchParams(q));assert.equal(a.status,200);const nonce=(await a.text()).match(/name="nonce" value="([^"]+)"/)[1];
  await boot();
  const p=await post('/oauth/authorize',{nonce,password:secret});assert.equal(p.status,303);const callback=new URL(p.headers.get('location'));assert.equal(callback.origin+callback.pathname,redirect);assert.equal(callback.searchParams.get('state'),q.state);
  const body={client_id,redirect_uri:redirect,code:callback.searchParams.get('code'),code_verifier:verifier,grant_type:'authorization_code'};
  await boot();
  assert.equal((await post('/oauth/token',{...body,code_verifier:'b'.repeat(43)})).status,400);
  const t=await post('/oauth/token',body);assert.equal(t.status,200);const {access_token}=await t.json();
  assert.equal((await post('/oauth/token',body)).status,400);
  await boot();
  assert.equal((await fetch(base+'/mcp',{headers:{authorization:'Bearer '+access_token}})).status,200);
  await boot(secret+'-rotated');
  assert.equal((await fetch(base+'/mcp',{headers:{authorization:'Bearer '+access_token}})).status,401);
 }finally{if(server)await new Promise(r=>server.close(r));}
});
