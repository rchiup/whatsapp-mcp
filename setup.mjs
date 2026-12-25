// Creates .env for one customer. Uses only Node built-ins, so it runs before npm install.
import {randomBytes} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';

export const validDomain=d=>/^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(d);
export function buildEnv({domain,phoneNumberId='',accessToken='',appSecret='',anthropicKey=''}){
 if(!validDomain(domain))throw Error('Dominio inválido: escribe algo como agente.minegocio.cl');
 for(const v of [phoneNumberId,accessToken,appSecret,anthropicKey])if(!/^[\w.|~+/=-]*$/.test(v))throw Error('Un valor contiene caracteres no permitidos. Cópialo sin espacios ni comillas.');
 const secret=(n,e)=>randomBytes(n).toString(e);
 const dbPassword=secret(24,'hex');
 return {
  DOMAIN:domain,PUBLIC_ORIGIN:'https://'+domain,
  OWNER_PASSWORD:secret(32,'base64url'),STORAGE_KEY:secret(32,'base64'),
  POSTGRES_PASSWORD:dbPassword,DATABASE_URL:'postgres://agente:'+dbPassword+'@db:5432/agente',
  BUSINESS_MODE:'true',BUSINESS_REPLY_MODE:'draft',WHATSAPP_CHANNEL:'cloud',
  WA_PHONE_NUMBER_ID:phoneNumberId,WA_ACCESS_TOKEN:accessToken,WA_APP_SECRET:appSecret,WA_VERIFY_TOKEN:secret(24,'hex'),
  ANTHROPIC_API_KEY:anthropicKey,AGENT_MODEL:'claude-opus-5-6',NOTIFY_WEBHOOK_URL:'',RETENTION_DAYS:'',ENABLE_PAIRING:'false',PORT:'8787'
 };
}
async function main(){
 const rl=createInterface({input:process.stdin,output:process.stdout});
 const lines=rl[Symbol.asyncIterator]();
 const ask=async q=>{process.stdout.write(q+': ');return ((await lines.next()).value??'').trim()};
 console.log('Configuración de un cliente nuevo. Los datos de WhatsApp están en developers.facebook.com, en tu app.\n');
 let domain;
 do{domain=(await ask('Dominio del servicio (ej: agente.minegocio.cl)')).toLowerCase();if(!domain)throw Error('El dominio es obligatorio')}while(!validDomain(domain)&&(console.log('Ese dominio no es válido.'),true));
 const phoneNumberId=await ask('Identificador del número de teléfono (WA_PHONE_NUMBER_ID)');
 const accessToken=await ask('Token permanente de acceso (WA_ACCESS_TOKEN)');
 const appSecret=await ask('Clave secreta de la app (WA_APP_SECRET)');
 const anthropicKey=await ask('Clave de API de Anthropic (ANTHROPIC_API_KEY)');
 rl.close();
 const env=buildEnv({domain,phoneNumberId,accessToken,appSecret,anthropicKey});
 // flag wx: never overwrite, because losing STORAGE_KEY makes the stored data unreadable.
 try{await writeFile('.env',Object.entries(env).map(([k,v])=>k+'='+v).join('\n')+'\n',{flag:'wx',mode:0o600})}
 catch(e){if(e.code==='EEXIST')throw Error('Ya existe un archivo .env. No se modificó: contiene la clave que descifra los datos.');throw e}
 console.log(`
Listo. Se creó .env. Guarda una copia en tu gestor de contraseñas.

Panel del dueño:  https://${domain}/panel
Usuario:          owner
Contraseña:       ${env.OWNER_PASSWORD}

Webhook para Meta: https://${domain}/webhooks/whatsapp
Token de verificación: ${env.WA_VERIFY_TOKEN}

Siguiente paso: docker compose up -d --build`);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().then(()=>process.exit(0),e=>{console.error('\n'+e.message);process.exit(1)});
