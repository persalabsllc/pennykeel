import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {createGatewayDatabase} from '../hosting/d1-client.mjs';
import gateway from '../hosting/d1-gateway/worker.mjs';
import {api} from '../src/api.mjs';

function setup(t) {
  const local = openDatabase(':memory:');
  t.after(()=>local.close());
  const secret = randomBytes(32).toString('hex');
  const config = {PENNYKEEL_GATEWAY_URL:'https://database.example/query',
    PENNYKEEL_GATEWAY_KEY:secret, PENNYKEEL_GATEWAY_SERVICE_TOKEN:'test-service-only'};
  const wire = async (url, options) => {
    const req = new Request(url,options);
    assert.equal(req.redirect,'error');
    assert.equal(req.headers.get('OAI-Sites-Authorization'),'Bearer test-service-only');
    return gateway.fetch(req, {DB:local, PENNYKEEL_GATEWAY_KEY:secret});
  };
  return {local, secret, db:createGatewayDatabase(config,wire), config, newClient:()=>createGatewayDatabase(config,wire)};
}

test('gateway transports parameterized results and rolls an unsuccessful batch back',async t=>{
  const {db,local} = setup(t);
  const key = 'scope with a quote\' and semicolon;';
  const insert = db.prepare('INSERT INTO request_windows(scope,window_start,hits) VALUES(?,0,?)');
  const rows = await db.batch([
    insert.bind(key,4), db.prepare('SELECT hits FROM request_windows WHERE scope=?').bind(key)
  ]);
  assert.equal(rows[0].meta.changes,1);
  assert.deepEqual(rows[1].results,[{hits:4}]);
  assert.equal(await db.prepare('SELECT hits FROM request_windows WHERE scope=?').bind(key).first('hits'),4);
  await assert.rejects(db.batch([insert.bind('before-failure',1), insert.bind(key,5)]),/Unique constraint/);
  assert.equal(await local.prepare('SELECT hits FROM request_windows WHERE scope=?').bind('before-failure').first(),null);
  assert.equal((await db.prepare('SELECT scope FROM request_windows').all()).results.length,1);
});

test('gateway requires server authorization and accepts only bounded application SQL',async t=>{
  const {secret,config,local} = setup(t);
  const env={DB:local,PENNYKEEL_GATEWAY_KEY:secret};
  const call=(sql,key,extra={})=>gateway.fetch(new Request(config.PENNYKEEL_GATEWAY_URL,{method:'POST',
    headers:{'Content-Type':'application/json','X-PennyKeel-Gateway-Key':key},
    body:JSON.stringify({method:'all',statements:[{sql,params:[]}],...extra})}),env);
  assert.equal((await gateway.fetch(new Request(config.PENNYKEEL_GATEWAY_URL),env)).status,404);
  assert.equal((await call('SELECT 1','wrong')).status,401);
  assert.equal((await call('DROP TABLE members',secret)).status,400);
  assert.equal((await call('SELECT 1; SELECT 2',secret)).status,400);
  assert.equal((await call('SELECT ?',secret,{statements:[{sql:'SELECT ?',params:[{}]}]})).status,400);
  assert.equal((await call('SELECT 1',secret,{method:'batch',statements:Array(1001).fill({sql:'SELECT 1',params:[]})})).status,400);
  assert.equal((await call('SELECT 1',secret,{padding:'x'.repeat(2*1024*1024)})).status,400);
  const invalid=await call('SELECT non_existent_sensitive_column FROM members',secret);
  assert.equal(invalid.status,503);
  assert.doesNotMatch(await invalid.text(),/members|sensitive/);
  assert.throws(()=>createGatewayDatabase({...config,PENNYKEEL_GATEWAY_URL:'http://database.example/query'}),/configured/);
});

test('signup, demo planning, and sign-in survive independent Vercel request clients',async t=>{
  const {newClient} = setup(t);
  const origin='https://planner.example';
  const req=async(path,body,cookie)=>{
    const headers={origin,'content-type':'application/json'};
    if(cookie)headers.cookie=cookie;
    return api(new Request(origin+'/api/'+path,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined}),{DB:newClient()});
  };
  const credentials={email:'test@example.invalid',password:'A synthetic planner passphrase'};
  const signup=await req('auth/signup',credentials);
  assert.equal(signup.status,200);
  const cookie=signup.headers.get('set-cookie').split(';')[0];
  assert.equal((await req('connect',{scenario:'steady',consent:true},cookie)).status,200);
  const plan=await req('plan',null,cookie);
  assert.equal(plan.status,200);
  assert.equal((await plan.json()).source,'sample');
  assert.equal((await req('auth/signup',credentials)).status,409);
  assert.equal((await req('auth/signin',credentials)).status,200);
});

test('D1 trigger side effects count as a successful household update, while a stale revision still fails', async () => {
  const {saveSnapshot} = await import('../src/store.mjs');
  function database(changes) {
    return {prepare() { return {bind() { return {async run() { return {meta:{changes}}; }}; }}; }};
  }
  await saveSnapshot(database(2), 'member', 1, {});
  await assert.rejects(() => saveSnapshot(database(0), 'member', 1, {}), {code:409});
});
