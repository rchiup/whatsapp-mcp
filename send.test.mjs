import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import express from 'express';
import {installOAuth} from './oauth.mjs';
import {createSender} from './send.mjs';
test('send validates numbers, prevents duplicate requests, and never retries uncertain transmission',async()=>{
 const rows=new Map();let calls=0,fail=false;
 const outbox={async reserve(id,record){if(rows.has(id))return {fresh:false,id,record:rows.get(id)};rows.set(id,record);return {fresh:true,id}},async complete(id,record){rows.set(id,record)}};
 const socket={async onWhatsApp(p){return [{exists:true,jid:p.slice(1)+'@s.whatsapp.net'}]},async sendMessage(jid,content){calls++;assert.equal(jid,'15555550123@s.whatsapp.net');assert.equal(content.text,'synthetic');if(fail)throw Error('network');return {key:{id:'example'}}}};
 const send=createSender({getSocket:()=>socket,getOutbox:()=>outbox});
 const request={phone:'+15555550123',text:'synthetic',request_id:randomUUID()};
 assert.equal((await send({...request,phone:'group@g.us'})).status,'invalid_request');
 assert.equal((await send(request)).status,'submitted');
 assert.equal((await send(request)).status,'already_submitted');
 assert.equal((await send({...request,text:'changed'})).status,'request_id_conflict');
 assert.equal(calls,1);
 fail=true;const other={...request,request_id:randomUUID()};
 assert.equal((await send(other)).status,'uncertain');
 assert.equal((await send(other)).status,'uncertain_or_previously_attempted');
 assert.equal(calls,2);
});
test('read token cannot gain write by refresh; explicit owner approval grants both',async()=>{
 const records=new Map(),k=(a,b)=>a+':'+b;
 const db={get:async(a,b)=>records.get(k(a,b)),take:async(a,b)=>{const v=records.get(k(a,b));records.delete(k(a,b));return v;},save:async(a,b,v)=>{records.set(k(a,b),v);return true}};
 const app=express(),secret='test-only-owner-password-1234567890';
 app.use(express.json());const auth=installOAuth(app,secret,()=>db);
 app.get('/scopes',auth,(q,r)=>r.json(r.locals.oauthScopes));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const base='http://127.0.0.1:'+server.address().port,uri='https://chatgpt.com/connector_platform_oauth_redirect';
 const form=(p,b)=>fetch(base+p,{method:'POST',body:new URLSearchParams(b),redirect:'manual'});
 try{
  const reg=await fetch(base+'/oauth/register',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({redirect_uris:[uri],token_endpoint_auth_method:'none'})});
  const {client_id}=await reg.json(),verifier='a'.repeat(43),challenge=createHash('sha256').update(verifier).digest('base64url');
  async function grant(scope,allowSend=scope.includes("send")){
   const res=await fetch(base+'/oauth/authorize?'+new URLSearchParams({client_id,redirect_uri:uri,response_type:'code',code_challenge_method:'S256',code_challenge:challenge,scope}));
   const html=await res.text();assert.equal(res.status,200);if(scope.includes('send'))assert.match(html,/enviar mensajes de texto/);
   const nonce=html.match(/name="nonce" value="([^"]+)"/)[1];
   const approved=await form('/oauth/authorize',{nonce,password:secret,...(allowSend?{allow_send:'yes'}:{})});
   const code=new URL(approved.headers.get('location')).searchParams.get('code');
   return {client_id,redirect_uri:uri,grant_type:'authorization_code',code,code_verifier:verifier};
  }
  const readGrant=await grant('whatsapp.read');
  assert.equal((await form('/oauth/token',{...readGrant,scope:'whatsapp.send'})).status,400);
  const readTokens=await (await form('/oauth/token',readGrant)).json();
  assert.deepEqual(await (await fetch(base+'/scopes',{headers:{authorization:'Bearer '+readTokens.access_token}})).json(),['whatsapp.read']);
  assert.equal((await form('/oauth/token',{client_id,grant_type:'refresh_token',refresh_token:readTokens.refresh_token,scope:'whatsapp.read whatsapp.send'})).status,400);
  const both=await (await form('/oauth/token',await grant('whatsapp.read whatsapp.send'))).json();
  assert.deepEqual(await (await fetch(base+'/scopes',{headers:{authorization:'Bearer '+both.access_token}})).json(),['whatsapp.read','whatsapp.send']);
  const optedIn=await (await form('/oauth/token',await grant('whatsapp.read',true))).json();
  assert.deepEqual(await (await fetch(base+'/scopes',{headers:{authorization:'Bearer '+optedIn.access_token}})).json(),['whatsapp.read','whatsapp.send']);
 }finally{await new Promise(r=>server.close(r));}
});
