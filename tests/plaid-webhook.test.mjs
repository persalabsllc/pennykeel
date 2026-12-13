import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHook,verifiedHook} from '../src/plaid-webhook.mjs';
import {digest,RequestError} from '../src/store.mjs';

const origin='https://pilot.example';
const endpoint=origin+'/api/alerts/plaid';
const access={accessToken:'access-production-fixture',itemId:'synthetic-item',providerUser:'demo'};
const sync={item_id:access.itemId,environment:'production',webhook_type:'TRANSACTIONS',webhook_code:'SYNC_UPDATES_AVAILABLE'};
const data=JSON.stringify(sync,null,2);
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const rejected=code=>err=>err instanceof RequestError && err.code===code &&
  !/synthetic-item|fixture|private-test/.test(err.message);
const build=(body,token,more={})=>new Request(endpoint,{method:'POST',body,
  headers:{'Content-Type':'application/json','plaid-verification':token,...more}});

async function fixture(t) {
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('External network disabled');});
  t.after(()=>assert.equal(network.mock.callCount(),0));
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  const jwk=await crypto.subtle.exportKey('jwk',pair.publicKey);
  const calls=[];
  const api={key:{...jwk,kid:'fixture-key',use:'sig',alg:'ES256',expired_at:null},calls,fail:false};
  api.env={PENNYKEEL_LIVE_ORIGIN:origin,PLAID_PRODUCTION_CLIENT_ID:'fixture-client',PLAID_PRODUCTION_SECRET:'fixture-secret',
    PLAID_PRODUCTION_FETCH:async (url,options)=>{
      const body=JSON.parse(options.body);
      calls.push({url,options,body});
      if(api.fail) throw Error('private-test '+JSON.stringify(body));
      if(url==='https://production.plaid.com/webhook_verification_key/get') return Response.json({key:api.key});
      if(url==='https://production.plaid.com/item/webhook/update') return Response.json({
        item:{item_id:access.itemId,webhook:body.webhook||''}
      });
      throw Error('Unexpected API');
    }
  };
  api.sign=async(body=data,claims={},header={})=>{
    const h=encode({typ:'JWT',alg:'ES256',kid:api.key.kid,...header});
    const p=encode({iat:Math.floor(Date.now()/1000),request_body_sha256:await digest(body),...claims});
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(h+'.'+p));
    return h+'.'+p+'.'+Buffer.from(signature).toString('base64url');
  };
  return api;
}

test('signed production sync and item errors expose only a replay key, item and kind',async t=>{
  const f=await fixture(t), token=await f.sign();
  const event=await verifiedHook(f.env,build(data,token));
  assert.deepEqual(event,{id:await digest(token.slice(0,token.lastIndexOf('.'))),itemId:access.itemId,kind:'sync'});
  assert.deepEqual(await verifiedHook(f.env,build(data,token)),event);
  const otherTime=await f.sign(data,{iat:Math.floor(Date.now()/1000)-50});
  assert.notEqual((await verifiedHook(f.env,build(data,otherTime))).id,event.id);
  const error=JSON.stringify({...sync,webhook_type:'ITEM',webhook_code:'ERROR',error:{error_message:'private-test'}});
  const itemEvent=await verifiedHook(f.env,build(error,await f.sign(error)));
  assert.equal(itemEvent.kind,'error');
  assert.doesNotMatch(JSON.stringify(itemEvent),/private-test/);
  const ack=JSON.stringify({...sync,webhook_type:'ITEM',webhook_code:'WEBHOOK_UPDATE_ACKNOWLEDGED'});
  assert.equal(await verifiedHook(f.env,build(ack,await f.sign(ack))),null);
  assert.equal(f.calls.length,1);
  const {url,options,body}=f.calls[0];
  assert.equal(url,'https://production.plaid.com/webhook_verification_key/get');
  assert.equal(options.method,'POST');
  assert.equal(options.redirect,'error');
  assert.equal(options.headers['PLAID-SECRET'],f.env.PLAID_PRODUCTION_SECRET);
  assert.deepEqual(body,{key_id:f.key.kid});
  f.key.kid='next-key';
  await verifiedHook(f.env,build(data,await f.sign()));
  assert.equal(f.calls.length,2);
  delete f.env.PLAID_PRODUCTION_SECRET;
  await assert.rejects(verifiedHook(f.env,build(data,await f.sign())),rejected(503));
  assert.equal(f.calls.length,2);
});

test('rejects mismatched or unsigned raw body, wrong environment, unsupported algorithm and time drift',async t=>{
  const f=await fixture(t), token=await f.sign(), now=Math.floor(Date.now()/1000);
  const denied=async (body,proof)=>assert.rejects(verifiedHook(f.env,build(body,proof)),rejected(401));
  for(const invalid of ['', 'not.a.token',token+'.extra',await f.sign(data,{},{alg:'HS256'}),
    await f.sign(data,{},{kid:''}),await f.sign(data,{},{crit:['b64']})]) await denied(data,invalid);
  assert.equal(f.calls.length,0);
  await denied(data,token.slice(0,token.lastIndexOf('.')+1)+'A'.repeat(86));
  await denied(JSON.stringify(sync),token);
  for(const claims of [{iat:now-301},{iat:now+40},{iat:'invalid'},{exp:now-1},{nbf:now+20},{request_body_sha256:null}])
    await denied(data,await f.sign(data,claims));
  for(const edit of [{environment:'sandbox'},{environment:null},{item_id:null},{item_id:'  '}]) {
    const body=JSON.stringify({...sync,...edit});
    await denied(body,await f.sign(body));
  }
  const malformed='{"bad":';
  await denied(malformed,await f.sign(malformed));
});

test('limits streaming body before requesting keys and rejects expired, substituted and wrong-curve keys',async t=>{
  const f=await fixture(t), token=await f.sign();
  await assert.rejects(verifiedHook(f.env,build('a'.repeat(32769),token)),rejected(413));
  await assert.rejects(verifiedHook(f.env,build(data,token,{'Content-Length':'999999'})),rejected(413));
  assert.equal(f.calls.length,0);
  const initial=f.key;
  for(const edit of [{expired_at:123},{use:'enc'},{kid:'another'},{crv:'P-384'},{alg:'HS256'},{x:'invalid'}]) {
    f.key={...initial,...edit};
    await assert.rejects(verifiedHook(f.env,build(data,token)),rejected(401));
  }
  f.fail=true;
  await assert.rejects(verifiedHook(f.env,build(data,token)),rejected(503));
});

test('registration is origin-bound, validates the returned item, and clears the webhook with JSON null',async t=>{
  const f=await fixture(t);
  for(const bad of ['http://pilot.example/path',endpoint+'?q=1','https://other.example/path','https://secret@pilot.example/path'])
    await assert.rejects(registerHook(f.env,access,bad),rejected(400));
  await assert.rejects(registerHook(f.env,{...access,accessToken:'access-sandbox-fixture'},endpoint),rejected(409));
  assert.equal(f.calls.length,0);
  await registerHook(f.env,access,endpoint);
  await registerHook(f.env,access,'');
  assert.deepEqual(f.calls.map(c=>c.body),[endpoint,null].map(webhook=>({access_token:access.accessToken,webhook})));
  await assert.rejects(registerHook(f.env,{...access,itemId:'different'},endpoint),rejected(502));
  f.fail=true;
  await assert.rejects(registerHook(f.env,access,endpoint),rejected(503));
});
