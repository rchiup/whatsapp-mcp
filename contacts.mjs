// Contacts and verified WhatsApp JID aliases. An opaque LID is never a phone number.
export function jid(value,kind){
 if(typeof value!=='string')return null;
 const normalized=value.trim().replace(/:\d+(?=@)/,'');
 if(kind&&(kind==='lid'?/^\d{1,30}$/:/^\+?[1-9]\d{7,14}$/).test(normalized))return normalized.replace(/^\+/,'')+'@'+kind;
 return /^(?:[1-9]\d{7,14}@s\.whatsapp\.net|\d{1,30}@lid)$/.test(normalized)?normalized:null;
}
export const phoneForJid=value=>jid(value)?.endsWith('@s.whatsapp.net')?'+'+jid(value).split('@')[0]:null;
const clean=value=>typeof value==='string'?value.trim().slice(0,120):'';
const normalize=value=>String(value||'').normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().trim();
export class ContactBook{
 constructor(){this.rows=new Map();this.links=new Map();this.reverse=new Map();this.revision=0;}
 named(id,name,source='push'){
  id=jid(id);name=clean(name);
  if(!id||!name)return;
  const row=this.rows.get(id)||{id};
  if(row[source]===name)return;
  this.rows.set(id,{...row,[source]:name});this.revision++;
 }
 link(lid,pn){
  lid=jid(lid,'lid');pn=jid(pn,'s.whatsapp.net');
  if(!lid?.endsWith('@lid')||!phoneForJid(pn))return;
  // Reject ambiguous mappings rather than resolving to the wrong recipient.
  const before=this.links.get(lid),other=this.reverse.get(pn);
  if(before===pn&&other===lid)return;
  if(before!==undefined&&before!==pn){this.links.set(lid,null);if(before&&this.reverse.get(before)===lid)this.reverse.set(before,null);this.reverse.set(pn,null);this.revision++;return;}
  if(other!==undefined&&other!==lid){this.reverse.set(pn,null);if(other&&this.links.get(other)===pn)this.links.set(other,null);this.links.set(lid,null);this.revision++;return;}
  this.links.set(lid,pn);this.reverse.set(pn,lid);this.revision++;
 }
 pair(a,b){
  a=jid(a);b=jid(b);
  if(a?.endsWith('@lid')&&phoneForJid(b))this.link(a,b);
  else if(b?.endsWith('@lid')&&phoneForJid(a))this.link(b,a);
 }
 contact(c){
  if(!c||typeof c!=='object')return;
  const id=jid(c.id),lid=jid(c.lid,'lid'),pn=jid(c.phoneNumber,'s.whatsapp.net')||jid(c.pn,'s.whatsapp.net');
  this.pair(id,lid);this.pair(id,pn);this.pair(lid,pn);
  for(const key of [id,lid,pn].filter(Boolean)){
   this.named(key,c.name,'saved');this.named(key,c.notify||c.verifiedName,'push');
  }
 }
 observeMessage(m){
  const k=m?.key||{},remote=k.remoteJid,participant=k.participant;
  this.pair(remote,k.remoteJidAlt);this.pair(participant,k.participantAlt);
  if(!k.fromMe)this.named(jid(remote)||jid(participant),m.pushName,'push');
 }
 seed(m){
  if(!m?.fromMe){const id=jid(m.chat)||jid(m.key?.participant);if(id&&!this.rows.get(id)?.push)this.named(id,m.name,'push')}
 }
 async resolve(id,lookup){
  id=jid(id);if(!id)return null;
  if(phoneForJid(id))return phoneForJid(id);
  if(!this.links.has(id)&&lookup){
   try{const pn=await lookup(id);if(pn)this.link(id,pn)}catch{}
  }
  const pn=this.links.get(id);
  return pn&&this.reverse.get(pn)===id?phoneForJid(pn):null;
 }
 async search(query,limit,lookup){
  const q=normalize(query),digits=q.replace(/[^\d]/g,'');
  const candidates=[...this.rows.values()].map(row=>{
   const labels=[row.saved,row.push].filter(Boolean).map(normalize);
   const phone=phoneForJid(row.id)||phoneForJid(this.links.get(row.id));
   const exact=labels.includes(q)||phone===q||phone?.slice(1)===q;
   const nameMatch=labels.some(n=>n.includes(q));
   const numberMatch=/^\+?[\d\s()-]+$/.test(q)&&digits.length>=4&&phone?.includes(digits);
   return {row,rank:exact?0:nameMatch?1:numberMatch?2:3,matched:!q||exact||nameMatch||numberMatch};
  }).filter(x=>x.matched).sort((a,b)=>a.rank-b.rank||Number(!a.row.saved)-Number(!b.row.saved)||(a.row.saved||a.row.push||'').localeCompare(b.row.saved||b.row.push||''));
  const found=new Map();
  for(const {row} of candidates.slice(0,Math.max(100,limit*4))){
   const phone=await this.resolve(row.id,lookup),key=phone||row.id;
   const old=found.get(key),name=row.saved||row.push;
   if(!old||(row.saved&&!old.saved))found.set(key,{name,phone,jid:phone?phone.slice(1)+'@s.whatsapp.net':row.id,saved:!!row.saved,source:row.saved?'address_book':'whatsapp_profile'});
  }
  return [...found.values()].slice(0,limit).map(({saved,...r})=>r);
 }
 snapshot(){return {rows:[...this.rows.values()],links:[...this.links],reverse:[...this.reverse]};}
 restore(data){
  for(const row of data?.rows||[]){this.named(row.id,row.saved,'saved');this.named(row.id,row.push,'push')}
  for(const [lid,pn] of data?.links||[])if(pn)this.link(lid,pn);
  for(const [lid,pn] of data?.links||[])if(pn===null&&jid(lid)?.endsWith('@lid'))this.links.set(lid,null);
  for(const [pn,lid] of data?.reverse||[])if(lid===null&&phoneForJid(pn))this.reverse.set(pn,null);
 }
}
