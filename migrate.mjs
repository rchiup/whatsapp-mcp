// Creates the tables of a new business instance. Safe to run again.
import pg from 'pg';
import {readFile} from 'node:fs/promises';
if(!process.env.DATABASE_URL)throw Error('DATABASE_URL is required');
const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:10000});
await client.connect();
try{await client.query(await readFile(new URL('./business-pilot/schema.sql',import.meta.url),'utf8'));console.log('Database schema ready')}
finally{await client.end()}
