import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHmac} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {openStorage} from './storage.mjs';
import {createBusinessReply,updateThread} from './business.mjs';
import {parseWebhook,validSignature,installWebhook,createCloudClient} from './cloud.mjs';
import {createAgent,buildMessages,unverified,cleanProfile} from './agent.mjs';
import {createWorker} from './worker.mjs';
import {installPanel} from './panel.mjs';
import {buildEnv} from './setup.mjs';

const phoneNumberId='100',appSecret='app-secret',ts=()=>Math.floor(Date.now()/1000);
const profile=cleanProfile({nombre:'Café Sur',catalogo:'Café en grano 1 kg: $12.990. Tienda: cafesur.cl'});
const hook=(messages,extra={},field='messages')=>({entry:[{changes:[{field,value:{metadata:{phone_number_id:phoneNumberId},contacts:[{wa_id:'56911112222',profile:{name:'Ana'}}],messages,...extra}}]}]});
const incoming=(id,body,over={})=>({from:'56911112222',id,timestamp:String(ts()),type:'text',text:{body},...over});

async function setup(){
 const db=new PGlite();
 const pool={query:async(sql,params=[])=>{const r=await db.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0}},async connect(){return {...pool,release(){}}},on(){},async end(){}};
 process.env.STORAGE_KEY=randomBytes(32).toString('base64');process.env.DATABASE_URL='test-only';
 await db.exec(await readFile(new URL('./business-pilot/schema.sql',import.meta.url),'utf8'));
 const storage=await openStorage({pool,businessMode:true,instanceOrigin:'https://pilot.example'});
 return {db,storage,inbox:storage.business};
}
const listen=async app=>{const s=app.listen(0,'127.0.0.1');await new Promise(r=>s.once('listening',r));return {base:'http://127.0.0.1:'+s.address().port,close:()=>new Promise(r=>s.close(r))}};

test('cloud webhook parsing: text, media, user ids, echoes, failures; ignores other numbers and groups',()=>{
 const parse=b=>parseWebhook(b,{phoneNumberId});
 const [e]=parse(hook([incoming('m1','Hola')])).events;
 assert.deepEqual([e.chat,e.text,e.name,e.fromMe],['56911112222@s.whatsapp.net','Hola','Ana',false]);
 assert.match(parse(hook([incoming('m2','',{type:'audio',audio:{id:'x'},text:undefined})])).events[0].text,/un audio/);
 assert.equal(parse(hook([incoming('m3','Hola',{from:undefined,from_user_id:'CL.123abc'})])).events[0].chat,'CL.123abc');
 assert.equal(parse(hook([incoming('m4','Hola',{group_id:'g'})])).events.length,0);
 assert.equal(parse(hook([incoming('m5','x',{type:'reaction',text:undefined})])).events.length,0);
 assert.equal(parse(hook([incoming('m6','Hola',{timestamp:String(ts()-90000)})])).events.length,0);
 assert.equal(parseWebhook(hook([incoming('m7','Hola')]),{phoneNumberId:'other'}).events.length,0);
 const echo=parse(hook(undefined,{message_echoes:[{...incoming('m8','Yo respondo'),to:'56911112222'}]},'smb_message_echoes')).events[0];
 assert.equal(echo.fromMe,true);
 const failed=parse(hook(undefined,{statuses:[{id:'out',status:'failed',recipient_id:'56911112222',errors:[{code:131047}]}]})).failures[0];
 assert.match(failed.reason,/131047/);
 assert.deepEqual(parse({}),{events:[],failures:[]});
});

test('webhook requires a valid signature, stores once, and asks Meta to retry if storage fails',async()=>{
 const {db,inbox}=await setup(),app=express(),ids=[];let current=inbox;
 installWebhook(app,{appSecret,verifyToken:'verify',phoneNumberId,getInbox:()=>current,onIncoming:id=>ids.push(id)});
 const s=await listen(app),url=s.base+'/webhooks/whatsapp';
 const post=(body,key=appSecret)=>{const raw=JSON.stringify(body);return fetch(url,{method:'POST',body:raw,headers:{'Content-Type':'application/json','X-Hub-Signature-256':'sha256='+createHmac('sha256',key).update(raw).digest('hex')}})};
 try{
  const verify=t=>fetch(url+'?hub.mode=subscribe&hub.challenge=42&hub.verify_token='+t);
  assert.equal(await (await verify('verify')).text(),'42');assert.equal((await verify('bad')).status,403);
  assert.equal((await post(hook([incoming('a','Hola')]),'wrong')).status,401);
  assert.equal((await fetch(url,{method:'POST',body:'{}'})).status,401);
  assert.equal(validSignature(undefined,'sha256=x',appSecret),false);
  assert.equal((await inbox.list()).length,0);
  const message=hook([incoming('a','Hola')]);
  assert.equal((await post(message)).status,200);assert.equal((await post(message)).status,200);
  const [t]=await inbox.list();assert.equal(t.context.length,1);assert.equal(ids[0],t.thread_id);
  current={capture:async()=>{throw Error('db')}};assert.equal((await post(message)).status,500);
  current=null;assert.equal((await post(message)).status,503);
 }finally{await s.close();await db.close()}
});

test('cloud client distinguishes a confirmed rejection from an unknown result',async()=>{
 const app=express(),seen=[];let status=200;app.use(express.json());
 app.post('/v26.0/100/messages',(q,r)=>{seen.push([q.get('authorization'),q.body]);r.status(status).json(status===200?{messages:[{id:'wamid.1'}]}:{error:{code:131047}})});
 const s=await listen(app),client=createCloudClient({token:'tok',phoneNumberId,baseUrl:s.base});
 try{
  assert.equal((await client.sendMessage('56911112222@s.whatsapp.net',{text:'Hola'})).key.id,'wamid.1');
  assert.equal(seen[0][0],'Bearer tok');assert.equal(seen[0][1].to,'56911112222');
  await client.sendMessage('CL.abc1',{text:'Hola'});assert.equal(seen[1][1].recipient,'CL.abc1');assert.equal(seen[1][1].to,undefined);
  status=400;await assert.rejects(client.sendMessage('CL.abc1',{text:'x'}),e=>e.rejected===true&&/131047/.test(e.message));
  status=500;await assert.rejects(client.sendMessage('CL.abc1',{text:'x'}),e=>e.rejected===false);
 }finally{await s.close()}
});

test('replies stay in context, human conversations stay human, crossed messages survive',async()=>{
 const {db,inbox}=await setup();
 try{
  const chat='56911112222@s.whatsapp.net',ev=(id,text,over={})=>({chat,id,ts:ts(),fromMe:false,text,name:'Ana',...over});
  const id=await inbox.capture(ev('1','Hola'));
  let onSend=async()=>{},n=0;
  const sock={sendMessage:async()=>{await onSend();return {key:{id:'out'+(++n)}}}};
  const bot=createBusinessReply({getSocket:()=>sock,getInbox:()=>inbox,mode:'send',exclusive:false,perMinute:60});
  const owner=createBusinessReply({getSocket:()=>sock,getInbox:()=>inbox,mode:'send',owner:true});
  let t=await inbox.get(id);
  onSend=async()=>{await inbox.capture(ev('2','¿Y despacho?',{ts:ts()+1}))};
  assert.equal((await bot({thread_id:id,revision:t.revision,text:'Hola Ana'})).status,'submitted');
  t=await inbox.get(id);
  assert.equal(t.status,'pending');assert.deepEqual(t.context.map(m=>m.text),['Hola','Hola Ana','¿Y despacho?']);
  onSend=async()=>{};
  assert.equal((await bot({thread_id:id,revision:t.revision,text:'Te derivo',handoff:'Pide persona'})).status,'submitted');
  t=await inbox.get(id);assert.equal(t.status,'handoff');assert.equal(t.reason,'Pide persona');
  await inbox.capture(ev('3','¿Hola?',{ts:ts()+2}));
  t=await inbox.get(id);assert.equal(t.status,'handoff');
  assert.equal((await bot({thread_id:id,revision:t.revision,text:'bot'})).status,'stale_or_handled');
  assert.equal((await owner({thread_id:id,revision:t.revision,text:'Soy Rosa'})).status,'submitted');
  assert.equal((await owner({thread_id:id,revision:t.revision,text:'Soy Rosa'})).status,'stale_or_handled');
  t=await inbox.get(id);assert.equal(t.status,'handoff');
  assert.equal(await inbox.failed(chat,'otro','x'),false);
  assert.equal(await inbox.failed(chat,t.messageId,'No entregado'),true);
  t=await inbox.get(id);assert.equal(t.reason,'No entregado');
  assert.equal((await inbox.release(id,t.revision,true)).ok,true);
  await inbox.capture(ev('4','Otra cosa',{ts:ts()+3}));
  t=await inbox.get(id);assert.equal(t.status,'pending');
  onSend=async()=>{throw Object.assign(Error('WhatsApp rechazó'),{rejected:true})};
  assert.equal((await bot({thread_id:id,revision:t.revision,text:'x'})).status,'rejected');
  t=await inbox.get(id);assert.equal(t.status,'handoff');assert.equal(t.draft,'x');
 }finally{await db.close()}
});

test('a late customer message is kept, and an old handoff expires after a silent day',()=>{
 const e=(id,t,over={})=>({chat:'1@lid',id,ts:t,fromMe:false,text:id,name:'',...over});
 const a=updateThread(null,e('b',100));
 assert.deepEqual(updateThread(a,e('a',90)).context.map(m=>m.text),['a','b']);
 const late=updateThread(a,e('mine',80,{fromMe:true}));assert.equal(late.status,'pending');assert.equal(late.revision,a.revision);
 const h={...a,status:'handoff',human:true,reason:'r'};
 assert.equal(updateThread(h,e('c',200)).status,'handoff');assert.equal(updateThread(h,e('c',100+86401)).status,'pending');
});

test('agent request, decision parsing and price and link checks',async()=>{
 let sent,answer={accion:'responder',respuesta:' El kilo cuesta $12.990. ',motivo:''},stop='end_turn';
 const client={beta:{messages:{create:async p=>{sent=p;return {stop_reason:stop,content:[{type:'thinking',thinking:''},{type:'text',text:JSON.stringify(answer)}]}}}}};
 const decide=createAgent({client});
 assert.equal((await decide(profile,[{fromMe:false,text:'¿Precio?'}])).respuesta,'El kilo cuesta $12.990.');
 assert.match(sent.system[0].text,/Café Sur/);assert.equal(sent.fallbacks,'default');assert.equal(sent.messages.at(-1).role,'user');
 await createAgent({client,model:'claude-haiku-5-5'})(profile,[{fromMe:false,text:'x'}]);assert.equal(sent.fallbacks,undefined);
 stop='refusal';await assert.rejects(decide(profile,[{fromMe:false,text:'x'}]),/model-refusal/);
 stop='end_turn';answer={accion:'otra'};await assert.rejects(decide(profile,[{fromMe:false,text:'x'}]));
 assert.deepEqual(buildMessages([{fromMe:true,text:'a'},{fromMe:false,text:'b'},{fromMe:true,text:'c'}]).map(m=>m.role),['user','assistant','user']);
 assert.equal(unverified('Vale $12.990, míralo en https://www.cafesur.cl/x. Gracias.',profile),null);
 assert.match(unverified('Te lo dejo en $9.990',profile),/9990/);assert.match(unverified('Con 20% de descuento',profile),/20/);
 assert.match(unverified('Paga en http://estafa.example',profile),/estafa/);
 assert.equal(unverified('Tenemos 3 opciones.Dime cuál prefieres',profile),null);
});

test('worker: drafts, automatic replies, blocked prices, handoff, retries and pause',async()=>{
 const {db,inbox}=await setup();
 try{
  let decision,calls=0,sends=[],notes=0,current=profile,n=0;
  const decide=async()=>{calls++;if(decision instanceof Error)throw decision;return decision};
  const sock={sendMessage:async(chat,{text})=>{sends.push(text);return {key:{id:'o'+sends.length}}}};
  const make=(mode,over={})=>createWorker({getInbox:()=>inbox,getProfile:async()=>current,decide,mode,notify:async()=>{notes++},retryDelay:1e6,
   reply:createBusinessReply({getSocket:()=>sock,getInbox:()=>inbox,mode,perMinute:60,exclusive:false}),...over});
  const fresh=async()=>inbox.capture({chat:(++n)+'11112222@s.whatsapp.net',id:'m'+n,ts:ts(),fromMe:false,text:'¿Precio?',name:''});
  const ok={accion:'responder',respuesta:'Cuesta $12.990.',motivo:''};
  decision=ok;let id=await fresh();
  await make('draft').run(id);await make('draft').run(id);
  assert.equal((await inbox.get(id)).draft,'Cuesta $12.990.');assert.equal(calls,1);assert.equal(sends.length,0);
  id=await fresh();await make('send').run(id);assert.equal((await inbox.get(id)).status,'submitted');assert.equal(sends.length,1);
  decision={...ok,respuesta:'Cuesta $1.'};id=await fresh();await make('send').run(id);
  let t=await inbox.get(id);assert.equal(t.status,'handoff');assert.equal(t.draft,'Cuesta $1.');assert.equal(sends.length,1);assert.equal(notes,1);
  decision={accion:'derivar',respuesta:'Te contactará una persona.',motivo:'Quiere reembolso'};id=await fresh();await make('send').run(id);
  t=await inbox.get(id);assert.equal(t.status,'handoff');assert.equal(t.reason,'Quiere reembolso');assert.equal(sends.length,2);
  decision=Error('model-refusal');id=await fresh();const w=make('send');
  await w.run(id);await w.run(id);assert.equal((await inbox.get(id)).status,'pending');
  await w.run(id);assert.equal((await inbox.get(id)).status,'handoff');
  decision=ok;current={...profile,paused:true};id=await fresh();calls=0;await make('send').run(id);assert.equal(calls,0);
  current=profile;await make('send',{healthy:()=>false}).run(id);assert.equal(calls,0);
  await make('send',{maxPerHour:0}).run(id);assert.equal((await inbox.get(id)).status,'handoff');
  id=await fresh();const s=make('send',{delay:0});await s.sweep();
  for(let i=0;i<50&&(await inbox.get(id)).status!=='submitted';i++)await new Promise(r=>setTimeout(r,20));
  assert.equal((await inbox.get(id)).status,'submitted');
 }finally{await db.close()}
});

test('panel: password, same-origin forms, escaping, profile, sending and release',async()=>{
 const {db,storage,inbox}=await setup(),app=express(),sent=[],sock={sendMessage:async(c,{text})=>{sent.push(text);return {key:{id:'p'+sent.length}}}};
 const reply=createBusinessReply({getSocket:()=>sock,getInbox:()=>inbox,mode:'send',owner:true});
 installPanel(app,{authorized:(q,r,next)=>q.get('authorization')==='ok'?next():r.sendStatus(401),mode:'draft',channel:'cloud',getStorage:()=>storage,getStatus:()=>'connected',reply,
  decide:async()=>({accion:'responder',respuesta:'<b>Hola</b>',motivo:''})});
 const s=await listen(app),get=p=>fetch(s.base+p,{headers:{authorization:'ok'}}).then(r=>r.text());
 const post=(p,body,origin=s.base)=>fetch(s.base+p,{method:'POST',redirect:'manual',headers:{authorization:'ok',...(origin?{origin}:{})},body:new URLSearchParams(body)});
 try{
  assert.equal((await fetch(s.base+'/panel')).status,401);
  assert.equal((await post('/panel/negocio',{nombre:'x'},'https://evil.example')).status,403);
  assert.equal((await post('/panel/negocio',{nombre:'x'},null)).status,403);
  assert.match(await get('/panel'),/completa <a href="\/panel\/negocio"/);
  assert.equal((await post('/panel/negocio',{nombre:'"><script>',catalogo:'Café $5.000'})).status,303);
  assert.ok(!(await get('/panel/negocio')).includes('<script>'));assert.equal((await storage.profile.load()).catalogo,'Café $5.000');
  const raw=(await db.query("SELECT payload FROM wa_mcp_state WHERE id='business:profile'")).rows[0].payload;assert.ok(!Buffer.from(raw).includes('Café'));
  assert.match(await (await post('/panel/probar',{q:'hola'})).text(),/&lt;b&gt;Hola/);
  const id=await inbox.capture({chat:'56911112222@s.whatsapp.net',id:'1',ts:ts(),fromMe:false,text:'<img src=x>',name:'Ana'});
  const html=await get('/panel');assert.ok(html.includes('&lt;img src=x&gt;')&&!html.includes('<img'));
  let t=await inbox.get(id);
  assert.match((await post('/panel/responder',{thread_id:id,revision:t.revision,text:'Hola Ana'})).headers.get('location'),/submitted/);
  assert.match((await post('/panel/responder',{thread_id:id,revision:t.revision,text:'Hola Ana'})).headers.get('location'),/stale/);
  assert.deepEqual(sent,['Hola Ana']);
  t=await inbox.get(id);assert.match((await post('/panel/cerrar',{thread_id:id,revision:t.revision})).headers.get('location'),/released/);
  assert.equal((await inbox.get(id)).status,'handled');
 }finally{await s.close();await db.close()}
});

test('setup generates independent secrets and rejects unsafe values',()=>{
 const a=buildEnv({domain:'agente.minegocio.cl'}),b=buildEnv({domain:'agente.minegocio.cl'});
 assert.equal(Buffer.from(a.STORAGE_KEY,'base64').length,32);assert.ok(a.OWNER_PASSWORD.length>=24);
 for(const k of ['OWNER_PASSWORD','STORAGE_KEY','POSTGRES_PASSWORD','WA_VERIFY_TOKEN'])assert.notEqual(a[k],b[k]);
 assert.equal(a.BUSINESS_REPLY_MODE,'draft');
 assert.throws(()=>buildEnv({domain:'https://x.cl/'}));assert.throws(()=>buildEnv({domain:'x.cl',accessToken:'a\nB=1'}));
});
