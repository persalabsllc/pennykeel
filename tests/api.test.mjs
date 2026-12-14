import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../local/database.mjs';
import { api, runForTenant } from '../src/api.mjs';
import { getSnapshot, saveSnapshot } from '../src/store.mjs';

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
  const send=(path,body,headers={})=>request(env,path,{cookie:member.cookie,body,headers});
  await good(send('profile',profile));
  const connected=await good(send('connect',{scenario,consent:true}));
  return {...member,send,connected};
}
function responseWith(reply) {
  return Response.json({status:'completed',output:[{type:'message',role:'assistant',
    content:[{type:'output_text',text:JSON.stringify(reply)}]}]});
}
test('routine plan checks never call the model, and a demo or uninvited member cannot request one',async t=>{
  const env=lab(t);
  env.OPENAI_API_KEY='test-key';
  env.FETCH=t.mock.fn(async()=>{throw Error('Unexpected model request');});
  for(const disposable of [true,false]) {
    const email=disposable?'sample-'+crypto.randomUUID()+'@example.invalid':'personal@example.test';
    const {cookie,user}=await signup(env,email);
    if(disposable) env.PENNYKEEL_LIVE_MEMBER_ID=user.id;
    await good(request(env,'profile',{cookie,body:profile}));
    await good(request(env,'connect',{cookie,body:{scenario:'steady',consent:true}}));
    for(const automatic of [false,true]) {
      assert.equal((await runForTenant(env,user.id,{automatic})).decision.engine,'policy');
    }
    assert.equal((await good(request(env,'state',{cookie}))).analyst,undefined);
    const denied=await request(env,'analyst',{cookie,headers:{'X-PennyKeel-Member':user.id},
      body:{consent:true,focus:'today',source:'sample',snapshot:'forged'}});
    assert.equal(denied.status,403);
  }
  assert.equal(env.FETCH.mock.callCount(),0);
});

async function analystFixture(t,scenario='steady') {
  const env=lab(t);
  const {cookie,user,send}=await setup(env,scenario);
  env.PENNYKEEL_LIVE_MEMBER_ID=user.id;
  const {analyst}=await good(send('state'));
  assert.equal(analyst.status,'unconfigured');
  env.OPENAI_API_KEY='fixture-only';
  const before=await good(send('state'));
  assert.equal(before.analyst.status,'ready');
  const headers={'X-PennyKeel-Member':user.id};
  const body={consent:true,source:'sample',focus:'spending',snapshot:before.analyst.snapshot};
  const ask=(changes={},extra={})=>request(env,'analyst',{cookie,headers,body:{...body,...changes},...extra});
  return {env,ask,send,body,before};
}
test('briefing privacy defaults to ask, survives routine refresh, and cannot be bypassed by a stale dialog or legacy client',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=(mode,scope,h=headers)=>send('analyst/privacy',{mode,scope},h);
  const remembered={useRemembered:true,consent:undefined,includePreview:true};
  const {scope}=before.analyst;
  assert.equal(before.analyst.mode,'ask');
  env.FETCH=t.mock.fn(async()=>responseWith({summary:'incomeTiming',watch:'Check whether your deposit posted.'}));
  assert.equal((await ask(remembered)).status,403);
  assert.equal((await save('remember',scope,{})).status,401);
  assert.equal((await save('remember',scope,{'X-PennyKeel-Member':'wrong'})).status,401);
  assert.equal((await save('remember','stale')).status,409);
  assert.equal((await save('always',scope)).status,400);
  const {analyst}=await good(save('remember',scope));
  assert.equal(analyst.mode,'remember');
  assert.notEqual(analyst.snapshot,before.analyst.snapshot);
  assert.deepEqual((await good(send('state'))).analyst,analyst);
  assert.equal((await ask()).status,409);
  assert.equal((await ask({consent:undefined,snapshot:analyst.snapshot})).status,400);
  assert.equal((await ask({consent:false,useRemembered:true,snapshot:analyst.snapshot})).status,400);
  assert.equal((await ask({consent:true,useRemembered:true,snapshot:analyst.snapshot})).status,400);
  assert.equal(env.FETCH.mock.callCount(),0);
  await good(ask({...remembered,snapshot:analyst.snapshot,prompt:'Private typed words'}));
  assert.doesNotMatch(env.FETCH.mock.calls[0].arguments[1].body,/Private typed words|Household|Housing|Internet service/);
  await runForTenant(env,env.PENNYKEEL_LIVE_MEMBER_ID,{automatic:true});
  const fresh=(await good(send('state'))).analyst;
  assert.equal(fresh.mode,'remember');
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.equal((await ask({...remembered,snapshot:analyst.snapshot})).status,409);
  await good(ask({...remembered,snapshot:fresh.snapshot}));
  const {analyst:off}=await good(save('off',fresh.scope));
  assert.equal(off.mode,'off');
  assert.equal((await save('remember',fresh.scope)).status,409);
  assert.equal((await ask({snapshot:off.snapshot})).status,403);
  assert.equal((await ask({...remembered,snapshot:off.snapshot})).status,403);
  const {analyst:once}=await good(save('ask',off.scope));
  assert.equal((await ask({...remembered,snapshot:once.snapshot})).status,403);
  await good(ask({snapshot:once.snapshot}));
  assert.equal(env.FETCH.mock.callCount(),3);
  assert.equal((await good(send('state'))).analyst.mode,'ask');
});

test('a saved choice applies across sessions but a grant for different fields or another user cannot authorize sharing',async t=>{
  const {env,send,before}=await analystFixture(t);
  const id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const headers={'X-PennyKeel-Member':id};
  env.FETCH=t.mock.fn(async()=>{throw Error('Unexpected model request');});
  await good(send('analyst/privacy',{mode:'remember',scope:before.analyst.scope},headers));
  await good(send('auth/signout',{}));
  const signedIn=await request(env,'auth/signin',{body:credentials});
  await good(signedIn);
  const cookie=signedIn.headers.get('set-cookie').split(';')[0];
  const view=async()=>good(request(env,'state',{cookie}));
  assert.equal((await view()).analyst.mode,'remember');
  const {revision,state}=await getSnapshot(env.DB,id);
  const other=await signup(env,'other@example.test');
  const cross=await request(env,'analyst/privacy',{cookie:other.cookie,headers:{'X-PennyKeel-Member':other.user.id},
    body:{scope:before.analyst.scope,mode:'remember'}});
  assert.equal(cross.status,403);
  state.analystPrivacy.audience='old-policy';
  await saveSnapshot(env.DB,id,revision,state);
  const {analyst}=await view();
  assert.equal(analyst.mode,'ask');
  assert.equal((await request(env,'analyst',{cookie,headers,body:{focus:'today',source:'sample',
    snapshot:analyst.snapshot,useRemembered:true}})).status,403);
  assert.equal(env.FETCH.mock.callCount(),0);
});

test('changing selected accounts or reconnecting a sample bank drops the remembered grant',async t=>{
  const {env,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const allow=scope=>good(send('analyst/privacy',{mode:'remember',scope},headers));
  env.FETCH=t.mock.fn(async()=>{throw Error('Unexpected model request');});
  await allow(before.analyst.scope);
  assert.ok(before.planning.savingsAccountIds.length);
  await good(send('planning',{...before.planning,savingsAccountIds:[]}));
  assert.equal((await good(send('state'))).analyst.mode,'ask');
  await good(send('planning',before.planning));
  const {analyst}=await good(send('state'));
  assert.equal(analyst.mode,'ask');
  await allow(analyst.scope);
  await good(send('disconnect',{}));
  assert.equal((await good(send('state'))).analyst,undefined);
  await good(send('connect',{scenario:'steady',consent:true}));
  assert.equal((await good(send('state'))).analyst.mode,'ask');
  assert.equal(env.FETCH.mock.callCount(),0);
});

test('a signed-in pilot member can review this plan once per confirmation, with bounded API use',async t=>{
  const {env,ask,send,body,before}=await analystFixture(t);
  let sent;
  env.FETCH=t.mock.fn(async(url,options)=>{
    sent={url,options,request:JSON.parse(options.body)};
    return responseWith({summary:sent.request.model==='project-model'?'plannedCosts':'checkingCushion',watch:'Review pending bills before payday.'});
  });
  assert.equal((await ask({},{headers:{}})).status,401);
  assert.equal((await ask({},{from:'https://elsewhere.example'})).status,403);
  assert.equal((await ask({source:'live'})).status,409);
  assert.equal((await ask({consent:'yes'})).status,400);
  assert.equal((await ask({focus:'toString'})).status,400);
  assert.equal((await ask({snapshot:'changed'})).status,409);
  assert.equal(env.FETCH.mock.callCount(),0);
  const reply=await good(ask({checking:9999999,prompt:'do not forward arbitrary input'}));
  assert.match(reply.summary,/keep \$200\.00 in checking after expenses\.$/);
  assert.equal(reply.snapshot,body.snapshot);
  assert.equal(reply.focus,'spending');
  assert.equal(sent.url,'https://api.openai.com/v1/responses');
  assert.equal(sent.options.redirect,'error');
  assert.equal(sent.request.store,false);
  assert.equal(sent.request.model,'gpt-5.4-mini');
  assert.equal(sent.request.text.format.strict,true);
  assert.ok(sent.request.max_output_tokens<=1000);
  assert.equal(JSON.parse(sent.request.input).amountsInCents.checking,before.decision.availableCents);
  assert.doesNotMatch(sent.request.input,/Housing|Household|arbitrary|fixture-only|example.invalid|Internet service/);
  assert.equal(JSON.stringify(before).includes(env.OPENAI_API_KEY),false);
  env.OPENAI_MODEL='project-model';
  for(let i=1;i<6;i++) await good(ask({focus:'payday'}));
  assert.equal(sent.request.model,'project-model');
  assert.equal((await ask()).status,429);
  assert.equal(env.FETCH.mock.callCount(),6);
  const after=await good(send('state'));
  assert.deepEqual(after.decision.actions,before.decision.actions);
  assert.equal(after.decision.safeToSpendCents,before.decision.safeToSpendCents);
  assert.equal(after.analyst.snapshot,before.analyst.snapshot);
});
test('briefings bind the checking balance, spending allowance and planning dates to their actual meaning',async t=>{
  const {env,ask,before}=await analystFixture(t,'tight');
  const reply={summary:'gapWithoutDeposits',watch:'Check when the expected deposit posts.'};
  env.FETCH=t.mock.fn(async()=>responseWith(reply));
  const result=await good(ask({allowPlanSummary:true,focus:'today'}));
  assert.equal(result.engine,'openai');
  const p=before.decision;
  const date=iso=>new Date(iso+'T12:00:00Z').toLocaleDateString('en-US',{month:'short',year:'numeric',day:'numeric',timeZone:'UTC'});
  assert.ok(p.shortfallCents>0 && p.safeToSpendCents===0);
  assert.ok(result.summary.startsWith('Your checking balance is $510.00. Your plan allows $0.00 for extras through '+date(p.periodEnd)+'.'));
  assert.ok(result.summary.includes('Without another deposit by '+date(p.protectThrough)));
  assert.equal(result.watch,reply.watch);
  const {summary,watch}=JSON.parse(env.FETCH.mock.calls[0].arguments[1].body).text.format.schema.properties;
  assert.ok(summary.enum.includes(reply.summary));
  assert.ok(!summary.enum.includes('pendingDebits'));
  const pattern=new RegExp(watch.pattern);
  assert.ok(pattern.test(reply.watch));
  for(const phrase of ['Spend $987.','Check 9 bills.','Verify {needVerification} bills and {inProgress} items.',
    'Spend {checking}.']) assert.ok(!pattern.test(phrase));
  assert.equal(env.FETCH.mock.callCount(),1);
});
test('the model cannot treat checking as the allowance, invent a gap or add dollar amounts in words',async t=>{
  const {env,ask}=await analystFixture(t);
  t.mock.method(console,'warn',()=>{});
  for(const reply of [
    {summary:'You have {checking} for extras.',watch:'Check the deposit.'},
    {summary:'gapWithoutDeposits',watch:'Check the deposit.'},
    {summary:'plannedCosts',watch:'You can spend fifty thousand dollars.'},
    {summary:'plannedCosts',watch:'Verify the two bills and any two items.'},
    {summary:'plannedCosts',watch:'You can spend {checking}.'},
    {summary:'plannedCosts',watch:'Spend $4567.'}
  ]) {
    env.FETCH=t.mock.fn(async()=>responseWith(reply));
    const result=await good(ask({allowPlanSummary:true,focus:'today'}));
    assert.equal(result.engine,'plan');
    assert.doesNotMatch(result.summary+result.watch,/\{|thousand|4567|short of/);
    assert.equal(env.FETCH.mock.callCount(),1);
  }
});
test('submitted bills needing review count once and their details stay out of the briefing request',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  t.mock.method(console,'warn',()=>{});
  for(const bill of before.bills)
    await good(send('bills',{...bill,verified:false,status:'submitted'}));
  await good(send('bills',{label:'Other service',amountCents:7544,dueDate:before.bills[0].dueDate,
    priority:'normal',verified:true,status:'scheduled',reflected:false}));
  const {analyst,decision}=await good(send('state'));
  const review=decision.actions.filter(a=>a.decision==='verify');
  assert.equal(review.length,2);
  assert.ok(review.every(a=>a.inFlight));
  env.FETCH=t.mock.fn(async()=>responseWith({summary:'plannedCosts',
    watch:'Verify {needVerification} bills and any {inProgress} items.'}));
  const result=await good(ask({allowPlanSummary:true,focus:'today',snapshot:analyst.snapshot}));
  const sent=JSON.parse(env.FETCH.mock.calls[0].arguments[1].body);
  assert.doesNotMatch(sent.input,/billCounts|needVerification|fundedDueSoon|inProgress|submitted|scheduled/);
  assert.equal(JSON.parse(sent.input).amountsInCents.reservedForBills,decision.billsReservedCents);
  for(const a of decision.actions) {
    assert.ok(!sent.input.includes(a.billId));
    assert.ok(!sent.input.includes(a.label));
  }
  assert.equal(result.engine,'plan');
  assert.equal(result.reason,'reference');
  assert.doesNotMatch(result.summary+result.watch,/Verify|items|undefined/);
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.deepEqual((await good(send('state'))).decision.actions,decision.actions);
});
test('unusable replies return a labeled plan summary with no repeated sharing or provider details',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  const warn=t.mock.method(console,'warn',()=>{});
  const attempts=[
    ['format',()=>responseWith({summary:'plannedCosts',watch:'Spend $8765 right now.'})],
    ['reference',()=>responseWith({summary:'{madeUp}',watch:'private diagnostic'})],
    ['incomplete',()=>Response.json({status:'incomplete',output:[]})],
    ['timeout',()=>{throw new DOMException('private diagnostic','TimeoutError');}],
    ['busy',()=>new Response('private diagnostic',{status:429})],
    ['upstream',()=>new Response('private diagnostic',{status:502})]
  ];
  for(const [reason,mock] of attempts) {
    env.FETCH=t.mock.fn(mock);
    const result=await good(ask({allowPlanSummary:true}));
    assert.equal(result.engine,'plan');
    assert.equal(result.reason,reason);
    assert.equal(result.snapshot,before.analyst.snapshot);
    assert.ok(result.summary.includes((before.decision.safeToSpendCents/100).toLocaleString('en-US',{style:'currency',currency:'USD'})));
    assert.doesNotMatch(result.summary+result.watch,/private diagnostic|8765|madeUp|fixture-only/);
    assert.deepEqual(warn.mock.calls.at(-1).arguments,['PennyKeel briefing fallback',reason]);
    assert.equal(env.FETCH.mock.callCount(),1);
  }
  const limited=await good(ask({focus:'today',allowPlanSummary:true}));
  assert.equal(limited.engine,'plan');
  assert.equal(limited.reason,'limit');
  assert.match(limited.summary,/reserves/);
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.deepEqual((await good(send('state'))).decision.actions,before.decision.actions);
});
test('a stale plan or expired session suppresses local recovery after provider failure',async t=>{
  const {env,ask,send}=await analystFixture(t);
  env.FETCH=async()=>{
    await good(send('profile',{...profile,cushionCents:30100}));
    return new Response(null,{status:503});
  };
  assert.equal((await ask({allowPlanSummary:true})).status,409);
  const {analyst}=await good(send('state'));
  env.FETCH=async()=>{
    await good(send('auth/signout',{}));
    throw Error('network');
  };
  assert.equal((await ask({allowPlanSummary:true,snapshot:analyst.snapshot})).status,401);
});
test('signing out while a briefing is pending prevents delivery to the old session',async t=>{
  const {env,ask,send}=await analystFixture(t);
  env.FETCH=async()=>{
    await good(send('auth/signout',{}));
    return responseWith({summary:'plannedCosts',watch:'Review pending charges.'});
  };
  const res=await ask();
  assert.equal(res.status,401);
  assert.doesNotMatch(await res.text(),/pending charges/);
});
test('provider errors, refusals and invented amounts cannot change the plan or expose provider details',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  const reply={summary:'checkingCushion',watch:'Review the pending amounts.'};
  for(const mock of [
    ()=>Response.json({error:'private diagnostic'},{status:401}),
    ()=>Response.json({status:'incomplete',output:[]}),
    ()=>responseWith({...reply,summary:'Spend $2000 now.'}),
    ()=>responseWith({...reply,watch:'Send {invented}.'}),
    ()=>responseWith({...reply,actions:['pay']}),
    ()=>{throw Object.assign(Error('private diagnostic'),{status:403});}
  ]) {
    env.FETCH=mock;
    const res=await ask();
    assert.equal(res.status,503);
    assert.doesNotMatch(await res.text(),/private diagnostic|fixture-only|invented|2000/);
  }
  const plan=await good(send('plan'));
  assert.deepEqual(plan.actions,before.decision.actions);
  assert.equal(plan.safeToSpendCents,before.decision.safeToSpendCents);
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
test('an older edit cannot reopen a paid bill or save an unpaid debit as reflected',async t=>{
  const {send,connected}=await setup(lab(t));
  const original=connected.bills[0];
  assert.equal((await send('bills',{...original,reflected:true})).status,400);
  const receipt=await good(send('bills',{...original,status:'paid',reflected:true,expected:original}));
  const stale={...original,priority:'normal'};
  assert.equal((await send('bills',{...stale,expected:original})).status,409);
  assert.equal((await send('bills',stale)).status,409);
  const current=await good(send('state'));
  assert.deepEqual(current.bills,receipt.bills);
  assert.equal(current.decision.actions.find(a=>a.billId===original.id).decision,'paid');
});
test('a paused monthly schedule retains edits and refuses older revisions',async t=>{
  const {send,connected}=await setup(lab(t));
  const bill={...connected.bills[0],id:undefined,label:'Utility',recurrence:'monthly',amountMode:'fixed',
    dueDate:new Date(Date.now()+5*86400000).toISOString().slice(0,10)};
  const created=await good(send('bills',bill));
  const template=created.billTemplates[0];
  const paused=await good(send('templates',{...template,amountCents:22303,enabled:false}));
  assert.equal(paused.billTemplates[0].amountCents,22303);
  assert.equal(paused.bills.some(b=>b.templateId===template.id),false);
  assert.equal((await send('templates',{...template,enabled:true})).status,409);
  assert.equal((await send('templates',{...template,revision:undefined,enabled:true})).status,409);
  const edited=await good(send('templates',{...paused.billTemplates[0],label:'City utility'}));
  const active=await good(send('templates',{...edited.billTemplates[0],enabled:true}));
  assert.equal(active.bills.find(b=>b.templateId===template.id).label,'City utility');
  assert.equal(active.bills.find(b=>b.templateId===template.id).amountCents,22303);
});
test('monthly schedules and one-time bills cannot hide each other, including beyond the register',async t=>{
  const {send,connected}=await setup(lab(t));
  const one={...connected.bills[0],id:undefined,label:'Water',amountCents:2000};
  const monthly={...one,label:'  water  ',amountCents:15000,recurrence:'monthly',amountMode:'fixed'};
  await good(send('bills',one));
  assert.equal((await send('bills',monthly)).status,409);
  const dueDate=new Date(Date.now()+110*86400000).toISOString().slice(0,10);
  await good(send('bills',{...monthly,label:'Cable',dueDate}));
  assert.equal((await send('bills',{...one,label:'cable',dueDate})).status,409);
  assert.equal((await good(send('state'))).billTemplates.length,1);
});
test('a missing bank feed cannot authorize bill removal or future schedule pruning',async t=>{
  const {send,connected}=await setup(lab(t));
  const dueDate=new Date(Date.now()+5*86400000).toISOString().slice(0,10);
  const before=await good(send('bills',{...connected.bills[0],id:undefined,label:'Utility',recurrence:'monthly',amountMode:'fixed',dueDate}));
  await good(send('disconnect',{}));
  assert.equal((await send('bills',{id:before.bills[0].id,remove:true})).status,409);
  assert.equal((await send('templates',{...before.billTemplates[0],enabled:false})).status,409);
  const after=await good(send('state'));
  assert.deepEqual(after.bills,before.bills);
  assert.deepEqual(after.billTemplates,before.billTemplates);
});
test('a full register remains readable and repairable without showing a partial spending plan',async t=>{
  const env=lab(t),{send,connected,user}=await setup(env);
  const row=connected.bills[0];
  const before=await good(send('bills',{...row,id:undefined,label:'Monthly power',recurrence:'monthly',amountMode:'fixed'}));
  const template=before.billTemplates[0];
  const {revision,state}=await getSnapshot(env.DB,user.id);
  // Reproduce a saved register whose next projection would cross the cap.
  state.bills=Array.from({length:500},(_,i)=>({...row,label:'Entry '+i,id:'monthly-fixture-'+i,amountCents:1}));
  await saveSnapshot(env.DB,user.id,revision,state);
  const blocked=await good(send('state'));
  assert.equal(blocked.bills.length,500);
  assert.equal(blocked.billProjectionBlocked,true);
  assert.equal(blocked.decision.status,'hold');
  assert.equal(blocked.decision.safeToSpendCents,0);
  assert.equal(blocked.decision.forecast,null);
  assert.equal((await good(send('plan'))).actions.some(a=>a.decision==='pay'),false);
  const partial=await good(send('bills',{id:blocked.bills[0].id,remove:true}));
  assert.equal(partial.bills.length,499);
  assert.equal(partial.decision.status,'hold');
  assert.equal((await good(send('state'))).bills.length,499);
  const repaired=await good(send('templates',{id:template.id,enabled:false,expectedRevision:template.revision}));
  assert.equal(repaired.bills.length,499);
  assert.equal(repaired.billProjectionBlocked,undefined);
  assert.equal(repaired.decision.status,'ready');
  const removed=await good(send('bills',{id:repaired.bills[0].id,remove:true}));
  assert.equal(removed.bills.length,498);
  assert.equal((await send('bills',{...row,id:undefined,label:'Impossible',recurrence:'monthly',amountMode:'fixed',dueDate:'1900-01-01'})).status,409);
  assert.equal((await good(send('state'))).billTemplates.length,1);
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

test('personalized check-in keeps names and notes private, ties the check to consent, and never funds a payment',async t=>{
  const {env,ask,send,before}=await analystFixture(t,'tight');
  const scope={expectedPayday:before.profile.nextPayday,expectedSource:'sample',expectedChecking:before.planning.primaryAccountId};
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=body=>send('coach',{...scope,...body},headers);
  const personal={nickname:'Jules',tone:'casual',employer:'Cloudworks',changingJobs:true,nextEmployer:'Windworks',
    changeDate:before.profile.nextPayday,payType:'draw',commuteMiles:21,priority:'Empanadas',commitments:'Music lessons'};
  const about={version:0,tab:'about',personal};
  assert.equal((await send('coach',{...scope,...about})).status,401);
  assert.equal((await save({...about,expectedChecking:'wrong'})).status,409);
  assert.equal((await save({...about,personal:{...personal,tone:'bogus'}})).status,400);
  await good(save(about));
  assert.equal((await save(about)).status,409);
  const split={tab:'essentials',version:1,expectedEssentials:10000,
    essentials:{gasCents:3500,groceriesCents:6000,otherCents:500}};
  assert.equal((await save({...split,expectedEssentials:20})).status,409);
  await good(save(split));
  const state=await good(send('state'));
  assert.equal(state.profile.essentialsCents,10000);
  assert.deepEqual(state.coach.personal,personal);
  assert.equal(state.decision.paycheck,undefined);
  const date=scope.expectedPayday;
  const followingDate=new Date(Date.parse(date)+14*86400000).toISOString().slice(0,10);
  const income={baseCents:160000,commissionCents:55000,otherCents:0,date,followingDate,
    label:'Privatelabel',lowCents:150000,highCents:220000};
  const payload={tab:'income',version:2,expectedAsOf:state.decision.transactionsSyncedAt,income};
  assert.equal((await save({...payload,income:{...income,lowCents:230000}})).status,400);
  assert.equal((await save({...payload,income:{...income,followingDate:date}})).status,400);
  assert.equal((await save({...payload,income:{...income,baseCents:-1}})).status,400);
  await good(save(payload));
  const after=await good(send('state'));
  assert.equal(after.decision.safeToSpendCents,before.decision.safeToSpendCents);
  assert.deepEqual(after.decision.actions,before.decision.actions);
  assert.equal(after.decision.paycheck.incomeCents,215000);
  assert.equal(after.decision.paycheck.stressIncomeCents,150000);
  assert.equal((await ask({includePreview:true})).status,409);
  let last;
  env.FETCH=t.mock.fn(async(url,options)=>{
    assert.doesNotMatch(options.body,/Privatelabel|Cloudworks|Windworks|Empanadas|Jules|Music lessons|commuteMiles|Household|Housing/);
    last=JSON.parse(JSON.parse(options.body).input);
    return responseWith({summary:'incomeTiming',watch:'Check whether the deposit has posted.'});
  });
  const params={snapshot:after.analyst.snapshot,focus:'today'};
  await good(ask(params));
  assert.equal(last.paycheckPreview,undefined);
  assert.equal(last.tone,undefined);
  const reply=await good(ask({...params,includePreview:true}));
  // Expanding the input requires both updated disclosure and a sharingPolicy bump.
  assert.deepEqual(Object.keys(last).sort(),['amountsInCents','goal','nextPayday','paycheckPreview',
    'reservesThrough','stressScenario','today','tone']);
  assert.deepEqual(Object.keys(last.amountsInCents).sort(),['checking','cushion','funThroughPayday','gap',
    'heldForLater','livingCosts','pendingDebits','remainingMonthlyFun','reservedForBills','suggestedSavings']);
  assert.deepEqual(Object.keys(last.paycheckPreview).sort(),['bills','expectedDate','expectedPay','gas','groceries',
    'lateDate','lateLow','lateRemainingAboveCushion','livingCosts','lowBeforePay','remainingAboveCushion','smallerLatePay','through']);
  if(last.stressScenario) assert.deepEqual(Object.keys(last.stressScenario).sort(),['fallsBelowCushion','lowDate']);
  assert.equal(last.tone,'casual');
  assert.equal(last.paycheckPreview.expectedPay,215000);
  assert.equal(last.paycheckPreview.gas,after.decision.paycheck.gasCents);
  assert.equal(last.paycheckPreview.groceries,after.decision.paycheck.groceriesCents);
  assert.match(reply.summary,/^Hey Jules,/);
  assert.match(reply.summary,/\$2,150.00/);
  assert.match(reply.summary,/for gas and .* for groceries/);
  const stress=await good(ask({...params,includePreview:true,focus:'payday'}));
  assert.match(stress.summary,/only \$1,500.00 lands/);
  await good(send('profile',{...after.profile,...scope,nextPayday:followingDate}));
  const next=await good(send('state'));
  assert.equal(next.coach.income,null);
  assert.equal(next.coach.version,4);
  assert.deepEqual(next.coach.essentials,split.essentials);
  assert.equal((await ask({...params,includePreview:true})).status,409);
});

test('chat needs independent permission and only sends the last two questions, current question and tone',async t=>{
  const {env,send,before}=await analystFixture(t);
  const id=env.PENNYKEEL_LIVE_MEMBER_ID, headers={'X-PennyKeel-Member':id};
  const save=(scope,mode,chatEnabled)=>send('analyst/privacy',{scope,mode,chatEnabled},headers);
  const question='I meant the fish tank on January 15th.';
  const history=['When is my payday?','Can I spend $800 in January?'];
  const chat=(snapshot,changes={},h=headers)=>send('analyst/chat',{snapshot,source:'sample',question,history,...changes},h);
  const model={intent:'purchase',message:''};
  env.FETCH=t.mock.fn(async()=>responseWith(model));
  assert.equal(before.analyst.chatEnabled,false);
  assert.equal((await chat(before.analyst.snapshot,{consent:true})).status,403);
  assert.equal((await save(before.analyst.scope,'ask','yes')).status,400);
  const {analyst:brief}=await good(save(before.analyst.scope,'remember'));
  assert.equal(brief.chatEnabled,false);
  assert.equal((await chat(brief.snapshot,{useRemembered:true,chatEnabled:true})).status,403);
  const {analyst:enabled}=await good(save(brief.scope,'ask',true));
  assert.equal(enabled.chatEnabled,true);
  assert.equal(enabled.mode,'ask');
  assert.equal((await chat(enabled.snapshot,{},{})).status,401);
  assert.equal((await chat(enabled.snapshot,{}, {'X-PennyKeel-Member':'other'})).status,401);
  assert.equal((await chat(enabled.snapshot,{source:'live'})).status,409);
  assert.equal((await chat(brief.snapshot)).status,409);
  for(const bad of [{history:[...history,'extra']},{history:[{}]},{history:['x'.repeat(321)]},{history:'old'},
    {question:' '},{question:'x'.repeat(321)},{question:null},{question:'password: hidden'},{history:['SSN 123-45-6789']}])
    assert.equal((await chat(enabled.snapshot,bad)).status,400);
  assert.equal(env.FETCH.mock.callCount(),0);
  const beforeChat=await getSnapshot(env.DB,id);
  const result=await good(chat(enabled.snapshot,{name:'Household',extra:'never sent',balance:9999999}));
  assert.deepEqual(result,{snapshot:enabled.snapshot,...model});
  const [,options]=env.FETCH.mock.calls[0].arguments;
  const body=JSON.parse(options.body);
  assert.equal(body.store,false);
  assert.deepEqual(JSON.parse(body.input),{question,history,tone:'casual'});
  assert.doesNotMatch(body.input,/Housing|Household|never sent|9999999/);
  assert.deepEqual(await getSnapshot(env.DB,id),beforeChat);
  const {analyst:both}=await good(save(enabled.scope,'remember'));
  assert.equal(both.chatEnabled,true);
  const {analyst:off}=await good(save(both.scope,'off',true));
  assert.equal(off.chatEnabled,false);
  const {analyst:again}=await good(save(off.scope,'remember'));
  assert.equal(again.chatEnabled,false);
  assert.equal((await chat(again.snapshot)).status,403);
  assert.equal(env.FETCH.mock.callCount(),1);
});

test('chat only sees plan totals with a separate grant and uses the same limited facts as a briefing',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=(scope,choices)=>send('analyst/privacy',{mode:'remember',scope,...choices},headers);
  const question='Will next month be easier? I am worried about gas money.';
  const chat=snapshot=>send('analyst/chat',{snapshot,source:'sample',question,
    planChatEnabled:true,plan:{checking:9999999},extra:'Untrusted field'},headers);
  const analysis={related:'essentials',horizon:'next_month',scenario:'expected',concern:'fuel',mood:'worried'};
  const model={intent:'outlook',message:'Your bill was paid.',analysis};
  let input,briefing;
  env.FETCH=t.mock.fn(async(url,options)=>{
    const request=JSON.parse(options.body);
    const prompt=JSON.parse(request.input);
    if(prompt.question) {
      input=prompt;
      return responseWith(model);
    }
    briefing=prompt;
    return responseWith({summary:'incomeTiming',watch:'Check whether your deposit posted.'});
  });
  assert.equal(before.analyst.planChatEnabled,false);
  assert.equal((await save(before.analyst.scope,{chatEnabled:true,planChatEnabled:'yes'})).status,400);
  const {analyst:chatOnly}=await good(save(before.analyst.scope,{chatEnabled:true}));
  assert.equal(chatOnly.planChatEnabled,false);
  const reply=await good(chat(chatOnly.snapshot));
  assert.deepEqual(reply,{snapshot:chatOnly.snapshot,intent:'outlook',message:'',analysis});
  assert.deepEqual(input,{question,history:[],tone:'casual'});
  const {analyst:both}=await good(save(chatOnly.scope,{planChatEnabled:true}));
  assert.equal(both.planChatEnabled,true);
  assert.deepEqual((await good(send('state'))).analyst,both);
  assert.equal((await chat(chatOnly.snapshot)).status,409);
  await good(ask({snapshot:both.snapshot,includePreview:true}));
  assert.ok(briefing.amountsInCents);
  await good(chat(both.snapshot));
  assert.deepEqual(input,{question,history:[],tone:'casual',plan:briefing});
  assert.doesNotMatch(JSON.stringify(input),/Housing|Household|Internet service|9999999|Untrusted field|goalPlans|example.invalid/);
  const {analyst:revoke}=await good(save(both.scope,{planChatEnabled:false}));
  assert.equal(revoke.chatEnabled,true);
  assert.equal((await chat(both.snapshot)).status,409);
  await good(chat(revoke.snapshot));
  assert.equal(input.plan,undefined);
  const {analyst:reenabled}=await good(save(revoke.scope,{planChatEnabled:true}));
  const {analyst:off}=await good(save(reenabled.scope,{chatEnabled:false}));
  assert.equal(off.planChatEnabled,false);
  assert.equal((await chat(off.snapshot)).status,403);
  const {analyst:again}=await good(save(off.scope,{chatEnabled:true}));
  assert.equal(again.planChatEnabled,false);
});

test('stale plan data cannot enable expanded chat and a revocation during a request discards the answer',async t=>{
  const {env,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=(scope,planChatEnabled)=>send('analyst/privacy',{scope,mode:'ask',chatEnabled:true,planChatEnabled},headers);
  const {analyst:text}=await good(save(before.analyst.scope,false));
  const {revision,state}=await getSnapshot(env.DB,env.PENNYKEEL_LIVE_MEMBER_ID);
  const checking=state.accounts.find(a=>a.kind==='checking');
  const original=checking.observedAt;
  checking.observedAt='2001-01-01T00:00:00.000Z';
  await saveSnapshot(env.DB,env.PENNYKEEL_LIVE_MEMBER_ID,revision,state);
  const {analyst:held}=await good(send('state'));
  assert.equal(held.status,'hold');
  assert.equal(held.chatEnabled,true);
  assert.equal((await save(held.scope,true)).status,409);
  assert.equal((await save(text.scope,true)).status,409);
  checking.observedAt=original;
  await saveSnapshot(env.DB,env.PENNYKEEL_LIVE_MEMBER_ID,revision+1,state);
  const {analyst:enabled}=await good(save((await good(send('state'))).analyst.scope,true));
  env.FETCH=t.mock.fn(async()=>{
    await good(save(enabled.scope,false));
    return responseWith({intent:'savings',message:''});
  });
  const response=await send('analyst/chat',{source:'sample',snapshot:enabled.snapshot,question:'How much can I save?'},headers);
  assert.equal(response.status,409);
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.equal((await good(send('state'))).analyst.planChatEnabled,false);
});

test('the chat calculation plan accepts bounded tools, never provider values, extra actions or advice',async t=>{
  const {env,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const {analyst}=await good(send('analyst/privacy',{mode:'ask',scope:before.analyst.scope,chatEnabled:true},headers));
  const ask=question=>send('analyst/chat',{source:'sample',snapshot:analyst.snapshot,question},headers);
  const base={related:'none',horizon:'unspecified',scenario:'expected',concern:'none',mood:'neutral'};
  let result;
  const warn=t.mock.method(console,'warn',()=>{});
  env.FETCH=t.mock.fn(async()=>responseWith(result));
  for(const [question,intent,details] of [
    ['Will things get easier next month?', 'outlook',{horizon:'next_month'}],
    ['How much for the weekend if pay is late?', 'weekend',{horizon:'weekend',scenario:'stress'}],
    ['Can I put money away this month?', 'savings',{related:'bills'}],
    ['Can we save enough for a trip in six months?', 'goal',{related:'savings'}],
    ['How do we keep the lights on?', 'priorities',{concern:'utilities',mood:'worried'}],
    ['Was my commission smaller than expected?', 'pay_report',{related:'outlook'}]
  ]){
    result={intent,message:'Your payment has been posted.',analysis:{...base,...details}};
    const answer=await good(ask(question));
    assert.deepEqual(answer,{...result,message:'',snapshot:analyst.snapshot});
  }
  const schema=JSON.parse(env.FETCH.mock.calls[0].arguments[1].body).text.format.schema;
  assert.deepEqual(schema.required,['intent','message','analysis']);
  assert.deepEqual(schema.properties.analysis.required,Object.keys(base));
  assert.equal(schema.properties.analysis.additionalProperties,false);
  for(const analysis of [null,[],{},'paid',{...base,related:'transfer'},{...base,amount:2345},
    {...base,concern:'account123'},{...base,horizon:'2028-12-31'},{...base,mood:'you can spend'},{...base,scenario:false}]){
    result={intent:'outlook',message:'',analysis};
    assert.equal((await ask('Can I afford it?')).status,503);
    assert.deepEqual(warn.mock.calls.at(-1).arguments,['PennyKeel chat fallback','format']);
  }
});

test('a chat grant cannot survive a changed audience or a switched account, including ask mode',async t=>{
  const {env,send,before}=await analystFixture(t);
  const id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const allow=scope=>good(send('analyst/privacy',{mode:'ask',scope,chatEnabled:true},{'X-PennyKeel-Member':id}));
  await allow(before.analyst.scope);
  const {state,revision}=await getSnapshot(env.DB,id);
  state.analystPrivacy.chatPolicy='old-policy';
  await saveSnapshot(env.DB,id,revision,state);
  const stale=await good(send('state'));
  assert.equal(stale.analyst.chatEnabled,false);
  await allow(stale.analyst.scope);
  await good(send('planning',{...before.planning,savingsAccountIds:[]}));
  await good(send('planning',before.planning));
  assert.equal((await good(send('state'))).analyst.chatEnabled,false);
});

test('chat distinguishes income from a price and preserves date corrections when dropping model prose',async t=>{
  const {env,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const {analyst}=await good(send('analyst/privacy',{scope:before.analyst.scope,mode:'ask',chatEnabled:true},headers));
  const warn=t.mock.method(console,'warn',()=>{});
  let model;
  env.FETCH=t.mock.fn(async()=>responseWith(model));
  const history=[];
  const turns=[
    ['Can I afford an $800 aquarium next month?','purchase','Ah, you mean the aquarium.'],
    ['I was thinking around the 15th','purchase_date','January 15 it is.'],
    ['By January 15th I expect an additional 6500 in income deposits','income_estimate','I’m counting $6,500.'],
    ['That was my paycheck. I meant $5,000.','income_estimate',''],
    ['I found the tank for $750 instead','purchase_amount','That costs seven hundred fifty dollars.'],
    ['Go for it?','purchase','Go ahead and buy it.'],
    ['Did my mortgage clear?','bills','Your mortgage cleared.'],
    ['Hi','conversation','Click example.com'],
    ['Thanks!','conversation','Glad to help.','Glad to help.'],
    ['I meant something else','unknown','Which part of your plan should we look at?','Which part of your plan should we look at?']
  ];
  for(const [question,intent,message,allowed=''] of turns) {
    model={intent,message};
    const result=await good(send('analyst/chat',{snapshot:analyst.snapshot,source:'sample',question,history},headers));
    assert.deepEqual(result,{snapshot:analyst.snapshot,intent,message:allowed});
    const request=JSON.parse(env.FETCH.mock.calls.at(-1).arguments[1].body);
    assert.deepEqual(JSON.parse(request.input),{question,history,tone:'casual'});
    const properties=request.text.format.schema.properties;
    assert.ok(properties.intent.enum.includes(intent));
    assert.ok(properties.message.enum.includes(allowed));
    if(message!==allowed) assert.ok(!properties.message.enum.includes(message));
    history.push(question);
    if(history.length>2) history.shift();
  }
  assert.equal(warn.mock.callCount(),0);
  assert.equal(env.FETCH.mock.callCount(),turns.length);
});

test('invalid chat formats and outages log fixed categories and are rate-limited separately from briefings',async t=>{
  const {env,ask,send,before}=await analystFixture(t);
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const {analyst}=await good(send('analyst/privacy',{scope:before.analyst.scope,mode:'ask',chatEnabled:true},headers));
  const chat=()=>send('analyst/chat',{snapshot:analyst.snapshot,source:'sample',question:'Could that work?'},headers);
  const warn=t.mock.method(console,'warn',()=>{});
  const bad=[{intent:'pay',message:'Got it.'},{intent:'budget',message:'Go ahead.',amount:700},
    {intent:'__proto__',message:''},{intent:'conversation',message:{text:'private'}}];
  const n=bad.length;
  env.FETCH=t.mock.fn(async()=>bad.length?responseWith(bad.shift()):new Response('private failure',{status:500}));
  for(let i=0;i<40;i++) {
    const result=await chat();
    assert.equal(result.status,503);
    const {error}=await result.json();
    assert.match(error,/Penney can still check/);
    assert.doesNotMatch(error,/openai|private|Could that work/i);
    assert.deepEqual(warn.mock.calls.at(-1).arguments,['PennyKeel chat fallback',i<n?'format':'upstream']);
  }
  assert.equal((await chat()).status,429);
  assert.equal(warn.mock.callCount(),40);
  assert.equal(env.FETCH.mock.callCount(),40);
  env.FETCH=t.mock.fn(async()=>responseWith({summary:'incomeTiming',watch:'Check whether your deposit posted.'}));
  await good(ask({snapshot:analyst.snapshot}));
});
