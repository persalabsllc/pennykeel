import assert from 'node:assert/strict';
import test from 'node:test';
import {alertCandidates} from '../src/alert-rules.mjs';
import {buildAdvice} from '../src/advisory.mjs';
import {describe} from '../src/transactions.mjs';

// March 14 is the spring DST transition. The household is still on March 13.
const now='2027-03-14T04:30:00Z';
const today='2027-03-13';
const old='2027-03-14T04:14:00Z';
const accountId='checking-id';
const bill={id:'water-id',label:'Water',dueDate:'2027-03-16',amountCents:12345,bankSource:'live',
  bankAccountId:accountId,priority:'essential',status:'open',verified:true,reflected:false};
const payment={id:'debit-id',date:today,accountId,merchant:'Water',pending:false,amountCents:12345};
const wage={id:'pay-id',date:today,accountId,merchant:'Example Employer PAYROLL 1234567',pending:false,
  category:'Income salary',amountCents:-200000};
async function fixture({rows=[],ids=[],bills=[],balance=400000,observedAt=now,asOf=now,provider=now,
  status='HISTORICAL_UPDATE_COMPLETE',source='live',payday='2027-03-31'}={}) {
  const state={profile:{timeZone:'America/New_York',nextPayday:payday,horizonDays:14,cushionCents:25000,
    essentialsCents:14000,goal:'balanced'},bills,planning:{source,primaryAccountId:accountId,confirmed:true}};
  const accounts=[{id:accountId,kind:'checking',observedAt,availableCents:balance}];
  const feed=describe({rows,paydayIds:ids,meta:{as_of:asOf,provider_updated_at:provider,history_status:status}},
    state,source,{checking:accountId,accountIds:new Set([accountId,'save'])},now);
  return {state,plan:await buildAdvice({state,accounts,feed,now}),feed,now};
}
const alerts=async (settings,kind)=>alertCandidates(await fixture(settings)).filter(a=>!kind||a.kind===kind);

test('pay alerts require new, posted checking payroll with no reversals and never expose a payer or ID in the copy',async()=>{
  const options={ids:[wage.id,wage.id],rows:[wage]};
  const events=await alerts(options);
  assert.equal(events.length,1);
  const [{kind,detail,title,view,key}]=events;
  assert.equal(kind,'payday');
  assert.equal(view,'payday');
  assert.match(detail,/payroll deposit on Mar 13/);
  assert.doesNotMatch(title+detail,/example|employer|1234567|pay-id|checking-id|[$]/i);
  assert.equal((await alerts({...options,observedAt:old}))[0].key,key);
  assert.equal((await alerts({rows:[wage]},'payday')).length,0);
  for(const rows of [[{...wage,pending:true}],[{...wage,accountId:'save'}],[{...wage,transfer:true}],
    [{...wage,date:'2027-03-03'}],[wage,{...payment,reversalOf:wage.id,amountCents:200000}]]) {
    assert.deepEqual(await alerts({...options,rows},'payday'),[]);
  }
});

test('due reminders use household calendar dates and avoid pending, submitted, returned or questionable payments',async()=>{
  const options={bills:[bill]};
  const [due]=await alerts(options,'due');
  assert.equal(due.title,'Bill due on Mar 16');
  assert.match(due.detail,/Water.*123\.45/);
  assert.equal(due.view,'bills');
  const [tomorrow]=await alerts({bills:[{...bill,dueDate:'2027-03-14'}]},'due');
  assert.equal(tomorrow.priority,'high');
  assert.equal(tomorrow.key,due.key);
  const [partial]=await alerts({...options,rows:[{...payment,amountCents:10000}]},'due');
  assert.match(partial.detail,/23\.45/);
  const [variable]=await alerts({bills:[{...bill,verified:false}]},'due');
  assert.doesNotMatch(variable.detail,/\$/);
  for(const patch of [{dueDate:'2027-03-17'},{dueDate:'2027-03-12'},{bankSource:'sample'},
    {bankAccountId:'save'},...['scheduled','paid','submitted','issued'].map(status=>({status}))]) {
    assert.deepEqual(await alerts({bills:[{...bill,...patch}]},'due'),[]);
  }
  for(const rows of [[{...payment,pending:true}],[{...payment,amountCents:13000}],
    [payment,{...payment,id:'return',merchant:'Water return',amountCents:-12345,reversalOf:payment.id}]]) {
    assert.deepEqual((await alerts({...options,rows})).filter(a=>['paid','due'].includes(a.kind)),[]);
  }
});

test('payment alerts need posted bank evidence in the selected account, not a manual status or a pending match',async()=>{
  const paid={...bill,status:'paid',reflected:true};
  const [event]=await alerts({bills:[paid],rows:[payment]},'paid');
  assert.match(event.detail,/Check with the biller/);
  assert.doesNotMatch(event.detail,/debit-id|water-id/);
  for(const rows of [[],[{...payment,pending:true}],[{...payment,amountCents:100}],
    [{...payment,accountId:'save'}],[{...payment,date:'2027-03-02'}]]) {
    assert.deepEqual(await alerts({bills:[paid],rows},'paid'),[]);
  }
});

test('a morning reminder can use verified activity under 24 hours old without allowing balance guidance',async()=>{
  const saved='2027-03-13T04:31:00Z';
  const options={asOf:saved,provider:saved,bills:[bill]};
  const due=await alerts(options);
  assert.deepEqual(due.map(a=>a.kind),['due']);
  assert.match(due[0].detail,/as of Mar 12, 11:31 PM/);
  const rows=[payment,wage].map(t=>({...t,date:'2027-03-12'}));
  assert.deepEqual((await alerts({...options,rows,ids:[wage.id]})).map(a=>a.kind),['payday','paid']);
  assert.deepEqual((await alerts({...options,balance:0})).map(a=>a.kind),['due']);
  const expired='2027-03-13T04:30:00Z';
  assert.deepEqual(await alerts({...options,asOf:expired,provider:expired,rows:[wage],ids:[wage.id]}),[]);
});

test('ordinary expiration or an incomplete import stays quiet. Only failed or delayed updates get connection warnings',async()=>{
  const settings={bills:[bill],rows:[wage],ids:[wage.id]};
  for(const changes of [{asOf:'2027-03-13T03:00:00Z'},{provider:null},{provider:'2027-03-14T04:33:00Z'},
    {status:'INITIAL_UPDATE_COMPLETE'},{status:'waiting'}]) {
    assert.deepEqual(await alerts({...settings,...changes}),[]);
  }
  const snapshot=await fixture(settings);
  snapshot.state.readFailed=true;
  assert.deepEqual(alertCandidates(snapshot).map(a=>a.kind),['connection']);
  const delayed=await alerts({...settings,provider:'2027-03-12T04:30:00Z'});
  assert.deepEqual(delayed.map(a=>a.kind),['connection']);
  assert.equal(delayed[0].view,'accounts');
  const repeated=await alerts({...settings,provider:'2027-03-12T04:30:00Z',asOf:old});
  assert.equal(delayed[0].key,repeated[0].key);
  snapshot.state.planning.primaryAccountId='changed';
  assert.deepEqual(alertCandidates(snapshot),[]);
  snapshot.state.planning.confirmed=false;
  assert.deepEqual(alertCandidates(snapshot),[]);
});

test('current plans report one funding gap or stress risk and suppress conflicting savings suggestions',async()=>{
  const short=await fixture({balance:0});
  const events=alertCandidates(short);
  assert.equal(events.length,1);
  assert.equal(events[0].kind,'shortfall');
  assert.equal(events[0].priority,'high');
  assert.match(events[0].detail,/Without another deposit.*cushion/);
  const funded=await fixture();
  assert.deepEqual(alertCandidates(funded).map(a=>a.kind),['savings']);
  funded.plan.stressLow={firstBreach:'2027-04-15'};
  const [risk]=alertCandidates(funded);
  assert.equal(risk.kind,'shortfall');
  assert.match(risk.detail,/If the next paycheck.*Apr 15/);
  for(const patch of [{paydayReview:true},{status:'hold'},{previewOnly:true},{creditHoldReasons:['review']},
    {observedAt:old}]) {
    assert.deepEqual(alertCandidates({...short,plan:{...short.plan,...patch}}),[]);
  }
  assert.deepEqual(await alerts({observedAt:old}),[]);
  assert.deepEqual(await alerts({payday:null}),[]);
});

test('the last fifth of a funded monthly allowance creates one stable event, even as the amount changes',async()=>{
  const snapshot=await fixture();
  function level(left) {
    const plan={...snapshot.plan,monthlyFunCents:10000,monthlyFunRemainingCents:left,monthlyFunSpentCents:10000-left};
    return alertCandidates({...snapshot,plan}).filter(a=>a.kind==='spending');
  }
  assert.deepEqual(level(2001),[]);
  const [warning]=level(2000), [depleted]=level(0);
  assert.match(warning.detail,/20\.00/);
  assert.equal(depleted.key,warning.key);
  assert.match(depleted.title,/used up/);
});
