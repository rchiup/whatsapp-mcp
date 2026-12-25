import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createCipheriv,createDecipheriv} from 'node:crypto';
import {PGlite} from '@electric-sql/pglite';
import {readFile} from 'node:fs/promises';
import {openStorage} from './storage.mjs';
import {publicOrigin} from './oauth.mjs';
import {businessEvent,updateThread,createBusinessStore,createBusinessReply} from './business.mjs';
const now=Date.now(),ts=Math.floor(now/1000);
const wa=(id='a',overrides={})=>({key:{remoteJid:'56911112222@s.whatsapp.net',id,fromMe:false},messageTimestamp:ts,message:{conversation:'¿Tienen stock?'},pushName:'Prueba',...overrides});
test('select only recent direct incoming text or outbound activity',()=>{
 assert.ok(businessEvent(wa(),now));
 for(const chat of ['status@broadcast','123@g.us','123@newsletter','bad'])assert.equal(businessEvent(wa('a',{key:{remoteJid:chat,id:'a'}}),now),null);
 assert.equal(businessEvent(wa('a',{messageTimestamp:ts-86401}),now),null);
 assert.equal(businessEvent(wa('a',{message:{ephemeralMessage:{message:{conversation:'private'}}}}),now),null);
 assert.equal(businessEvent(wa('a',{message:{imageMessage:{caption:'image'}}}),now),null);
 const v=businessEvent(wa('a',{key:{remoteJid:'890@lid',id:'a',fromMe:true},message:{imageMessage:{}}}),now);
 assert.ok(v?.fromMe);
});
test('deduplicate, close human-replied thread, reopen on new customer question',()=>{
 const a=businessEvent(wa(),now),first=updateThread(null,a);
 assert.equal(first.status,'pending');assert.equal(updateThread(first,a),null);
 const handled=updateThread(first,{...a,id:'out',fromMe:true});
 assert.equal(handled.status,'handled');
 assert.equal(updateThread(handled,a),null);
 const next=updateThread(handled,{...a,id:'b',text:'¿Y el precio?'});
 assert.equal(next.status,'pending');assert.notEqual(next.revision,first.revision);assert.equal(next.context.length,3);
});
test('persistent encrypted inbox, stale requests, opt-in send, dedup and uncertain result',async()=>{
 const db=new PGlite(),key=randomBytes(32);
 const pool={query:async(sql,params=[])=>{const r=await db.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0}},async connect(){return {...pool,release(){}}}};
 const encrypt=(value,id)=>{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',key,iv);c.setAAD(Buffer.from(id));return Buffer.concat([iv,c.update(JSON.stringify(value)),c.final(),c.getAuthTag()])};
 const decrypt=(buf,id)=>{buf=Buffer.from(buf);const c=createDecipheriv('aes-256-gcm',key,buf.subarray(0,12));c.setAAD(Buffer.from(id));c.setAuthTag(buf.subarray(-16));return JSON.parse(Buffer.concat([c.update(buf.subarray(12,-16)),c.final()]))};
 try{
 await db.exec(await readFile(new URL('./business-pilot/schema.sql',import.meta.url),'utf8'));
 let store=createBusinessStore({pool,key,encrypt,decrypt});
 const event=businessEvent(wa(),now);
 await store.capture(event);
 const [first]=await store.list();
 const raw=(await db.query('SELECT id,payload FROM wa_business_inbox')).rows[0];
 assert.ok(!raw.id.includes('56911112222'));assert.ok(!Buffer.from(raw.payload).includes(Buffer.from('stock')));
 store=createBusinessStore({pool,key,encrypt,decrypt});
 await store.capture(event);assert.equal((await store.list())[0].revision,first.revision);
 await store.capture({...event,id:'b',text:'¿Precio?'});
 const [latest]=await store.list();
 let sends=0,fail=false;
 const sock={sendMessage:async(jid,body)=>{sends++;assert.equal(jid,event.chat);assert.equal(body.text,'Respuesta de prueba');if(fail)throw Error('network');return {key:{id:'submitted'}}}};
 const args={thread_id:latest.thread_id,revision:latest.revision,text:'Respuesta de prueba'};
 assert.equal((await createBusinessReply({getSocket:()=>sock,getInbox:()=>store,mode:'draft'})(args)).status,'reply_disabled');
 const reply=createBusinessReply({getSocket:()=>sock,getInbox:()=>store,mode:'send'});
 assert.equal((await reply({...args,revision:first.revision})).status,'stale_or_handled');
 assert.equal(sends,0);
 assert.equal((await reply(args)).status,'submitted');
 assert.equal((await reply(args)).status,'stale_or_handled');
 assert.equal(sends,1);assert.equal((await store.list()).length,0);
 await store.capture({...event,id:'c'});const [third]=await store.list();fail=true;
 assert.equal((await reply({...args,revision:third.revision})).status,'uncertain');
 assert.equal((await reply({...args,revision:third.revision})).status,'stale_or_handled');
 assert.equal((await store.list(10,'uncertain')).length,1);assert.equal(sends,2);
 await store.capture({...event,id:'d'});const [fourth]=await store.list();
 assert.equal((await store.handoff(fourth.thread_id,fourth.revision,'Needs human')).ok,true);
 assert.equal((await store.list(10,'handoff')).length,1);
 }finally{await db.close()}
});

test('custom public origin validates HTTPS and business database cannot be reused by a different instance',async()=>{
 assert.equal(publicOrigin('https://pilot.example/'),'https://pilot.example');
 assert.throws(()=>publicOrigin('http://pilot.example'));
 assert.throws(()=>publicOrigin('https://pilot.example/mcp'));
 const db=new PGlite();
 const pool={query:async(sql,params=[])=>{const r=await db.query(sql,params);return {...r,rowCount:r.rows.length||r.affectedRows||0}},async connect(){return {...pool,release(){}}},on(){},async end(){}};
 process.env.STORAGE_KEY=randomBytes(32).toString('base64');
 process.env.DATABASE_URL='test-only';
 try{
  await db.exec(await readFile(new URL('./business-pilot/schema.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO wa_mcp_state(id,payload) VALUES('personal',decode('aa','hex'))");
  await assert.rejects(openStorage({pool,businessMode:true,instanceOrigin:'https://pilot.example'}),/fresh isolated/);
  await db.query("DELETE FROM wa_mcp_state WHERE id='personal'");
  assert.ok((await openStorage({pool,businessMode:true,instanceOrigin:'https://pilot.example'})).business);
  await assert.rejects(openStorage({pool,businessMode:true,instanceOrigin:'https://other.example'}),/different business/);
 }finally{await db.close()}
});
