import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes, createHmac} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';
import {getSnapshot} from '../src/store.mjs';

const site='https://planner.example', password='A synthetic passphrase 123';
const demoEmail=()=>'sample-'+crypto.randomUUID()+'@example.invalid';
const closing='account/close';
function otp(secret) {
  const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(n=>parseInt(n,2)));
  const step=Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const mac=createHmac('sha1',key).update(step).digest();
  return String((mac.readUInt32BE(mac[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
}
function setup(t) {
  const DB=openDatabase(':memory:');
  const env={DB,PENNYKEEL_IDENTITY_KEY:randomBytes(32).toString('base64url')};
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-06-01T10:00:00Z')});
  const net=t.mock.method(globalThis,'fetch',async()=>{throw Error('Network disabled');});
  t.after(()=>{DB.close();assert.equal(net.mock.callCount(),0);});
  async function login(email='ordinary@example.test',signin=false) {
    let cookie='',id='';
    async function request(path,body,member=id,origin=site) {
      const headers={cookie,origin,'content-type':'application/json'};
      if(member)headers['x-pennykeel-member']=member;
      const response=await api(new Request(site+'/api/'+path,{
        method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined}),env);
      cookie=response.headers.get('set-cookie')?.split(';')[0]??cookie;
      assert.match(response.headers.get('cache-control'),/no-store/);
      const data=await response.json();
      if(path===closing)assert.doesNotMatch(JSON.stringify(data),/password_hash|password_salt|secret|factor_id|privateBank|snapshot|accessToken/);
      return {status:response.status,data,session:response.headers.get('set-cookie')};
    }
    async function ok(...args) {
      const {status,data}=await request(...args);assert.equal(status,200,JSON.stringify(data));return data;
    }
    id=(await ok(signin?'auth/signin':'auth/signup',{email,password})).user.id;
    async function confirm() {
      const {proof,expiresAt,demo}=await ok(closing);
      return {proof,expiresAt,confirm:true,...(demo?{}:{password,phrase:'DELETE'})};
    }
    const sample=()=>ok('connect',{scenario:'steady',consent:true});
    const exists=async()=>!!await DB.prepare('SELECT id FROM members WHERE id=?').bind(id).first();
    return {id,ok,request,confirm,sample,exists};
  }
  return {DB,env,login};
}

test('sample-only personal deletion needs current password, explicit confirmation and same session, cascades only for the owner',async t=>{
  const {login,DB,env}=setup(t), a=await login(), second=await login(undefined,true), b=await login('other@example.test');
  await a.sample(); await b.sample();
  await a.ok('account/profile',{revision:0,fullName:'Test',phone:'',address:{line1:'',line2:'',state:'',city:'',zip:''}});
  env.REQUIRE_TEST_SUBSCRIPTION='1';
  const f=await a.confirm();
  assert.equal((await a.request(closing,f,'')).status,401);
  assert.equal((await a.request(closing,f,b.id)).status,401);
  assert.equal((await a.request(closing,f,a.id,'https://other.example')).status,403);
  assert.equal((await a.request(closing,{...f,memberId:b.id})).status,400);
  assert.equal((await a.request(closing,{...f,phrase:'delete'})).status,400);
  assert.equal((await a.request(closing,{...f,confirm:false})).status,400);
  assert.equal((await a.request(closing,{...f,password:'wrong'})).status,401);
  assert.equal((await second.request(closing,f)).status,409);
  assert.equal(await a.exists(),true);
  const closed=await a.request(closing,f);
  assert.equal(closed.status,200);
  assert.match(closed.session,/Max-Age=0/);
  assert.equal(await a.exists(),false);
  for(const name of ['sessions','households','agent_schedule','contact_profiles'])
    assert.equal(await DB.prepare('SELECT member_id FROM '+name+' WHERE member_id=?').bind(a.id).first(),null);
  assert.equal(await DB.prepare('SELECT owner_id FROM bank_transactions WHERE owner_id=?').bind(a.id).first(),null);
  assert.equal((await second.ok('session')).user,null);
  assert.equal((await b.ok('session')).user.id,b.id);
  assert.equal((await getSnapshot(DB,b.id)).state.planning.source,'sample');
});

test('a disposable demo is erased with one confirmation, no password, and a fresh snapshot',async t=>{
  const {login}=setup(t), a=await login(demoEmail());
  const old=await a.confirm();
  await a.sample();
  assert.equal((await a.request(closing,old)).status,409);
  const prior=await a.confirm();
  t.mock.timers.tick(300001);
  assert.equal((await a.request(closing,prior)).status,409);
  const f=await a.confirm();
  assert.equal((await a.request(closing,{...f,confirm:false})).status,400);
  assert.deepEqual(await a.ok(closing,f),{closed:true});
  assert.equal(await a.exists(),false);
});

test('active MFA requires a fresh authenticator or unused recovery code at deletion',async t=>{
  const {login,DB}=setup(t);
  for(const useRecovery of [true,false]) {
    const a=await login();
    const {secret}=await a.ok('security/mfa/start',{password});
    const code=otp(secret);
    const {recoveryCodes}=await a.ok('security/mfa/confirm',{code});
    const form=await a.confirm();
    assert.equal((await a.request(closing,form)).status,401);
    assert.equal((await a.request(closing,{...form,code})).status,401);
    assert.equal(await a.exists(),true);
    t.mock.timers.tick(30000);
    assert.deepEqual(await a.ok(closing,{...form,code:useRecovery?recoveryCodes[0]:otp(secret)}),{closed:true});
    assert.equal(await DB.prepare('SELECT factor_id FROM mfa_factors').first(),null);
    assert.equal(await DB.prepare('SELECT factor_id FROM mfa_recovery_codes').first(),null);
  }
});

test('refuse closure with an invitation, external record, active lease, unverified plan or unfinished practice',async t=>{
  const {DB,env,login}=setup(t),a=await login();
  await a.sample();
  const expectBlocked=async regex=>{
    const r=await a.request(closing);
    assert.equal(r.status,409,JSON.stringify(r.data));
    assert.match(r.data.error,regex);
    assert.equal(await a.exists(),true);
  };
  env.PENNYKEEL_LIVE_MEMBER_ID=a.id;
  await expectBlocked(/invitation/);
  delete env.PENNYKEEL_LIVE_MEMBER_ID;
  await a.ok('credit/enroll',{mode:'demo',alertsEnabled:false,consent:true});
  await expectBlocked(/credit/);
  await a.ok('credit/disconnect',{});
  const {state}=await getSnapshot(DB,a.id);
  for(const [extra,regex] of [
    [{privateBank:{phase:'revoking'}},/bank/],[{reviewTrial:'sealed'},/practice review/],
    [{paymentPractice:{runOn:'2027-07-01',schedules:[{}]}},/Payment practice/],
    [{mandate:{enabled:true}},/authorizations/],[{receipts:undefined},/authorizations/],
    [{planning:{source:'live',confirmed:true}},/independent/],[{connection:null},/independent/]
  ]) {
    await DB.prepare('UPDATE households SET snapshot=? WHERE member_id=?').bind(JSON.stringify({...state,...extra}),a.id).run();
    await expectBlocked(regex);
  }
  await DB.prepare('UPDATE households SET snapshot=? WHERE member_id=?').bind(JSON.stringify(state),a.id).run();
  await DB.prepare("UPDATE agent_schedule SET lease_id='in_progress' WHERE member_id=?").bind(a.id).run();
  await expectBlocked(/running/);
  await DB.prepare('UPDATE agent_schedule SET lease_id=NULL WHERE member_id=?').bind(a.id).run();
  await DB.prepare('INSERT INTO plaid_sandbox_connections(owner_id,revoking) VALUES(?,1)').bind(a.id).run();
  await expectBlocked(/bank/);
  await DB.prepare('DELETE FROM plaid_sandbox_connections WHERE owner_id=?').bind(a.id).run();
  await DB.prepare('INSERT INTO billing_members(member_id) VALUES(?)').bind(a.id).run();
  await expectBlocked(/billing/);
});

test('a racing billing, bank, session, credential or ledger change defeats the atomic closure guard',async t=>{
  const {DB,login}=setup(t);
  let i=0;
  for(const sql of [
    'INSERT INTO billing_members(member_id) VALUES(?)',
    "INSERT INTO plaid_sandbox_connections(owner_id,lock_id) VALUES(?,'connecting')",
    'DELETE FROM sessions WHERE member_id=?',
    "UPDATE members SET password_salt='new-salt' WHERE id=?",
    "UPDATE households SET snapshot=json_set(snapshot,'$.paymentPractice.runOn','2027-07-01') WHERE member_id=?"
  ]) {
    const a=await login('race'+(++i)+'@example.test'), form=await a.confirm();
    const batch=DB.batch;
    DB.batch=async statements=>{
      DB.batch=batch;
      await DB.prepare(sql).bind(a.id).run();
      return batch(statements);
    };
    assert.equal((await a.request(closing,form)).status,409,sql);
    assert.equal(await a.exists(),true);
  }
});

test('a provider record arriving during MFA confirmation blocks deletion without spending the recovery code',async t=>{
  const {DB,login}=setup(t),a=await login();
  const {secret}=await a.ok('security/mfa/start',{password});
  const {recoveryCodes}=await a.ok('security/mfa/confirm',{code:otp(secret)});
  const form={...await a.confirm(),code:recoveryCodes[0]};
  const batch=DB.batch;
  DB.batch=async statements=>{
    DB.batch=batch;
    await DB.prepare("INSERT INTO billing_members(member_id,status) VALUES(?,'active')").bind(a.id).run();
    return batch(statements);
  };
  assert.notEqual((await a.request(closing,form)).status,200);
  assert.equal(await a.exists(),true);
  assert.equal(await DB.prepare('SELECT COUNT(*) AS used FROM mfa_recovery_codes WHERE used_nonce IS NOT NULL').first('used'),0);
});

test('the local gateway can close an independent demo, while unavailable deletion evidence blocks it',async t=>{
  const {DB,env,login}=setup(t);
  const {createGatewayDatabase}=await import('../hosting/d1-client.mjs');
  const {default:gateway}=await import('../hosting/d1-gateway/worker.mjs');
  const config={PENNYKEEL_GATEWAY_URL:'https://storage.example/query',PENNYKEEL_GATEWAY_KEY:randomBytes(32).toString('hex')};
  const a=await login(demoEmail());
  env.DB=createGatewayDatabase(config,async (url,options)=>gateway.fetch(new Request(url,options),{DB,...config}));
  const f=await a.confirm();
  const prepare=DB.prepare;
  DB.prepare=sql=>sql.includes('pragma_foreign_keys')?{bind:()=>({first:async()=>{throw Error('Storage cannot verify cascades');}})}:prepare(sql);
  assert.equal((await a.request(closing,f)).status,409);
  DB.prepare=prepare;
  assert.equal(await a.exists(),true);
  assert.deepEqual(await a.ok(closing,f),{closed:true});
});
