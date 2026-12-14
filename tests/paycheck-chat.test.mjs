import test from 'node:test';
import assert from 'node:assert/strict';
import {answerPenney,askPenney,clearPenney,penneyPage,submitQuestion,recheckAfterPay} from '../public/penney.mjs';

const nextPayday='2026-12-15', now='2026-12-14T12:00:00Z';
const purchase='Can I spend $500 on a fish tank January 15?';
function household(saved=false) {
  const source='live', asOf=now, providerUpdatedAt=now;
  const state={planning:{source,confirmed:true,primaryAccountId:'cash'},profile:{nextPayday},coach:{}};
  const bank={source,asOf,connected:true,providerUpdatedAt,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'cash',newIds:[],sources:[]},matches:[]};
  const days=Array.from({length:90},(_,i)=>({date:new Date(Date.UTC(2026,11,14+i)).toISOString().slice(0,10),
    billsCents:0,essentialsCents:1000}));
  const plan={source,asOf,observedAt:now,providerUpdatedAt,transactionsSyncedAt:now,status:'ready',periodEnd:nextPayday,
    availableCents:100000,cushionCents:50000,safeToSpendCents:0,
    forecast:{days,nextPayday,openingCents:100000,cushionCents:50000,delayDays:3,manualPay:true}};
  if(saved)plan.paycheck={source:'manual',date:nextPayday,followingDate:'2026-12-31',incomeCents:196025};
  return {state,bank,plan,source,bills:[]};
}

test('payday references keep the purchase and invite review when only the date is saved',()=>{
  const c=household();
  const start=askPenney(purchase,c);
  assert.match(start.text,/fish tank.*Jan 15.*amount is missing.*Dec 15/);
  for(const q of ['I already input it','I already input my expected paycheck for December 15th',
    'What’s my paycheck on December 15?', 'I already put in what I expect to make on 12/15']) {
    const reply=askPenney(q,c);
    assert.equal(reply.context.date,'2027-01-15');
    assert.equal(reply.context.amount,50000);
    assert.match(reply.text,/Dec 15.*no take-home amount.*fish tank on Jan 15.*Income/);
    assert.equal(reply.editPay,true);
  }
  const trial=askPenney('$1,900.50',c);
  assert.equal(trial.projection.testPay,190050);
  assert.equal(trial.projection.date,'2027-01-15');
  assert.match(trial.text,/chat estimate.*\$1,900.50 on Dec 15 only/);
  assert.match(penneyPage(c),/data-estimate="190050">Review pay estimate/);
  const corrected=askPenney('My next paycheck on the 15th is $2,100',c);
  assert.equal(corrected.context.testPayday,nextPayday);
  assert.equal(corrected.projection.date,'2027-01-15');
  assert.match(corrected.text,/\$2,100.00 on Dec 15 only/);
});

test('a dated lookup quotes only the current saved check, never the receipt or an unchecked entry',async()=>{
  const c=household(true);
  c.state.paydayReport={status:'confirmed',expectedCents:456700,postedCents:467800};
  c.state.analyst={snapshot:'active'};
  c.askAI=async()=>({snapshot:'active',intent:'purchase_date'});
  const ask=q=>submitQuestion(q,()=>c);
  await ask(purchase);
  const reply=await ask('What’s my paycheck on December 15?');
  assert.match(reply.text,/saved take-home estimate.*\$1,960.25 on Dec 15/);
  assert.equal(reply.context.date,'2027-01-15');
  assert.equal((await ask('Show the math')).parts[1][1],196025);
  delete c.plan.paycheck;
  c.state.coach.income={date:nextPayday,baseCents:381000};
  const unchecked=answerPenney('What is my December 15 paycheck?',c);
  assert.match(unchecked.text,/income entry.*Review/);
  assert.doesNotMatch(unchecked.text,/\$/);
  delete c.state.coach.income;
  assert.match(answerPenney('What is my December 15 paycheck?',c).text,/no take-home amount/);
});

test('a one-check trial follows a new purchase through month clarification without changing the plan',()=>{
  const c=household(), before=structuredClone(c);
  const reply=askPenney('My next paycheck is $1,980 on December 15.',c);
  assert.match(reply.text,/test \$1,980.00 once on Dec 15.*chat/);
  assert.equal(reply.context.testPayday,nextPayday);
  assert.match(penneyPage(c),/data-estimate="198000">Review pay estimate/);
  assert.match(askPenney(purchase,c).text,/fish tank.*chat estimate.*\$1,980.00 on Dec 15 only/);
  assert.match(askPenney('Can I spend $200 on a sofa next month?',c).text,/Which day in January.*sofa/);
  const second=askPenney('The 18th',c);
  assert.equal(second.projection.amount,20000);
  assert.equal(second.projection.testPay,198000);
  assert.equal(second.projection.date,'2027-01-18');
  assert.equal(askPenney('Show the math',c).parts[1][1],198000);
  assert.deepEqual(c,before);
  clearPenney();
  assert.equal(askPenney(purchase,c).projection.testPay,undefined);
});

test('a deposit total, another payday, or posted money cannot become a next-check trial',()=>{
  for(const q of ['I expect $3,000 by December 15','My paycheck is $3,000 on December 18',
      'My paycheck already posted for $3,000 on December 14','My gross paycheck is $3,000 on December 15']) {
    const c=household();
    assert.equal(askPenney(q,c).context?.testPayday,undefined);
    assert.equal(askPenney(purchase,c).projection.testPay,undefined);
  }
  const c=household();
  askPenney(purchase,c);
  const received=askPenney('My $3000 paycheck already hit December 14',c);
  assert.equal(received.view,'payday');
  assert.equal(received.context.date,'2027-01-15');
  assert.equal(received.context.testPay,undefined);
  const total=askPenney('I expect $3000 by December 15',c);
  assert.equal(total.projection.testPayDate,nextPayday);
  assert.equal(total.context.testPayday,undefined);
  assert.ok(!total.editPay);
  assert.equal(askPenney('Can I spend $200 for a desk January 20?',c).projection.testPay,undefined);
});

test('a changed plan, new payroll, and holds block reuse of one-time trials',()=>{
  const c=household();
  askPenney('I expect $2,345 on December 15',c);
  c.plan=structuredClone(c.plan);
  assert.equal(askPenney(purchase,c).projection.testPay,undefined);
  for(const change of [x=>x.waiting=true,x=>x.plan.paycheckHold='Review deposits first.',
    x=>x.bank.payday.newIds=['new'],x=>x.plan.paydayReview=true,x=>x.plan.forecast.confirmPayday=true]) {
    const x=household(true);
    change(x);
    for(const question of ['What is my paycheck on December 15?', 'My next paycheck is $1800 on December 15']) {
      const reply=answerPenney(question,x);
      assert.doesNotMatch(reply.text,/\$/);
      assert.ok(!reply.editPay && !reply.projection);
    }
  }
});

test('a shortfall after the following payday is conditional on the one known check',()=>{
  const c=household(true);
  c.plan.forecast.days[25].billsCents=200000;
  const result=askPenney(purchase,c);
  assert.match(result.text,/one estimated check.*below your cushion.*saved estimate.*\$1,960.25 on Dec 15 only.*Dec 31 or later checks.*total deposits.*Jan 15/);
  assert.doesNotMatch(result.text,/I’d wait|can’t afford|take home on Dec 15/);
  assert.equal(result.parts[0][1],100000+196025-200000-50000-49000);
  const bare=answerPenney('About $4500',c,result.context);
  assert.equal(bare.projection.testPayDate,'2027-01-15');
  assert.equal(bare.projection.amount,50000);
  const revised=askPenney('I expect $4500 by January 14',c);
  assert.match(revised.text,/\$4,500.00 in total deposits by Jan 14/);
  assert.doesNotMatch(revised.text,/Dec 15|Dec 31|one estimated check/);
  assert.equal(askPenney('Show the math',c).parts[1][1],450000);
});

test('saving from a pending purchase reruns it locally with only the newly validated check',()=>{
  const before={...household(),key:'household A'};
  askPenney('Can I afford to spend $500 on a fish tank next month?',before);
  askPenney('18th',before);
  const resume=recheckAfterPay(before);
  const after={...household(true),key:before.key,askAI:()=>assert.fail('automatic sharing')};
  assert.equal(resume({...after,key:'household B'}),undefined);
  assert.equal(resume({...after,waiting:true}),undefined);
  assert.equal(resume({...after,plan:{...after.plan,paycheckHold:'Review a deposit.'}}),undefined);
  const result=resume(after);
  assert.match(result.text,/fish tank.*Jan 18.*1,960\.25.*Dec 15/);
  assert.equal(result.projection.amount,50000);
  assert.equal(result.projection.date,'2027-01-18');
  assert.equal(resume(after),undefined);
  assert.doesNotMatch(penneyPage(after),/pn-you|amount is missing/);
  assert.equal(askPenney('Show the math',after).parts[1][1],196025);
  clearPenney();
});
