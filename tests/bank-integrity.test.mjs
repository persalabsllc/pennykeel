import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {blankHousehold} from '../src/store.mjs';
import {sealIdentity} from '../src/identity-crypto.mjs';
import {readPilotAccounts} from '../src/pilot-provider.mjs';
import {loadWorkspace,saveWorkspace,liveInputs} from '../src/pilot.mjs';
import {runForTenant} from '../src/api.mjs';
import {alertCandidates} from '../src/alert-rules.mjs';
import {describe} from '../src/transactions.mjs';

const date='2027-04-06', now=()=>new Date().toISOString();
const complete='HISTORICAL_UPDATE_COMPLETE';
const checking='example-checking', id='test-owner', origin='https://pilot.example';
const debit={transaction_id:'payment',account_id:checking,iso_currency_code:'USD',date,
  pending:false,name:'Water',amount:90};
const payroll={...debit,transaction_id:'income',amount:-1750,merchant_name:'Example Motors',
  name:'Example Motors PAYROLL private-trace'};
const bill={id:'water',label:'Water',bankSource:'live',dueDate:date,amountCents:9000,
  priority:'essential',status:'open',reflected:false,verified:true};

// Exercise production normalization, sealed storage and the same plan/review
// path as a visible tab, using a local database and no real provider calls.
async function fixture(t,{bills=[bill],transactions=[],timeZone='UTC',at=date+'T18:00:00Z'}={}) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse(at)});
  t.mock.method(console,'warn',()=>{});
  const network=t.mock.method(globalThis,'fetch',()=>{throw Error('Network disabled');});
  const DB=openDatabase(':memory:');
  t.after(()=>{DB.close();assert.equal(network.mock.callCount(),0);});
  const access={itemId:'test-item',providerUser:'test-user',accessToken:'access-production-fixture'};
  const item={item_id:access.itemId};
  const accounts=[{account_id:checking,type:'depository',subtype:'checking',name:'Checking',
    balances:{available:3500,current:3500,iso_currency_code:'USD'}}];
  const bank={calls:[],rows:transactions,status:complete};
  const env={DB,PENNYKEEL_LIVE_MEMBER_ID:id,PENNYKEEL_LIVE_ORIGIN:origin,
    PENNYKEEL_LIVE_KEY:randomBytes(32).toString('base64url'),
    PLAID_PRODUCTION_CLIENT_ID:'fixture-id',PLAID_PRODUCTION_SECRET:'fixture-secret',
    PLAID_PRODUCTION_FETCH:async(url,opts)=>{
      const path=new URL(url).pathname;
      bank.calls.push(path);
      if(bank.latency) t.mock.timers.tick(bank.latency);
      if(path==='/accounts/balance/get' && bank.failBalance) throw new DOMException('Interrupted','TimeoutError');
      if(path==='/accounts/get' || path==='/accounts/balance/get') return Response.json({item,accounts});
      if(path==='/transactions/sync') {
        const page=Number(JSON.parse(opts.body).cursor||0);
        return Response.json({added:bank.rows,modified:[],removed:[],has_more:page<bank.morePages,
          next_cursor:String(page+1),transactions_update_status:bank.status});
      }
      if(path==='/item/get') return Response.json({item,status:{transactions:{
        last_successful_update:bank.stamp||now()}}});
      throw Error('Unexpected call');
    }};
  const book=blankHousehold();
  book.access=access;
  book.setupUntil=Date.now()+86400000;
  book.accounts=await readPilotAccounts(env,id,access);
  book.planning={source:'live',primaryAccountId:book.accounts[0].id,savingsAccountIds:[],confirmed:true};
  book.bills=bills;
  Object.assign(book.profile,{nextPayday:'2027-04-15',essentialsCents:15000,cushionCents:5000,timeZone});
  const box=await sealIdentity({PENNYKEEL_IDENTITY_KEY:env.PENNYKEEL_LIVE_KEY},id,'pilot-v1-selected',book);
  const raw={...blankHousehold(),privateBank:{phase:'selected',box}};
  await DB.batch([
    DB.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES(?,?,?,?,?)')
      .bind(id,'owner@example.test','example','example',Date.now()),
    DB.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)').bind(id,JSON.stringify(raw)),
    DB.prepare('INSERT INTO mfa_factors(member_id,factor_id,secret,active,enrollment_session,started_at) VALUES(?,?,?,1,?,?)')
      .bind(id,'factor','example','example',Date.now())
  ]);
  async function read() {
    const {state,revision}=await loadWorkspace(env,DB,id,now(),origin);
    const {feed}=await liveInputs(env,id,state,false,now());
    return {state,feed,save:()=>saveWorkspace(env,DB,id,revision,state)};
  }
  async function run(begin) {
    const {decision:plan}=await runForTenant(env,id,{origin,begin});
    const {state,feed,save}=await read();
    const alerts=alertCandidates({state,feed,plan,now:now()});
    return {state,feed,plan,alerts,save};
  }
  async function callback() {
    const {state,revision}=await loadWorkspace(env,DB,id,now(),origin);
    const {feed}=await liveInputs(env,id,state,true,now(),{activityOnly:true});
    await saveWorkspace(env,DB,id,revision,state);
    return feed;
  }
  const initial=await run('live');
  bank.calls.length=0;
  return {bank,initial,refresh:()=>run(),callback,read};
}

test('balance interruption retains new posted pay and matches without allowing spending or replaying alerts',async t=>{
  const {bank,refresh,initial,callback}=await fixture(t);
  assert.ok(initial.plan.safeToSpendCents>0);
  bank.rows=[debit,payroll];
  bank.failBalance=true;
  t.mock.timers.tick(60_000);
  const held=await refresh();
  assert.equal(held.feed.connected,false);
  assert.equal(held.plan.status,'hold');
  assert.equal(held.plan.availableCents,null);
  assert.equal(held.plan.safeToSpendCents,0);
  assert.equal(held.plan.forecast,null);
  assert.equal(held.feed.matches[0].status,'matched');
  assert.equal(held.feed.payday.sources[0].deposits[0].amountCents,175000);
  assert.equal(held.feed.payday.newIds.length,1);
  assert.doesNotMatch(JSON.stringify(held.feed),/private-trace/);
  assert.deepEqual(held.alerts,[]);
  t.mock.timers.tick(60_000);
  assert.equal((await callback()).connected,false);
  const again=await refresh();
  assert.deepEqual(again.alerts.map(a=>a.kind),['connection']);
  t.mock.timers.tick(60_000);
  assert.equal((await callback()).connected,false);
  const repeated=await refresh();
  assert.notEqual(repeated.feed.providerUpdatedAt,again.feed.providerUpdatedAt);
  assert.equal(repeated.alerts[0].key,again.alerts[0].key);
  bank.failBalance=false;
  t.mock.timers.tick(60_000);
  const recovered=await refresh();
  assert.equal(recovered.state.bankFailureSince,undefined);
  assert.equal(recovered.plan.availableCents,350000);
  assert.equal(recovered.plan.paydayReview,true);
  assert.equal(recovered.plan.safeToSpendCents,0);
  assert.deepEqual(recovered.feed.payday.newIds,held.feed.payday.newIds);
  assert.equal(recovered.alerts.filter(a=>a.kind==='payday').length,1);
  assert.equal(bank.calls.filter(path=>path==='/accounts/balance/get').length,4);
});

test('pending enriched payroll holds the daily comparison until a valid observation',async t=>{
  const {bank,initial,refresh}=await fixture(t,{transactions:[{...payroll,pending:true}]});
  const first=initial.state.history.reviews[0];
  assert.equal(first.allowanceCents,null);
  assert.equal(first.expectedCloseCents,null);
  assert.match(first.holdReasons.join(' '),/pending/i);
  assert.doesNotMatch(JSON.stringify(first),/Example Motors|private-trace/);
  bank.rows=[];
  t.mock.timers.tick(60_000);
  const {state}=await refresh();
  assert.equal(state.history.reviews.length,1);
  assert.ok(state.history.reviews[0].allowanceCents>0);
  assert.ok(state.history.reviews[0].expectedCloseCents>0);
});

test('payroll dated tomorrow requires review at household midnight without re-reading or re-dating the bank',async t=>{
  const {initial,bank,read,refresh}=await fixture(t,{timeZone:'America/New_York',at:'2027-04-07T03:59:00Z',
    transactions:[{...payroll,date:'2027-04-07'}]});
  assert.equal(initial.feed.payday.through,date);
  assert.equal(initial.plan.safeToSpendCents,0);
  assert.deepEqual(initial.feed.payday.newIds,[]);
  t.mock.timers.tick(120_000);
  const {state,feed,save}=await read();
  assert.equal(feed.payday.through,'2027-04-07');
  assert.equal(feed.asOf,initial.feed.asOf);
  assert.deepEqual(feed.payday.newIds,[feed.transactions[0].id]);
  assert.deepEqual(bank.calls,[]);
  // Confirmation clears the notice and saves the revised evidence baseline.
  state.feedCache.paydayIds=[];
  await save();
  assert.deepEqual((await read()).feed.payday.newIds,[]);
  assert.deepEqual((await refresh()).feed.payday.newIds,[]);
});

test('expired multi-page imports cannot use partial rows or trigger a paid balance read',async t=>{
  const {bank,initial,refresh}=await fixture(t,{transactions:[debit]});
  bank.rows=[payroll];
  bank.morePages=5;
  bank.latency=8000;
  const held=await refresh();
  assert.equal(held.plan.status,'hold');
  assert.equal(held.plan.safeToSpendCents,0);
  assert.deepEqual(held.feed.transactions,initial.feed.transactions);
  assert.deepEqual(bank.calls,['/accounts/get',...Array(3).fill('/transactions/sync')]);
  bank.morePages=bank.latency=0;
  assert.equal((await refresh()).plan.status,'ready');
});

test('older or future bank snapshots cannot erase newer evidence or poison a later recovery',async t=>{
  const {bank,initial,refresh}=await fixture(t,{transactions:[debit]});
  bank.rows=[];
  for(const offset of [-90_000,90_000]) {
    bank.stamp=new Date(Date.now()+offset).toISOString();
    const held=await refresh();
    assert.equal(held.plan.status,'hold');
    assert.equal(held.plan.availableCents,null);
    assert.deepEqual(held.feed.transactions,initial.feed.transactions);
  }
  assert.ok(!bank.calls.includes('/accounts/balance/get'));
  delete bank.stamp;
  t.mock.timers.tick(60_000);
  const recovered=await refresh();
  assert.equal(recovered.plan.status,'ready');
  assert.deepEqual(recovered.feed.transactions,[]);
});

test('a partial update cannot reassign an edited payment to a previously chosen bill',async t=>{
  const {bank,initial,refresh}=await fixture(t,{transactions:[debit],bills:[bill,{...bill,id:'water-2'}]});
  const txId=initial.feed.matches[0].reviewIds[0];
  initial.state.feedCache.choices[txId]=bill.id;
  await initial.save();
  bank.status='INITIAL_UPDATE_COMPLETE';
  bank.rows=[{...debit,amount:95}];
  const incomplete=await refresh();
  assert.deepEqual(incomplete.state.feedCache.choices,{});
  assert.equal(incomplete.plan.availableCents,null);
  assert.equal(incomplete.plan.status,'hold');
  assert.ok(!bank.calls.includes('/accounts/balance/get'));
  bank.status=complete;
  const current=await refresh();
  assert.equal(bank.calls.filter(path=>path==='/accounts/balance/get').length,1);
  assert.deepEqual(current.feed.matches.map(m=>m.status),['review','review']);
  assert.equal(current.plan.billsReservedCents,18000);
});

test('a savings debit cannot clear a legacy checking bill, even with a prior manual choice',()=>{
  const tx={accountId:'save',id:'debit',merchant:'Water',date,amountCents:9000,pending:false};
  const context={checking,accountIds:new Set([checking,'save'])};
  const state={bills:[bill,{...bill,id:'savings-bill',bankAccountId:'save'}]};
  const feed=choices=>describe({rows:[tx],choices},state,'live',context,date+'T12:00:00Z');
  assert.deepEqual(feed({}).matches.map(m=>m.status),['open','matched']);
  const legacy=feed({debit:bill.id}).matches[0];
  assert.equal(legacy.postedCents,0);
  assert.equal(legacy.remainingCents,9000);
  assert.equal(legacy.status,'review');
});
