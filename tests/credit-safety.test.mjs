import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {budgetParts} from '../public/plan-status.mjs';
import {creditPlanContext,creditStatus,handleCredit,reconcileCreditSnapshot} from '../src/credit.mjs';
import {openDatabase} from '../local/database.mjs';

const now='2026-12-15T02:00:00Z',today='2026-12-14'; // 9 p.m. in New York
const claim=(accountId,label,amountCents)=>({
  accountId,label,amountCents,verifiedAt:now,type:'collection',status:'verified'
});
const small=claim('a','Orchard Recovery',7900),large=claim('b','Bay Recovery',18000);
const bill={id:'bill',label:'Sample loan',bankAccountId:'checking',bankSource:'sample',verified:true,
  creditAccountId:'loan',status:'open',dueDate:today,priority:'essential',amountCents:1200};
const debit={id:'debit',accountId:'checking',merchant:small.label,date:today,amountCents:small.amountCents,pending:false};
function fixture(flags=[small],surplus=10000) {
  return {now,credit:{connected:true,mode:'demo',flags},
    state:{profile:{timeZone:'America/New_York',horizonDays:14,nextPayday:'2026-12-20',
      goal:'balanced',cushionCents:10000,essentialsCents:0},
      planning:{source:'sample',primaryAccountId:'checking',confirmed:true},bills:[]},
    accounts:[{id:'checking',kind:'checking',availableCents:10000+surplus,observedAt:now}],
    feed:{connected:true,transactions:[],matches:[]}};
}

test('the sample monitor selects one complete payoff by amount, then label and ID, independent of report order',async()=>{
  const alpha=claim('y','Apple Recovery',7900),other=claim('z','Apple Recovery',7900);
  for (const flags of [[large,small,other,alpha],[alpha,other,small,large]]) {
    const plan=await buildAdvice(fixture(flags));
    assert.equal(plan.debtCents,7900);
    assert.deepEqual(plan.creditFlags.filter(f=>f.suggestedCents).map(f=>f.accountId),['y']);
    assert.equal(budgetParts(plan).total,20000);
    assert.ok(flags.every(f=>f.suggestedCents===undefined));
  }
  const short=await buildAdvice(fixture([small],7899));
  assert.equal(short.debtCents,0);
  assert.equal(short.creditFlags[0].suggestedCents,0);
});

test('protected goals come first and a collection cannot use the same money',async()=>{
  for (const [surplus,expected] of [[10000,0],[15399,0],[15400,7900]]) {
    const c=fixture([large,small],surplus);
    c.state.goalPlans=[{source:'sample',checking:'checking',plan:{items:[
      {id:'repairs',savedCents:0,targetCents:7500,dueDate:today,
        budget:{start:today,rateCents:7500,initialCents:0}}
    ]}}];
    const p=await buildAdvice(c);
    assert.equal(p.debtCents,expected);
    assert.equal(p.goalFunding.protectedCents,7500);
    assert.equal(p.goalFunding.gapCents,0);
    assert.equal(budgetParts(p).total,10000+surplus);
  }
});

test('possible payments use household dates and survive a new verification',async()=>{
  for(const patch of [{amountCents:500},{date:'2026-12-12'},{pending:true,date:'2026-12-10',amountCents:400}]) {
    const c=fixture();
    c.feed.transactions.push({...debit,...patch});
    const p=await buildAdvice(c);
    assert.equal(p.creditFlags[0].status,'possible_payment');
    assert.equal(p.debtCents,0);
  }
  const c=fixture();
  c.feed.transactions.push({...debit,accountId:'savings'});
  assert.equal((await buildAdvice(c)).debtCents,small.amountCents);
});

test('an in-flight payment is reserved once, including during a dispute and after UTC midnight',async()=>{
  const sent={...small,status:'payment_sent',sentAt:now,sentAmountCents:7900,disputed:true};
  const c=fixture([sent]);
  assert.equal((await buildAdvice(c)).creditPaymentsReservedCents,7900);
  c.feed.transactions.push(debit);
  c.accounts[0].availableCents-=7900;
  const p=await buildAdvice(c);
  assert.equal(p.creditPaymentsReservedCents,0);
  assert.equal(p.debtCents,0);
  for(const patch of [{accountId:'savings'},{date:'2026-12-15'}]) {
    c.feed.transactions=[{...debit,...patch}];
    assert.equal((await buildAdvice(c)).creditPaymentsReservedCents,7900);
  }
});

test('a disputed or possibly paid collection suppresses its linked pay prompt while retaining the bill reserve',async()=>{
  for(const flag of [{...small,status:'disputed'},small]) {
    const c=fixture([flag]);
    c.state.bills=[{...bill,creditAccountId:small.accountId}];
    if(flag===small)c.feed.transactions.push(debit);
    const p=await buildAdvice(c);
    assert.equal(p.actions[0].decision,'verify');
    assert.equal(p.billsReservedCents,1200);
    assert.equal(p.debtCents,0);
  }
  const sent={...small,status:'payment_sent',sentAt:now,sentAmountCents:7900};
  const p=await buildAdvice(fixture([sent,claim('other',small.label,1000)]));
  assert.equal(p.creditFlags[1].status,'possible_payment');
  assert.equal(p.debtCents,0);
});

test('a current arrears report cannot be satisfied by stale, unconfirmed or unreserved statements',async()=>{
  const c=fixture([small,{type:'past_due',accountId:'loan',label:bill.label,reportedOn:'2026-12-13'}]);
  for(const patch of [{dueDate:'2025-01-01',status:'paid',reflected:true},{verified:false},
      {requiresReview:true},{dueDate:'2027-03-15'},{bankAccountId:'savings'}]) {
    c.state.bills=[{...bill,...patch}];
    const p=await buildAdvice(c);
    assert.equal(p.creditHoldReasons.length,1);
    assert.equal(p.debtCents,0);
  }
  c.state.bills=[bill];
  const p=await buildAdvice(c);
  assert.deepEqual(p.creditHoldReasons,[]);
  assert.equal(p.debtCents,7900);
  c.state.bills=[{...bill,dueDate:'2026-12-01'}];
  const payment={...debit,merchant:bill.label,amountCents:1200};
  c.feed.transactions=[payment];
  c.feed.matches=[{billId:bill.id,status:'matched',postedCents:1200,matches:[payment]}];
  assert.deepEqual((await buildAdvice(c)).creditHoldReasons,[]);
  payment.date='2026-12-02';
  assert.equal((await buildAdvice(c)).creditHoldReasons.length,1);
});

test('verification never transfers to a changed collector, even with the same ID and balance',()=>{
  const binding={memberId:'m',enrollmentId:'e'};
  const old={id:'claim',label:small.label,status:'collection',type:'collection',balanceCents:7900,reportedOn:today};
  const prior={accounts:[old],reportId:'before',reportTime:'2026-12-14T00:00:00Z',asOf:today,alerts:[],
    checks:{claim:{status:'verified',reportedBalance:7900,amountCents:7900,at:now}}};
  const updated={...binding,id:'after',issuedAt:now,asOf:today,accounts:[{...old,label:'Another agency'}]};
  assert.deepEqual(reconcileCreditSnapshot(prior,updated,binding,false,now).checks,{});
  prior.checks.claim={status:'payment_sent',sentAmountCents:7900,at:now};
  const next=reconcileCreditSnapshot(prior,updated,binding,false,now);
  assert.equal(next.checks.claim.label,small.label);
  assert.equal(next.checks.claim.sentAmountCents,7900);
});

test('the workspace can use one monitor snapshot for account details and the matching planning flags',async t=>{
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  await env.DB.prepare('INSERT INTO members VALUES (?, ?, ?, ?, ?)').bind('a','a@example.test','salt','hash',0).run();
  const post=async(action,data)=> (await handleCredit(new Request('https://local.test/api/credit/'+action,
    {method:'POST',body:JSON.stringify(data)}),env,'a')).json();
  await post('enroll',{mode:'demo',consent:true,alertsEnabled:true});
  const status=await post('demo-update',{});
  const at=new Date().toISOString();
  assert.deepEqual(await creditStatus(env,'a',at),status);
  const {flags,asOf,mode,connected}=status;
  assert.deepEqual(await creditPlanContext(env,'a',at),{flags,asOf,mode,connected});
  assert.equal(flags.find(f=>f.type==='past_due').reportedOn,asOf);
  assert.equal((await creditStatus(env,'b',at)).connected,false);
});
