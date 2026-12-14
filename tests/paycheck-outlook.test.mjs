import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';
import {outlookData,outlookPage} from '../public/outlook.mjs';
import {answerPenney} from '../public/penney.mjs';

const ui={usd:n=>'USD'+n,when:String,esc:String,action:(_,label)=>label,nav:(_,label)=>label};
const question='Will I be better off next month?';
async function household({saved=true,pending=false}={}) {
  const date='2026-12-15',today='2026-12-14',now=today+'T12:00:00Z',source='sample';
  const state={planning:{source,primaryAccountId:'cash',confirmed:true},bills:[],
    profile:{timeZone:'UTC',nextPayday:date,horizonDays:10,essentialsCents:10000,cushionCents:50000,goal:'balanced'},
    coach:{income:saved?{date,followingDate:'2026-12-31',baseCents:200000,commissionCents:30000,otherCents:10000,lowCents:90000}:null}};
  const bank={source,connected:true,matches:[],payday:{accountId:'cash',through:today,newIds:[],sources:[]},
    transactions:pending?[{id:'p',merchant:'Payroll',amountCents:-240000,pending:true,date:today,accountId:'cash'}]:[]};
  const accounts=[{id:'cash',kind:'checking',availableCents:70000,observedAt:now}];
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  plan.paycheck=paycheckPlan(plan,state,bank,reason=>{plan.paycheckHold=reason;});
  return {source,plan,state,bank,bills:[]};
}

test('a longer outlook counts the saved check once and distinguishes the unknown following check',async()=>{
  const c=await household(), before=structuredClone(c);
  const result=answerPenney(question,c);
  assert.match(result.text,/only your saved check of \$2,400\.00 on Dec 15.*amount for Dec 31/);
  assert.doesNotMatch(result.text,/\?|missing an income estimate/);
  assert.equal(result.editPay,false);
  assert.equal(answerPenney('Show the math',c,result.context).parts[1][1],240000);
  assert.match(answerPenney('What if pay is late?',c,result.context).text,/\$900\.00 on Dec 18/);
  assert.match(answerPenney('What if there are no deposits?',c,result.context).text,/left out every future deposit/);
  assert.doesNotMatch(answerPenney('Will I be better off by December 20?',c).text,/Dec 31|later paydays/);
  assert.match(outlookPage(c,ui),/Saved estimate · USD240000 on 2026-12-15.*only check included.*2026-12-31/);
  assert.deepEqual(c,before);
});

test('a possible match is a held estimate, never a missing estimate or another credit',async()=>{
  const c=await household({pending:true});
  assert.match(c.plan.paycheckHold,/deposit/);
  assert.deepEqual(outlookData(c).deposits,[]);
  const html=outlookPage(c,ui);
  assert.match(html,/estimate is on hold.*future pay/);
  assert.match(html,/Check deposits/);
  assert.doesNotMatch(html,/No income estimate|Add income estimate|USD240000|data-ol-test/);
  const prior={outlook:{through:'2027-01-14',estimate:{date:'2026-12-15',cents:240000}}};
  for(const answer of [answerPenney(question,c),answerPenney('Show the math',c,prior),
    answerPenney('I expect $6000 by January 12',c,prior)]) {
    assert.equal(answer.view,'payday');
    assert.ok(answer.text.includes(c.plan.paycheckHold));
    assert.doesNotMatch(answer.text,/\?|\$|missing an income estimate/);
    assert.ok(!answer.editPay && !answer.projection && !answer.parts);
  }
});

test('a stale balance, different account or early payroll prevents projecting a saved or trial check',async()=>{
  const c=await household(),prior=answerPenney(question,c).context;
  for(const change of [x=>x.plan.observedAt='2026-12-14T11:30:00Z',x=>x.bank.payday.accountId='other',
    x=>x.plan.forecast.confirmPayday=true,x=>x.bank.payday.newIds=['new'],
    x=>x.plan.forecast.pattern={lastDate:'2026-12-14',cadence:'weekly',amountCents:310000}]) {
    const copy=structuredClone(c);
    change(copy);
    assert.equal(outlookData(copy),null);
    const result=answerPenney('I expect $6000 by January 12',copy,prior);
    assert.ok(!result.editPay && !result.projection && !result.parts);
    assert.doesNotMatch(result.text,/\$/);
  }
});

test('a by-date total replaces the saved estimate in this trial only, even on payday',async()=>{
  const c=await household(),before=structuredClone(c),prior=answerPenney(question,c).context;
  for(const date of ['December 15','January 12']) {
    const result=answerPenney('I expect $3000 by '+date,c,prior);
    assert.match(result.text,/\$3,000\.00 once.*replacing projected pay/);
    assert.equal(result.editPay,false);
    assert.equal(result.context.testPay,undefined);
    assert.equal(answerPenney('Show the math',c,result.context).parts[1][1],300000);
  }
  assert.deepEqual(c,before);
});

test('only an explicit single next check can be reviewed from an outlook trial',async()=>{
  const c=await household({saved:false}),before=structuredClone(c);
  const missing=answerPenney(question,c);
  assert.match(missing.text,/missing an income estimate/);
  const result=answerPenney('I expect $2300 on December 15',c,missing.context);
  assert.equal(result.context.testPayday,'2026-12-15');
  assert.equal(result.context.testPay,230000);
  assert.equal(result.editPay,true);
  for(const text of ['I expect $2300 by December 15','I expect $2300 in total on December 15','I expect $2300 on December 16']) {
    const trial=answerPenney(text,c,missing.context);
    assert.equal(trial.context.testPay,undefined);
    assert.equal(trial.editPay,false);
  }
  assert.deepEqual(c,before);
});

test('a next-payday chat estimate follows the question into outlook, never across paydays or from a period total',async()=>{
  const c=await household({saved:false});
  const prior=answerPenney('I expect $2300 on December 15',c).context;
  const current=answerPenney(question,c,prior);
  assert.match(current.text,/\$2,300\.00 once on Dec 15/);
  assert.doesNotMatch(current.text,/missing an income estimate|How much new take-home/);
  assert.equal(answerPenney('Show the math',c,current.context).parts[1][1],230000);
  for(const change of [{testPayday:'2026-12-01'},{testPayDate:'2026-12-15'}]) {
    const result=answerPenney(question,c,{...prior,...change});
    assert.match(result.text,/missing an income estimate/);
    assert.doesNotMatch(result.text,/\$2,300/);
  }
  c.plan.forecast.nextPayday=c.plan.periodEnd=c.state.profile.nextPayday='2026-12-31';
  assert.match(answerPenney('Show the math',c,current.context).text,/missing an income estimate/);
});
