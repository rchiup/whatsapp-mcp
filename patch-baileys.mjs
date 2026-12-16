// Baileys 6.7.21: a phone placeholder resend may reject with WhatsApp 400.
// Its internal retry task is not awaited, so that rejection otherwise kills Node.
import {readFileSync,writeFileSync} from 'node:fs';
const path='node_modules/@whiskeysockets/baileys/lib/Socket/messages-recv.js';
const source=readFileSync(path,'utf8');
const start=source.indexOf('const requestPlaceholderResend = async');
if(start<0)throw Error('Baileys version does not match expected source');
const needle='return sendPeerDataOperationMessage(pdoMessage);';
const pos=source.indexOf(needle,start);
if(pos<0)throw Error('Baileys placeholder resend target not found');
const replacement=`try { return await sendPeerDataOperationMessage(pdoMessage); }
        catch (err) { if (err?.isBoom && err?.data === 400) { logger.warn('WhatsApp placeholder resend rejected; continuing'); return; } throw err; }`;
writeFileSync(path,source.slice(0,pos)+replacement+source.slice(pos+needle.length));

// Keep one failed offline node from stalling the whole queue.
const patched=readFileSync(path,'utf8');
const task='await nodeProcessor(node);';
if(patched.split(task).length!==2)throw Error('Unexpected offline processor');
writeFileSync(path,patched.replace(task,`try { await nodeProcessor(node); }
 catch { logger.warn('offline node processing failed'); }`));
