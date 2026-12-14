import assert from 'node:assert/strict';
import test from 'node:test';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';
import {billKey,creditSummary} from '../public/credit-plan.mjs';

const today='2026-12-10',origin='https://example.test';
async function fixture(t) {
  t.mock.timers.enable({apis:['Date'],now:Date.parse(today+'T18:00:00Z')});
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  let memberId,cookie='';
  async function send(path,body,expected=200,member=memberId) {
    const response=await api(new Request(origin+'/api/'+path,{
      method:body?'POST':'GET',body:JSON.stringify(body),
      headers:{origin,cookie,'content-type':'application/json',...(member?{'x-pennykeel-member':member}:{})}
    }),env);
    const data=await response.json();
    assert.equal(response.status,expected,path+' '+(data.error||''));
    if(data.user) {
      memberId=data.user.id;
      cookie=response.headers.get('set-cookie').split(';')[0];
    }
    return data;
  }
  const read=()=>send('state?include=workspace');
  await send('auth/signup',{email:'bill-test@example.test',password:'temporary example passphrase'});
  await send('profile',{name:'Sample',timeZone:'America/New_York',horizonDays:14,
    essentialsCents:25000,cushionCents:50000,goal:'balanced'});
  const {planning}=await send('connect',{scenario:'steady',consent:true});
  const checking=planning.primaryAccountId;
  const change=(version,fields)=>send('credit-plan',{source:'sample',checking,version,...fields});
  await change(0,{action:'score',id:'',date:today,model:'fico9',bureau:'experian',value:639});
  const common={action:'collection',id:'',date:today,kind:'third',reported:'yes',
    status:'verified',written:true,confirmed:true};
  // The cheaper entry is already excluded by this model. The written payoff
  // of the higher-ranked entry is less than the balance on the report.
  await change(1,{...common,label:'Harbor Agency',originalCents:8500,balanceCents:8500,payoffCents:6900});
  await change(2,{...common,label:'Maple Agency',originalCents:29500,balanceCents:27300,payoffCents:16000});
  const initial=await read();
  assert.equal(initial.decision.status,'ready');
  const [lower,first]=initial.ledger.collections;
  const draft=row=>({label:row.label,amountCents:row.payoffCents,creditAccountId:billKey(row.id),
    creditVersion:initial.ledger.version,bankSource:'sample',bankAccountId:checking,verified:true,
    status:'open',reflected:false,priority:'normal',dueDate:'2026-12-12'});
  return {send,read,change,initial,lower,first,draft};
}

test('only the first verified payoff can become a single bill, and clearing the tracker keeps that reserve',async t=>{
  const {send,read,change,initial,lower,first,draft}=await fixture(t);
  const bill=draft(first);
  await send('bills',draft(lower),409);
  await send('bills',{...bill,amountCents:first.balanceCents},409);
  await send('bills',{...bill,recurrence:'monthly',amountMode:'fixed'},409);
  await send('bills',bill);
  // Renaming or rescheduling the duplicate must not bypass the link check.
  await send('bills',{...bill,label:'Other nickname',dueDate:'2026-12-13'},409);
  const saved=await read();
  const linked=saved.bills.filter(b=>b.creditAccountId===bill.creditAccountId);
  assert.equal(linked.length,1);
  assert.equal(linked[0].amountCents,first.payoffCents);
  assert.equal(saved.decision.billsReservedCents,initial.decision.billsReservedCents+first.payoffCents);
  assert.equal(saved.decision.availableCents,initial.decision.availableCents);
  const plan=creditSummary(saved.ledger,today,{bills:saved.bills});
  assert.deepEqual(plan.ranked.map(row=>row.id),[lower.id]);
  assert.equal(plan.review[0].billId,linked[0].id);
  await change(saved.ledger.version,{action:'clear',confirmed:true});
  await send('bills',draft(lower),409);
  const cleared=await read();
  assert.equal(cleared.ledger.collections.length,0);
  assert.deepEqual(cleared.bills,saved.bills);
  assert.equal(cleared.decision.billsReservedCents,saved.decision.billsReservedCents);
});

test('an open payoff draft cannot survive a stale version, a dispute or a removed credit record',async t=>{
  const {send,read,change,initial,first,draft}=await fixture(t);
  const bill=draft(first);
  await change(bill.creditVersion,{action:'pace',monthlyCents:10000});
  await send('bills',bill,409);
  const version=(await read()).ledger.version;
  await change(version,{action:'collection',id:first.id,label:first.label,date:today,status:'disputed',
    kind:'third',reported:'yes',balanceCents:first.balanceCents,originalCents:first.originalCents,
    payoffCents:first.payoffCents,written:false});
  const disputed=await read();
  await send('bills',{...bill,creditVersion:disputed.ledger.version},409);
  await change(disputed.ledger.version,{action:'remove',group:'collections',id:first.id,confirmed:true});
  await send('bills',{...bill,creditVersion:(await read()).ledger.version},409);
  assert.deepEqual((await read()).bills,initial.bills);
});

test('an optional payoff cannot displace protected cash even on a ready plan',async t=>{
  const {send,read,first,initial,draft,change}=await fixture(t);
  const amount=initial.decision.availableCents+1;
  const update={action:'collection',id:first.id,label:first.label,date:today,kind:'third',reported:'yes',
    originalCents:amount,balanceCents:amount,payoffCents:amount,written:true,confirmed:true,status:'verified'};
  await change(initial.ledger.version,update);
  const current=await read();
  assert.equal(current.decision.status,'ready');
  await send('bills',{...draft(update),creditVersion:current.ledger.version},409);
  assert.deepEqual((await read()).bills,initial.bills);
});

test('a collection bill remains bound to the signing member, source and selected checking account',async t=>{
  const {send,read,first,draft,initial}=await fixture(t);
  const bill=draft(first);
  const savings=initial.planning.savingsAccountIds[0];
  await send('bills',bill,401,crypto.randomUUID());
  await send('bills',{...bill,bankSource:'plaid'},409);
  await send('bills',{...bill,bankAccountId:savings},409);
  const ordinary=initial.bills[0];
  await send('bills',{...ordinary,expected:ordinary,creditAccountId:bill.creditAccountId},409);
  await send('bills',bill);
  const linked=(await read()).bills.find(b=>b.creditAccountId===bill.creditAccountId);
  await send('bills',{...linked,expected:linked,bankAccountId:savings},409);
  await send('bills',{...linked,expected:linked,creditAccountId:'other'},409);
  // Legitimate deletion still works and reopens an otherwise eligible payoff.
  await send('bills',{id:linked.id,remove:true,expected:linked});
  assert.deepEqual((await read()).bills,initial.bills);
  await send('disconnect',{});
  await send('bills',bill,409);
  const after=await read();
  assert.equal(after.ledger,undefined);
  assert.deepEqual(after.bills,initial.bills);
});
