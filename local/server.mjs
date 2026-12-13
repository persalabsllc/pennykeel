import {createServer} from 'node:http';
import {existsSync,mkdirSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {openDatabase} from './database.mjs';
import {api} from '../src/api.mjs';
import {runScheduled} from '../src/schedule.mjs';
import {pages, protect, serverFailure} from '../src/http.mjs';

process.umask(0o077);
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
const legacyDatabase = fileURLToPath(new URL('../data/daybook.sqlite',import.meta.url));
const defaultDatabase = fileURLToPath(new URL('../data/pennykeel.sqlite',import.meta.url));
const dbPath = process.env.PENNYKEEL_DB || process.env.DAYBOOK_DB ||
  (existsSync(defaultDatabase) || !existsSync(legacyDatabase) ? defaultDatabase : legacyDatabase);
if (dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)),{recursive:true});
const DB = openDatabase(dbPath);
const env = {DB};
for (const name of ['PENNYKEEL_IDENTITY_KEY','OPENAI_API_KEY','OPENAI_MODEL','PENNYKEEL_LIVE_MEMBER_ID','PLAID_CLIENT_ID','PLAID_SANDBOX_SECRET','PLAID_TOKEN_KEY','STRIPE_TEST_SECRET_KEY','STRIPE_TEST_PRICE_ID','STRIPE_TEST_WEBHOOK_SECRET','REQUIRE_TEST_SUBSCRIPTION','BILLING_APP_ORIGIN']) {
  if (process.env[name]) env[name] = process.env[name];
}
const assets = Object.fromEntries(Object.values(pages).map(p=>[p.file,readFileSync(new URL('../public/'+p.file,import.meta.url))]));
const maxBodyBytes = 96 * 1024;
const server = createServer(async (req,res)=>{
  let result;
  try {
    const base = process.env.PENNYKEEL_ORIGIN || process.env.DAYBOOK_ORIGIN || 'http://' + req.headers.host;
    const url = new URL(req.url,base);
    if (url.origin!==new URL(base).origin) throw Error('Unexpected origin');
    if (url.pathname.startsWith('/api/')) {
      const chunks = [];
      let size=0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size>maxBodyBytes) break;
        chunks.push(chunk);
      }
      if (size>maxBodyBytes) result=Response.json({error:'Request too large.'},{status:413});
      else {
        const headers = new Headers();
        for (const [key,value] of Object.entries(req.headers)) if (value!==undefined) headers.set(key,Array.isArray(value)?value.join(', '):value);
        headers.set('cf-connecting-ip',req.socket.remoteAddress || 'local');
        const request = new Request(url,{method:req.method,headers,body:chunks.length ? Buffer.concat(chunks) : undefined});
        result=await api(request,env);
      }
    } else if (Object.hasOwn(pages,url.pathname) && ['GET','HEAD'].includes(req.method)) {
      const page=pages[url.pathname];
      result=new Response(req.method==='HEAD'?null:assets[page.file],{headers:{'Content-Type':page.type}});
    } else result=new Response('Page not found.',{status:404});
  } catch { result=serverFailure(); }
  const secured=protect(result);
  res.statusCode=secured.status;
  for(const [key,value] of secured.headers) if(key!=='set-cookie') res.setHeader(key,value);
  const cookies=secured.headers.getSetCookie();
  if(cookies.length) res.setHeader('set-cookie',cookies);
  res.end(Buffer.from(await secured.arrayBuffer()));
});
server.headersTimeout=30000;
server.requestTimeout=30000;
server.listen(port,host,()=>console.log('PennyKeel is listening on '+(process.env.PENNYKEEL_ORIGIN || process.env.DAYBOOK_ORIGIN || 'http://'+host+':'+server.address().port)));
let active=false;
const timer=setInterval(async ()=>{
  if(active)return;
  active=true;
  try {await runScheduled(env);}
  catch {console.error('Scheduled review could not complete. The next tick will retry.');}
  finally {active=false;}
},60000);
timer.unref();
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>{
  clearInterval(timer);
  server.close(()=>{DB.close();process.exit(0);});
});
