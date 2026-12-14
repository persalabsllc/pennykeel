import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';
import {getSnapshot,saveSnapshot,expireAbandonedDemos,blankHousehold} from '../src/store.mjs';
import {runScheduled} from '../src/schedule.mjs';

const origin='https://house.example', day=86_400_000;
const demo=()=>'sample-'+crypto.randomUUID()+'@example.invalid';
const billing={REQUIRE_TEST_SUBSCRIPTION:'1',STRIPE_TEST_SECRET_KEY:'sk_test_mock',
  STRIPE_TEST_PRICE_ID:'price_example',STRIPE_TEST_WEBHOOK_SECRET:'whsec_example'};
function fixture(t,settings={}) {
  const DB=openDatabase(':memory:'), env={DB,PENNYKEEL_IDENTITY_KEY:randomBytes(32).toString('base64url'),...settings};
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-05-06T10:00:00Z')});
  const fetchMock=t.mock.method(globalThis,'fetch',async()=>{throw Error('Network disabled');});
  t.after(()=>{DB.close();assert.equal(fetchMock.mock.callCount(),0);});
  async function account(email) {
    let cookie='',id='';
    async function request(path,body,member=id) {
      const headers={cookie,origin,'Content-Type':'application/json'};
      if(member)headers['X-PennyKeel-Member']=member;
      const resp=await api(new Request(origin+'/api/'+path,{
        method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined}),env);
      cookie=resp.headers.get('set-cookie')?.split(';')[0]??cookie;
      assert.match(resp.headers.get('cache-control'),/no-store/);
      return {status:resp.status,data:await resp.json()};
    }
    async function ok(...args){
      const {status,data}=await request(...args);
      assert.equal(status,200,JSON.stringify(data));
      return data;
    }
    id=(await ok('auth/signup',{email,password:crypto.randomUUID()})).user.id;
    const connect=async()=>{
      await ok('profile',{name:'Do not export',timeZone:'UTC',nextPayday:'2027-06-01',essentialsCents:12000,
        cushionCents:7500,horizonDays:14,goal:'balanced'});
      return ok('connect',{scenario:'steady',consent:true});
    };
    return {id,request,ok,connect};
  }
  return {DB,env,account};
}

test('temporary walkthrough stays free with enforced billing, without checkout, Plaid or personal details',async t=>{
  const {account}=fixture(t,billing);
  const {ok,request,connect}=await account(demo());
  const member=await account('ordinary@example.test');
  assert.equal((await member.request('state')).status,402);
  assert.equal((await ok('billing/status')).status,'demo');
  for(const path of ['billing/checkout','billing/portal','plaid/link-token','account/export'])
    assert.equal((await request(path,{confirm:true})).status,403);
  const state=await connect();
  assert.equal(state.profile.name,'Sample household');
  assert.equal((await request('coach',{tab:'about',personal:{employer:'private'}})).status,403);
  const income={date:'2027-06-01',followingDate:'2027-07-01',baseCents:100000,
    commissionCents:0,otherCents:0,label:'private employer'};
  await ok('coach',{version:0,tab:'income',income,expectedSource:'sample',
    expectedPayday:income.date,expectedChecking:state.planning.primaryAccountId,expectedAsOf:state.decision.transactionsSyncedAt});
  const after=await ok('state');
  assert.equal(after.coach.income.label,'');
  assert.equal(after.coach.income.baseCents,100000);
  assert.equal((await ok('pilot')).live.enabled,false);
});

test('lapsed access preserves redacted export and withdrawals but never a new plan or cross-member access',async t=>{
  const {account,DB,env}=fixture(t);
  const {id,ok,request,connect}=await account('personal@example.test');
  const other=await account('other@example.test');
  await connect();
  await ok('credit/enroll',{mode:'demo',alertsEnabled:true,consent:true});
  await ok('pilot/start',{source:'sample',consent:true});
  const {revision,state}=await getSnapshot(DB,id);
  state.coach={personal:{employer:'private employer'}};
  state.analystPrivacy={mode:'remember',chatEnabled:true};
  state.bills.push({...state.bills[0],label:'Other plan',bankAccountId:'not-this-account'});
  await saveSnapshot(DB,id,revision,state);
  Object.assign(env,billing);
  await DB.prepare('INSERT INTO billing_members(member_id,customer_id,status,access_until) VALUES(?,?,?,?)')
    .bind(id,'cus_test','active',Math.floor(Date.now()/1000)-1).run();
  const status=await ok('billing/status');
  assert.equal(status.status,'expired');
  assert.equal(status.eligible,false);
  for(const path of ['state','plan','pilot','bank/feed','credit/status'])assert.equal((await request(path)).status,402);
  for(const path of ['account/permissions','account/export','account/withdraw']) {
    const body=path==='account/permissions'?undefined:{confirm:true};
    for(const member of [other.id,''])assert.equal((await request(path,body,member)).status,401);
  }
  assert.equal((await request('account/export',{})).status,400);
  assert.equal((await other.request('account/export',{confirm:true})).status,409);
  const copy=await ok('account/export',{confirm:true});
  assert.equal(copy.settings.cushionCents,7500);
  assert.ok(copy.bills.length);
  assert.doesNotMatch(JSON.stringify(copy),/Other plan|private employer|Do not export|bankAccount|accountId|accessToken|reviewTrial|consumer|email|member_id/i);
  const p=await ok('account/permissions');
  assert.deepEqual(p,{revision:revision+1,review:'sample',exportable:true,credit:true,sample:true,sandbox:false,ai:true,push:false});
  const form={confirm:true,permission:'ai',revision:p.revision};
  assert.equal((await request('account/withdraw',{...form,revision:0})).status,409);
  assert.equal((await request('account/withdraw',{...form,permission:'enable'})).status,400);
  await ok('account/withdraw',form);
  await ok('pilot/erase',{confirm:true});
  await ok('credit/disconnect',{});
  await ok('disconnect',{});
  const after=await ok('account/permissions');
  assert.equal(after.review,null);
  assert.equal(after.ai||after.credit||after.sample,false);
  assert.equal((await request('state')).status,402);
});

test('scheduled cleanup only removes abandoned temporary logins and their simulation schedules',async t=>{
  const {account,DB,env}=fixture(t), a=await account(demo());
  await a.connect();
  await a.ok('credit/enroll',{mode:'demo',consent:true,alertsEnabled:false});
  await a.ok('auth/signout',{});
  const personal=await account('sample-'+crypto.randomUUID()+'@example.org');
  await personal.connect();
  await personal.ok('auth/signout',{});
  const exists=async id=>!!await DB.prepare('SELECT id FROM members WHERE id=?').bind(id).first();
  t.mock.timers.tick(6*day);
  await runScheduled(env);
  assert.equal(await exists(a.id),true);
  t.mock.timers.tick(2*day);
  const result=await runScheduled(env);
  assert.equal(result.failed,0);
  assert.equal(await exists(a.id),false);
  assert.equal(await exists(personal.id),true);
  for(const table of ['households','agent_schedule','credit_monitors'])
    assert.equal(await DB.prepare('SELECT member_id FROM '+table+' WHERE member_id=?').bind(a.id).first(),null);
});

test('purge excludes signed-in, enrolled, private, billing and malformed demo records and has a hard batch limit',async t=>{
  const {env,DB}=fixture(t);
  async function add(id,email=demo(),extra={}) {
    await DB.prepare('INSERT INTO members(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)')
      .bind(id,email,'unused','unused',Date.now()-8*day).run();
    await DB.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)')
      .bind(id,JSON.stringify({...blankHousehold(),...extra})).run();
  }
  const keep=['session','invited','stripe','sandbox','private','wrong','real'];
  for(const id of keep)await add(id,id==='wrong'?'sample-00000000-0000-0000-0000-000000000000@example.invalid':
    id==='real'?'sample-not-a-uuid@example.invalid':demo(),id==='private'?{privateBank:{phase:'active'}}:{});
  env.PENNYKEEL_LIVE_MEMBER_ID='invited';
  await DB.prepare('INSERT INTO sessions(token_hash,member_id,expires_at) VALUES(?,?,?)').bind('token','session',Date.now()+1).run();
  await DB.prepare('INSERT INTO billing_members(member_id) VALUES(?)').bind('stripe').run();
  await DB.prepare('INSERT INTO plaid_sandbox_connections(owner_id) VALUES(?)').bind('sandbox').run();
  for(let i=0;i<51;i++)await add(String(i));
  assert.equal((await expireAbandonedDemos(env)).meta.changes,50);
  assert.equal((await expireAbandonedDemos(env)).meta.changes,1);
  assert.deepEqual((await DB.prepare('SELECT id FROM members ORDER BY id').all()).results.map(r=>r.id),keep.sort());
});
