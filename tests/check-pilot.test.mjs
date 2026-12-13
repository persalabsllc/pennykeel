import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {checkSetup} from '../hosting/check-pilot.mjs';
import {openDatabase} from '../local/database.mjs';

const key=()=>randomBytes(32).toString('base64url');
const setup=()=>({VERCEL_ENV:'production',VERCEL_GIT_COMMIT_MESSAGE:'Private enrollment [check-pilot]',
  PENNYKEEL_LIVE_ORIGIN:'https://pennykeel.vercel.app',PENNYKEEL_LIVE_MEMBER_ID:'test-member',
  PENNYKEEL_LIVE_KEY:key(),PENNYKEEL_IDENTITY_KEY:key(),PLAID_PRODUCTION_CLIENT_ID:'test-client',PLAID_PRODUCTION_SECRET:'test-secret'});

test('unmarked releases, previews and misconfigured keys never contact the provider or database',async()=>{
  let calls=0;
  const call=()=>{calls++;};
  const env={...setup(),PLAID_PRODUCTION_FETCH:call};
  assert.equal(await checkSetup({...env,VERCEL_ENV:'preview'},call),null);
  assert.equal(await checkSetup({...env,VERCEL_GIT_COMMIT_MESSAGE:'Routine deployment'},call),null);
  assert.equal((await checkSetup({...env,PENNYKEEL_LIVE_KEY:env.PENNYKEEL_IDENTITY_KEY},call)).encryption,false);
  assert.equal(calls,0);
});

test('readiness tests a single member and the institution directory, with no identifying output',async t=>{
  const db=openDatabase(':memory:'); t.after(()=>db.close());
  const env=setup(), calls=[];
  env.PLAID_PRODUCTION_FETCH=async (url,opts)=>{
    calls.push([url,JSON.parse(opts.body)]);
    return Response.json({institutions:[{name:'Fixture bank'}]});
  };
  const check=await checkSetup(env,()=>db);
  assert.deepEqual(check,{origin:true,encryption:true,enrollment:'check-member-or-mfa',plaid:'accepted'});
  assert.deepEqual(calls,[['https://production.plaid.com/institutions/get',{count:1,offset:0,country_codes:['US']}]]);
  const dbStub=()=>({prepare:sql=>({bind:id=>({first:async()=>sql.startsWith('SELECT 1 AS ready')&&id==='test-member'?{ready:1}:null})})});
  env.PLAID_PRODUCTION_FETCH=async()=>{throw Error('private-error');};
  assert.deepEqual(await checkSetup(env,dbStub),{origin:true,encryption:true,enrollment:'ready',plaid:'connection-error'});
});

test('the check reports safe actionable results and never prints arbitrary provider fields',async()=>{
  const env=setup();
  env.PLAID_PRODUCTION_CLIENT_ID='a'.repeat(24);
  const stub=()=>({prepare:()=>({bind:()=>({first:async()=>({ready:1})})})});
  const reason=async(settings)=>(await checkSetup(settings,stub)).plaid;
  assert.equal(await reason({...env,PLAID_PRODUCTION_SECRET:env.PLAID_PRODUCTION_CLIENT_ID}),'duplicate-review-secret');
  assert.equal(await reason({...env,PLAID_PRODUCTION_CLIENT_ID:env.PLAID_PRODUCTION_SECRET}),'duplicate-review-client-id');
  assert.equal(await reason({...env,PLAID_PRODUCTION_SECRET:'fake secret with blanks'}),'secret-format');
  env.PLAID_PRODUCTION_FETCH=async()=>Response.json({error_code:'INVALID_API_KEYS',error_message:'private'},{status:400});
  assert.equal(await reason(env),'INVALID_API_KEYS');
  assert.equal(await reason({...env,PLAID_PRODUCTION_CLIENT_ID:'wrong-field'}),'rejected-check-client-id');
  env.PLAID_PRODUCTION_FETCH=async()=>Response.json({error_code:'private',error_message:'private'},{status:403});
  assert.equal(await reason(env),'http-access-denied');
  env.PLAID_PRODUCTION_FETCH=async()=>new Response('private',{status:503});
  assert.equal(await reason(env),'non-json-response');
  env.PLAID_PRODUCTION_FETCH=async(url,{headers})=>Response.json(headers['PLAID-SECRET']==='test-secret'?{institutions:[]}:{});
  assert.equal(await reason({...env,PLAID_PRODUCTION_SECRET:' test-secret\n'}),'accepted');
});
