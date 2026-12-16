import express from 'express';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {installOAuth} from './oauth.mjs';
const password='test-owner-password-0123456789';
const map=new Map();
const store={get:async(k,id)=>map.get(k+':'+id),save:async(k,id,v)=>{map.set(k+':'+id,v);return true},take:async(k,id)=>{const key=k+':'+id,v=map.get(key);map.delete(key);return v}};
async function start(){
 const app=express();app.use(express.json());
 const auth=installOAuth(app,password,()=>store);
 app.post('/mcp',auth,(_,r)=>r.json({ok:true}));
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s))});
 const url='http://127.0.0.1:'+server.address().port;
 return {url,close:()=>new Promise(r=>server.close(r))};
}
test('OAuth survives process recreation; PKCE, one-time codes, refresh rotation, and access checks',async()=>{
 const redirect_uri='https://chatgpt.com/connector_platform_oauth_redirect';
 const verifier='v'.repeat(43), challenge=createHash('sha256').update(verifier).digest('base64url');
 let a=await start();
 const req=(path,options={})=>fetch(a.url+path,{redirect:'manual',...options});
 const post=(path,body)=>req(path,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(body)});
 try{
  assert.equal((await req('/mcp',{method:'POST'})).status,401);
  const registration=await req('/oauth/register',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({redirect_uris:[redirect_uri],token_endpoint_auth_method:'none'})});
  assert.equal(registration.status,201);const {client_id}=await registration.json();
  await a.close();a=await start();
  const query=new URLSearchParams({client_id,redirect_uri,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,state:'test'});
  const authorize=await req('/oauth/authorize?'+query);
  assert.equal(authorize.status,200);
  const nonce=(await authorize.text()).match(/name="nonce" value="([^"]+)"/)[1];
  const approval=await post('/oauth/authorize',{nonce,password});
  assert.equal(approval.status,303);
  const code=new URL(approval.headers.get('location')).searchParams.get('code');
  const data={grant_type:'authorization_code',client_id,redirect_uri,code,code_verifier:verifier};
  assert.equal((await post('/oauth/token',{...data,code_verifier:'x'.repeat(43)})).status,400);
  const exchange=await post('/oauth/token',data);assert.equal(exchange.status,200);
  const tokens=await exchange.json();assert.ok(tokens.access_token&&tokens.refresh_token);
  assert.equal((await post('/oauth/token',data)).status,400);
  await a.close();a=await start();
  assert.equal((await req('/mcp',{method:'POST',headers:{authorization:'Bearer '+tokens.access_token}})).status,200);
  const refresh={grant_type:'refresh_token',client_id,refresh_token:tokens.refresh_token};
  assert.equal((await post('/oauth/token',refresh)).status,200);
  assert.equal((await post('/oauth/token',refresh)).status,400);
 }finally{await a.close()}
});
