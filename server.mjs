import express from 'express';
import { installOAuth } from './oauth.mjs';
import { timingSafeEqual } from 'node:crypto';
import { openStorage } from './storage.mjs';
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion, Browsers, normalizeMessageContent } from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
const app=express();
app.disable('x-powered-by');
app.use(express.json({limit:'64kb'}));
app.use((req,res,next)=>{res.set('Cache-Control','no-store');next()});
const secret=process.env.OWNER_PASSWORD || '';
const enabled=secret.length>=24;
const mcpAuth=installOAuth(app,secret,()=>storage?.oauth);
const stats={frames:0,decryptErrors:0,handlerErrors:0,flushes:0,offline:0,pendingDone:false,historyBatches:0,errors:0,queueErrors:0,parseErrors:0};
const logger=pino({level:'warn',base:null,hooks:{logMethod(args,method,level){
 if(level>=50)stats.errors++;
 if(args[1]==='failed to decrypt message')stats.decryptErrors++;
 if(args[1]==='error in handling message')stats.handlerErrors++;
 if(args[0]==='offline node processing failed')stats.queueErrors++;
}}});
// Baileys 6.7.21 may reject an internal message retry with HTTP 400.
// Do not let that recoverable, background-only rejection crash OAuth.
// All unexpected rejections retain Node's default fail-fast behavior.
let lastRetryWarning=0;
process.on('unhandledRejection',error=>{
 const trace=String(error?.stack||'');
 if(error?.isBoom===true&&error?.data===400&&error?.message==='bad-request'&&
    trace.includes('@whiskeysockets/baileys/lib/Socket/messages-recv.js')&&
    trace.includes('sendRetryRequest')&&trace.includes('sendPeerDataOperationMessage')&&trace.includes('assertSessions')){
  if(Date.now()-lastRetryWarning>60000){console.warn('WhatsApp internal message retry rejected (400); connection retained');lastRetryWarning=Date.now();}
  return;
 }
 throw error;
});
let qr=null, status='disabled', sock, retry, starting=false, storage=null;
const messages=new Map();
const MAX=3000;
const historyChats=new Set();
stats.historyRequests=0;stats.historyFailures=0;
let nextRequest=0;
function requestEarlier(active,list){
 for(const m of list){
  const jid=m.key?.remoteJid,ts=Number(m.messageTimestamp);
  if(!jid||!/@(s\.whatsapp\.net|lid|g\.us)$/.test(jid)||!ts||!messages.has(jid+':'+m.key.id)||historyChats.has(jid)||historyChats.size>=10)continue;
  historyChats.add(jid);
  const key={remoteJid:jid,id:m.key.id,fromMe:!!m.key.fromMe};
  const when=Math.max(Date.now()+3000,nextRequest);nextRequest=when+15000;
  setTimeout(async()=>{
   if(active!==sock||status!=='connected'){historyChats.delete(jid);return}
   stats.historyRequests++;
   try{await active.fetchMessageHistory(50,key,ts*1000)}catch{stats.historyFailures++}
  },when-Date.now()).unref();
 }
}
function authorized(req,res,next){
  const value=req.get('authorization')||'';
  const a=Buffer.from(value),b=Buffer.from('Bearer '+secret),c=Buffer.from('Basic '+Buffer.from('owner:'+secret).toString('base64'));
  if(enabled&&((a.length===b.length&&timingSafeEqual(a,b))||(a.length===c.length&&timingSafeEqual(a,c))))return next();
  res.set('WWW-Authenticate','Basic realm="Private WhatsApp"');
  return res.status(401).json({error:'Unauthorized'});
}
function save(m){
  const jid=m.key?.remoteJid,id=m.key?.id;
  if(!jid||!id||jid==='status@broadcast')return;
  if(m.message?.ephemeralMessage||m.message?.messageContextInfo?.expiration||m.message?.viewOnceMessage||m.message?.viewOnceMessageV2||m.message?.viewOnceMessageV2Extension)return;
  const body=normalizeMessageContent(m.message);
  const content=body?.conversation||body?.extendedTextMessage?.text||body?.imageMessage?.caption||body?.videoMessage?.caption||body?.documentMessage?.caption;
  if(typeof content!=='string'||body?.extendedTextMessage?.contextInfo?.expiration)return;
  messages.set(jid+':'+id,{chat:jid,name:String(m.pushName||'').slice(0,120),text:content.slice(0,4000),timestamp:Number(m.messageTimestamp||messages.get(jid+':'+id)?.timestamp||Math.floor(Date.now()/1000)),fromMe:!!m.key.fromMe});
  return trimCache();
}
function trimCache(){
  while(messages.size>MAX)messages.delete(messages.keys().next().value);
  return true;
}
let received=0,accepted=0,missingBody=0;
function capture(list){
  for(const m of list){
    received++;
    if(!m?.message){missingBody++;continue}
    try{if(save(m))accepted++}catch{stats.parseErrors++}
  }
  console.log('WA capture counts',received,accepted,missingBody);
  while(messages.size>MAX)messages.delete(messages.keys().next().value);
}
let conflicts=0,stopping=false,refreshState=true;
process.once('SIGTERM',()=>{
 stopping=true;clearTimeout(retry);
 try{sock?.end(new Error('Instance retiring'))}catch{}
 setTimeout(()=>process.exit(0),1500);
});
async function connect(){
 if(!enabled||starting||stopping)return;
 starting=true;
 try{
  if(refreshState||!storage){
   const previous=storage;
   storage=await openStorage();refreshState=false;
   if(previous)previous.close().catch(()=>{});
  }
  const {state,saveCreds}=storage;
  status='connecting';
  const {version}=await fetchLatestBaileysVersion();
  console.log('WhatsApp protocol version:',version.join('.'));
  sock=makeWASocket({version,auth:state,logger,printQRInTerminal:false,syncFullHistory:false,markOnlineOnConnect:false,browser:Browsers.macOS('Desktop'),connectTimeoutMs:60000});
  const active=sock;
  active.ws.on('CB:message',node=>{if(active===sock){stats.frames++;if(node.attrs?.offline)stats.offline++}});
  stats.pendingDone=false;
  active.ev.on('connection.update',u=>{if(active===sock&&u.receivedPendingNotifications)stats.pendingDone=true});
  active.ev.on('messaging-history.set',()=>{stats.historyBatches++});
  sock.ev.on('creds.update',()=>{if(active!==sock||stopping)return;saveCreds().catch(()=>{status='storage-error';qr=null; active.end(new Error('Credential persistence failed'));})});
  sock.ev.on('messages.upsert',({messages:list,type})=>{capture(list);if(type==='notify')requestEarlier(active,list)});
  sock.ev.on('messaging-history.set',({messages:list=[]})=>{capture(list.slice().sort((a,b)=>Number(a.messageTimestamp)-Number(b.messageTimestamp)).slice(-MAX))});
  sock.ev.on('messages.update',updates=>capture(updates.filter(x=>x.update?.message).map(x=>({...x.update,key:x.key}))));
  sock.ev.on('connection.update',u=>{
   if(active!==sock||stopping)return;
   if(u.qr){qr=u.qr;status='pairing';console.log('Pairing QR available')}
   if(u.connection==='open'){
    // Some sessions never receive the offline completion marker.
    setTimeout(()=>{
     if(active===sock&&status==='connected'&&!stats.pendingDone&&active.ev.isBuffering()){
      try{active.ev.flush();stats.flushes++}catch{stats.errors++}
     }
    },35000).unref();
    qr=null;status='connected';console.log('WhatsApp connected')}
   if(u.connection==='close'){qr=null;status='disconnected';const code=u.lastDisconnect?.error?.output?.statusCode;console.log('WhatsApp disconnect code:',Number.isInteger(code)?code:'unknown');status='disconnected'+(Number.isInteger(code)?' ('+code+')':'');clearTimeout(retry);sock=null;
    if(code===440){
     // A competing instance already owns this session. Let the rollout drain.
     conflicts++;refreshState=true;
     if(conflicts<=2)retry=setTimeout(connect,120000*conflicts+Math.floor(Math.random()*30000));
    }else if(code!==DisconnectReason.loggedOut)retry=setTimeout(connect,15000);}
  });
 }catch(e){status='error';console.error('WhatsApp startup failed:', /^[A-Z0-9_]{1,40}$/.test(e?.code||'')?e.code:'connection-init-error');clearTimeout(retry);retry=setTimeout(connect,30000)}finally{starting=false}
}
app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/',authorized,async(req,res)=>{
 res.type('html').send('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="12"><title>WhatsApp privado</title><h1>WhatsApp MCP</h1><p>Estado: '+status+'</p>'+(qr?'<img alt="QR" src="'+await QRCode.toDataURL(qr)+'"><p>WhatsApp → Dispositivos vinculados → Vincular dispositivo.</p>':'')+'<p>Los mensajes recientes se mantienen en memoria; la sesión se guarda cifrada en PostgreSQL.</p>');
});
app.post('/mcp',(req,res,next)=>{
 if(!req.get('authorization'))return next();
 return mcpAuth(req,res,()=>{res.locals.granted=true;next()});
},async(req,res)=>{
 const server=new Server({name:'private-whatsapp',version:'0.1.1'},{capabilities:{tools:{}}});
 const securitySchemes=[{type:'oauth2',scopes:['whatsapp.read']}];
 const policy={securitySchemes,_meta:{securitySchemes},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:false}};
 server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[
  {...policy,name:'status',description:'Check WhatsApp connection and cached message count',inputSchema:{type:'object',properties:{},additionalProperties:false}},
  {...policy,name:'search_messages',description:'Read recent WhatsApp messages. Omit query for latest messages.',inputSchema:{type:'object',properties:{query:{type:'string',maxLength:200},limit:{type:'integer',minimum:1,maximum:30,default:10}},additionalProperties:false}}
 ]}));
 server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  if(res.locals.granted!==true){
   return {isError:true,content:[{type:'text',text:'Conecta WhatsApp para autorizar la lectura.'}],_meta:{'mcp/www_authenticate':['Bearer resource_metadata="https://rchiup-whatsapp-mcp.onrender.com/.well-known/oauth-protected-resource/mcp", scope="whatsapp.read", error="invalid_token", error_description="Sign in to read WhatsApp"']}};
  }
  const result=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
  if(params.name==='status')return result({status,count:messages.size,received,accepted,missingBody,...stats,buffering:sock?.ev.isBuffering?.(),persistent:!!storage});
  if(params.name!=='search_messages')throw new Error('Unknown tool');
  const parsed=z.object({query:z.string().max(200).default(''),limit:z.number().int().min(1).max(30).default(10)}).strict().safeParse(params.arguments??{});
  if(!parsed.success)return {isError:true,content:[{type:'text',text:'Invalid search parameters'}]};
  const {query,limit}=parsed.data;
  return result([...messages.values()].filter(m=>(m.text+' '+m.name+' '+m.chat).toLowerCase().includes(query.toLowerCase())).sort((a,b)=>b.timestamp-a.timestamp).slice(0,limit));
 });
 const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined});
 res.on('close',()=>{transport.close().catch(()=>{});server.close().catch(()=>{})});
 try{await server.connect(transport);await transport.handleRequest(req,res,req.body)}catch{if(!res.headersSent)res.status(500).json({error:'MCP error'})}
});
app.get('/mcp',mcpAuth,(req,res)=>res.status(405).end());
app.delete('/mcp',mcpAuth,(req,res)=>res.status(405).end());
app.listen(Number(process.env.PORT||8787),'0.0.0.0',()=>{console.log('MCP listening'); if(enabled){openStorage().then(v=>{storage=v; status='storage-ready'; console.log('Encrypted storage probe passed'); if(process.env.ENABLE_PAIRING==='true'){status='waiting-for-handoff';retry=setTimeout(connect,45000);}}).catch(e=>{status='storage-error'; console.error('Encrypted storage probe failed:', /^[A-Z0-9_]{1,40}$/.test(e?.code||'') ? e.code : 'storage-init-error');});}});

