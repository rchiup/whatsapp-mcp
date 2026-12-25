import test from 'node:test';
import assert from 'node:assert/strict';
import {ContactBook, jid, phoneForJid} from './contacts.mjs';
const lid='123456789012345678@lid',pn='56911112222@s.whatsapp.net';
test('opaque IDs never become guessed telephone numbers', async()=>{
 const book=new ContactBook();book.seed({chat:lid,name:'Álvaro Test',fromMe:false});
 assert.equal(phoneForJid(lid),null);
 assert.equal((await book.search('alvaro',10))[0].phone,null);
 assert.equal((await book.search('alvaro',10,async()=>pn))[0].phone,'+56911112222');
 assert.equal((await book.search('alvaro',10))[0].phone,'+56911112222');
});
test('contact-only entries, saved names, aliases and device-normalized JIDs',async()=>{
 const book=new ContactBook();
 book.contact({id:lid,phoneNumber:pn,name:'María Test',notify:'M Test'});
 book.contact({id:pn,name:'María Test'});
 assert.equal(jid('56911112222:3@s.whatsapp.net'),pn);
 const out=await book.search('maria',10);
 assert.equal(out.length,1);assert.equal(out[0].source,'address_book');assert.equal(out[0].phone,'+56911112222');
 const restored=new ContactBook();restored.restore(book.snapshot());
 assert.deepEqual(await restored.search('maria',10),out);
});
test('learn alternate JIDs from messages but never name a sent message or group chat as recipient',async()=>{
 const book=new ContactBook();
 book.observeMessage({key:{remoteJid:lid,remoteJidAlt:pn,fromMe:true},pushName:'Me'});
 book.observeMessage({key:{remoteJid:'123@g.us',participant:lid,participantAlt:pn,fromMe:false},pushName:'Actual Sender'});
 assert.equal((await book.search('Me',10)).length,0);
 assert.equal((await book.search('Actual Sender',10))[0].phone,'+56911112222');
 book.seed({chat:'123@g.us',name:'Group',fromMe:false});
 assert.equal((await book.search('Group',10)).length,0);
});
test('do not resolve conflicting mappings',async()=>{
 const book=new ContactBook();book.contact({id:lid,phoneNumber:pn,name:'Person'});
 book.link(lid,'56933334444@s.whatsapp.net');
 assert.equal(await book.resolve(lid),null);
 const restored=new ContactBook();restored.restore(book.snapshot());
 assert.equal(await restored.resolve(lid),null);
});
test('same name with different phones returns both candidates, no guessing',async()=>{
 const book=new ContactBook();
 book.contact({id:pn,name:'Same Name'});book.contact({id:'56933334444@s.whatsapp.net',name:'Same Name'});
 assert.equal((await book.search('Same Name',10)).length,2);
});
test('saved and push names are searchable; old history cannot overwrite a known name', async()=>{
 const book=new ContactBook();book.contact({id:pn,name:'Saved Name',notify:'New Profile'});
 book.seed({chat:pn,name:'Old Profile',fromMe:false});
 assert.equal((await book.search('Old Profile',10)).length,0);
 assert.equal((await book.search('New Profile',10))[0].name,'Saved Name');
});
