import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../local/database.mjs';
import { api, runForTenant } from '../src/api.mjs';

const origin='https://workspace.example';
const credentials={email:'someone@example.invalid',password:'long password for private test'};
const profile={name:'Household',essentialsCents:10000,cushionCents:20000,horizonDays:22,goal:'stability'};

function request(env,path,{cookie,body,headers={},from=origin}={}) {
  return api(new Request(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'content-type':'application/json',origin:from}),
      ...(cookie?{cookie}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)
  }),env);
}
function lab(t) {
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  return env;
}
async function good(response) {
  const r=await response, body=await r.json();
  assert.equal(r.status,200,JSON.stringify(body));
  return body;
}
async function signup(env,email=credentials.email) {
  const response=await request(env,'auth/signup',{body:{...credentials,email}});
  const {user}=await good(response);
  const cookie=response.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly/);assert.match(cookie,/Secure/);assert.match(cookie,/SameSite=Strict/);
  return {cookie:cookie.split(';')[0],user};
}
async function setup(env,scenario='steady') {
  const member=await signup(env);
  const send=(path,body)=>request(env,path,{cookie:member.cookie,body});
  await good(send('profile',profile));
  const connected=await good(send('connect',{scenario,consent:true}));
  return {...member,send,connected};
}
test('one-click demo stays local and a personal account can review the same sample bills',async t=>{
  const env=lab(t);
  let calls=0;
  env.OPENAI_API_KEY='test-key';
  env.FETCH=async(url, options)=>{
    assert.equal(url,'https://api.openai.com/v1/responses');
    const request=JSON.parse(options.body);
    assert.equal(request.model,'gpt-5.4-mini');
    calls++;
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[
      {type:'output_text',text:JSON.stringify({pay:[],savingsCents:0,investingCents:0,funCents:0,reason:'Retain cash.'})}
    ]}]});
  };
  for(const disposable of [true,false]) {
    const email=disposable?'sample-'+crypto.randomUUID()+'@example.invalid':'personal@example.test';
    const {cookie,user}=await signup(env,email);
    await good(request(env,'profile',{cookie,body:profile}));
    await good(request(env,'connect',{cookie,body:{scenario:'steady',consent:true}}));
    for(const automatic of [false,true]) {
      const before=calls;
      const {decision}=await runForTenant(env,user.id,{automatic});
      assert.equal(calls-before,disposable?0:1);
      assert.equal(decision.engine,disposable?'policy':'model');
    }
  }
});
test('session authentication, CSRF, duplicate registrations and sign out',async t=>{
  const env=lab(t);
  assert.equal((await good(request(env,'session'))).user,null);
  assert.equal((await request(env,'state')).status,401);
  assert.equal((await request(env,'auth/signup',{from:'https://elsewhere.example',body:credentials})).status,403);
  const owner=await signup(env);
  assert.equal((await good(request(env,'session',{cookie:owner.cookie}))).user.email,credentials.email);
  assert.equal((await request(env,'auth/signup',{body:credentials})).status,409);
  assert.equal((await request(env,'auth/signin',{body:{...credentials,password:'incorrect password'}})).status,401);
  assert.equal((await good(request(env,'auth/signin',{body:credentials}))).user.id,owner.user.id);
  const db=env.DB;
  const session=await db.prepare('SELECT token_hash FROM sessions LIMIT 1').first();
  assert.ok(session.token_hash.length===64&&!owner.cookie.includes(session.token_hash));
  await good(request(env,'auth/signout',{cookie:owner.cookie,body:{}}));
  assert.equal((await request(env,'state',{cookie:owner.cookie})).status,401);
});
test('bank read consent, private workspaces, stale and revoked access',async t=>{
  const env=lab(t),{send,user,connected}=await setup(env);
  const other=await signup(env,'second@example.invalid');
  const foreign=(path,body)=>request(env,path,{cookie:other.cookie,body});
  assert.equal((await foreign('connect',{scenario:'steady'})).status,400);
  assert.equal((await foreign('bills',{...connected.bills[0],label:'changed'})).status,404);
  assert.equal((await good(foreign('bank/feed?source=sample'))).transactions.length,0);
  assert.ok((await good(send('bank/feed?source=sample'))).transactions.length>0);
  const row=await env.DB.prepare('SELECT snapshot FROM households WHERE member_id=?').bind(user.id).first();
  const st=JSON.parse(row.snapshot);
  for(const a of st.accounts) a.observedAt='2000-01-01T00:00:00.000Z';
  await env.DB.prepare('UPDATE households SET snapshot=? WHERE member_id=?').bind(JSON.stringify(st),user.id).run();
  assert.equal((await good(send('plan'))).status,'hold');
  assert.equal((await good(send('plan'))).forecast,null);
  assert.equal((await good(send('run',{}))).decision.status,'ready');
  await good(send('disconnect',{}));
  assert.equal((await good(send('state'))).accounts.length,0);
  assert.equal((await good(send('plan'))).forecast,null);
  assert.equal((await good(send('bank/feed?source=sample'))).transactions.length,0);
  assert.equal((await send('run',{})).status,409);
  assert.equal(await runForTenant(env,user.id,{automatic:true}),null);
});
test('repeated advisory runs safeguard balances and every old money-moving path is unavailable',async t=>{
  const {send,connected}=await setup(lab(t));
  const start=connected.accounts[0].availableCents;
  for(const path of ['mandate','deposit','pay','transfer','trade']) {
    assert.ok([404,410].includes((await send(path,{enabled:true,amountCents:100})).status));
  }
  for(let n=0;n<3;n++) {
    const state=await good(send('run',{}));
    assert.equal(state.accounts[0].availableCents,start);
    assert.ok(state.decision.actions.some(a=>a.decision==='pay'));
    assert.equal(state.receipts,undefined);
    assert.equal(state.mandate,undefined);
    assert.ok(!state.bills.some(b=>b.status==='paid'));
    const p=state.decision;
    assert.ok(p.safeToSpendCents<=p.monthlyFunRemainingCents);
    assert.ok(p.savingsCents+p.investingCents+p.monthlyFunRemainingCents+p.debtCents<=
      p.availableCents-p.cushionCents-p.essentialsCents-p.billsReservedCents);
  }
});
test('sample bank observations update both available balance and reserved cash once',async t=>{
  const {send,connected}=await setup(lab(t));
  const bill=connected.bills[0],start=await good(send('plan'));
  const partial=2700;
  await good(send('bank/sample-event',{billId:bill.id,eventId:'part',kind:'post',amountCents:partial}));
  await good(send('bank/sample-event',{billId:bill.id,eventId:'part',kind:'post',amountCents:partial}));
  const next=await good(send('plan'));
  assert.equal(next.availableCents,start.availableCents-partial);
  assert.equal(next.billsReservedCents,start.billsReservedCents-partial);
  assert.equal(next.safeToSpendCents,start.safeToSpendCents);
  assert.equal(next.actions.find(a=>a.billId===bill.id).status,'partial');
  await good(send('bank/sample-event',{billId:bill.id,eventId:'rest',kind:'post',amountCents:bill.amountCents-partial}));
  assert.equal((await good(send('plan'))).actions.find(a=>a.billId===bill.id).decision,'paid');
});
test('monthly sources, due date corrections and variable statement verification survive materialization',async t=>{
  const {send,connected}=await setup(lab(t));
  const bill=connected.bills[0];
  const added=await good(send('bills',{...bill,id:undefined,label:'Electricity',recurrence:'monthly',amountMode:'variable',
    bankMerchant:'Utility Co.',bankSource:'sample',bankAccountId:connected.accounts[0].id}));
  const row=added.bills.find(b=>b.label==='Electricity');
  assert.equal(row.verified,false);assert.equal(row.bankMerchant,'Utility Co.');
  assert.equal(added.decision.actions.find(a=>a.billId===row.id).decision,'verify');
  const date=new Date(Date.parse(bill.dueDate)+86400000).toISOString().slice(0,10);
  const edited=await good(send('bills',{...row,dueDate:date,amountCents:5380,verified:true}));
  const occurrence=edited.bills.find(b=>b.id===row.id);
  assert.equal(occurrence.amountCents,5380);assert.equal(occurrence.dueDate,date);assert.equal(occurrence.verified,true);
  await good(send('bills',{id:row.id,remove:true}));
  assert.ok(!(await good(send('state'))).bills.some(b=>b.id===row.id));
});
test('deleting a one-time bill requires the right household and rejects a stale confirmation',async t=>{
  const env=lab(t),{send,connected}=await setup(env);
  const other=await signup(env,'elsewhere@example.invalid');
  const dueDate=connected.bills[0].dueDate;
  const bill={label:'Utility adjustment',amountCents:5081,dueDate,priority:'normal',status:'open',reflected:false,verified:true};
  const created=await good(send('bills',bill));
  const saved=created.bills.find(b=>b.label===bill.label);
  const removal={id:saved.id,remove:true,expected:bill};
  assert.equal((await request(env,'bills',{cookie:other.cookie,body:removal})).status,404);
  const updated={...saved,status:'scheduled'};
  await good(send('bills',updated));
  assert.equal((await send('bills',removal)).status,409);
  assert.equal((await good(send('state'))).bills.find(b=>b.id===saved.id).status,'scheduled');
  const deleted=await good(send('bills',{...removal,expected:updated}));
  assert.deepEqual(deleted.bills,connected.bills);
  assert.equal(deleted.decision.billsReservedCents,created.decision.billsReservedCents-bill.amountCents);
  assert.equal((await send('bills',removal)).status,404);
  assert.deepEqual((await good(send('state'))).bills,connected.bills);
});
test('subscription expiry preserves consent withdrawals and blocks new advice',async t=>{
  const env=lab(t),{send}=await setup(env);
  env.REQUIRE_TEST_SUBSCRIPTION='1';
  assert.equal((await send('plan')).status,402);
  assert.equal((await send('run',{})).status,402);
  assert.equal((await send('disconnect',{})).status,200);
});
test('only reviewed provider checking funds and bills enter a linked plan',async t=>{
  const env=lab(t),{send,connected}=await setup(env);
  const now=()=>new Date().toISOString();
  let feedReady=false,refreshes=0;
  const accounts=[
    {account_id:'primary',name:'Linked checking',type:'depository',subtype:'checking',balances:{available:801.19,iso_currency_code:'USD'}},
    {account_id:'other',name:'Separate checking',type:'depository',subtype:'checking',balances:{available:99999,iso_currency_code:'USD'}}
  ];
  Object.assign(env,{PLAID_CLIENT_ID:'test',PLAID_SANDBOX_SECRET:'secret',PLAID_TOKEN_KEY:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))});
  env.PLAID_FETCH=async(url,options)=>{
    const path=new URL(url).pathname,body=JSON.parse(options.body);
    if(path==='/user/create') return Response.json({user_id:'user'});
    if(path==='/link/token/create') return Response.json({link_token:'link-sandbox-test',expiration:new Date(Date.now()+60000).toISOString()});
    if(path==='/user/items/get') return Response.json({items:[{item_id:'abc'}]});
    if(path==='/item/public_token/exchange') return Response.json({access_token:'access-sandbox-test',item_id:'abc'});
    if(path==='/item/get') return Response.json({item:{item_id:'abc'},status:{transactions:{last_successful_update:now()}}});
    if(path==='/accounts/get'||path==='/accounts/balance/get') return Response.json({accounts,item:{item_id:'abc'}});
    if(path==='/transactions/sync') {
      assert.equal(body.options.account_id,'primary');refreshes++;
      return Response.json({added:[],modified:[],removed:[],next_cursor:'a'+refreshes,has_more:false,
        transactions_update_status:feedReady?'HISTORICAL_UPDATE_COMPLETE':'NOT_READY'});
    }
    if(path==='/item/remove') return Response.json({});
    throw Error('Unexpected provider operation');
  };
  await good(send('plaid/link-token',{}));
  const bank=await good(send('plaid/exchange',{publicToken:'public-sandbox-test'}));
  assert.equal((await good(send('plan'))).source,'sample');
  const selection={source:'plaid',primaryAccountId:bank.accounts[0].id,savingsAccountIds:[]};
  assert.equal((await send('planning',{...selection,confirmed:false})).status,400);
  assert.equal((await send('planning',{...selection,primaryAccountId:'alien',confirmed:true})).status,400);
  const first=await good(send('planning',{...selection,confirmed:true}));
  assert.equal(first.decision.availableCents,80119);
  assert.equal(first.decision.actions.length,0);assert.equal(first.decision.status,'hold');
  assert.equal((await good(send('bank/feed?source=sample'))).connected,false);
  const before=await good(send('run',{}));assert.equal(before.decision.status,'hold');
  feedReady=true;
  const ready=await good(send('run',{}));
  assert.equal(ready.decision.status,'ready');assert.equal(ready.accounts.length,1);
  assert.notEqual(ready.decision.availableCents,connected.decision.availableCents);
  const edited=await good(send('bills',{amountCents:1999,label:'Verified insurer',dueDate:now().slice(0,10),priority:'essential',status:'open',verified:true,reflected:false}));
  assert.equal(edited.decision.actions.length,1);assert.equal(edited.decision.actions[0].decision,'pay');
  await good(send('plaid/disconnect',{}));
  assert.equal((await good(send('plan'))).status,'hold');
  assert.equal((await good(send('bank/feed?source=plaid'))).connected,false);
});
test('derived credit details are removed on withdrawal and never mirrored into a saved plan',async t=>{
  const env=lab(t),{send,user}=await setup(env);
  await good(send('credit/enroll',{mode:'demo',consent:true,alertsEnabled:true}));
  const connected=await good(send('run',{}));
  assert.ok(connected.decision.creditFlags.length);
  const snapshot=JSON.parse((await env.DB.prepare('SELECT snapshot FROM households WHERE member_id=?').bind(user.id).first()).snapshot);
  assert.equal(snapshot.decision,null);
  assert.ok(!JSON.stringify(snapshot).includes(connected.decision.creditFlags[0].label));
  await good(send('credit/disconnect',{}));
  assert.deepEqual((await good(send('plan'))).creditFlags,[]);
});

test('monthly bills can match full bank descriptions without relaxing display name validation',async t=>{
  const {send,connected}=await setup(lab(t));
  const bankMerchant='Monthly service '.repeat(10).trim()+'x';
  const bill={...connected.bills[0],id:undefined,label:'Music plan',recurrence:'monthly',amountMode:'fixed',
    bankMerchant,bankSource:'sample',bankAccountId:connected.accounts[0].id};
  assert.equal((await send('bills',{...bill,bankMerchant:bankMerchant+'x'})).status,400);
  assert.equal((await send('bills',{...bill,label:bankMerchant})).status,400);
  const added=await good(send('bills',bill));
  assert.equal(added.bills.find(b=>b.label===bill.label).bankMerchant,bankMerchant);
});
