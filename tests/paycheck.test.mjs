import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {analyzePaydays} from '../src/pay-pattern.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';

function household({today='2027-01-04',date='2027-01-06',followingDate='2027-01-13',transactions=[]}={}) {
  const now=today+'T12:00:00.000Z';
  const payday={...analyzePaydays(transactions,'cash',today),accountId:'cash',through:today,newIds:[]};
  return {now,accounts:[{id:'cash',kind:'checking',availableCents:20000,observedAt:now}],state:{
    profile:{timeZone:'UTC',nextPayday:date,horizonDays:10,essentialsCents:10000,cushionCents:10000,goal:'balanced'},
    planning:{source:'live',confirmed:true,primaryAccountId:'cash',savingsAccountIds:[]},bills:[],
    coach:{personal:{payType:'draw',changingJobs:true},essentials:{gasCents:2500,groceriesCents:6500,otherCents:1000},
      income:{date,followingDate,baseCents:30000,commissionCents:15000,otherCents:5000,lowCents:32000,highCents:60000}}},
    feed:{source:'live',connected:true,asOf:now,providerUpdatedAt:now,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
      payday,matches:[],transactions}};
}
const bill=(dueDate,amountCents,status='open')=>({id:'bill-'+dueDate,label:'Example bill',dueDate,amountCents,
  bankSource:'live',bankAccountId:'cash',verified:true,status,reflected:false,priority:'essential'});
const pay=(date,amount=50000)=>({id:'pay-'+date,date,merchant:'Example Works payroll',category:'Income',
  accountId:'cash',pending:false,amountCents:-amount});
const preview=async c=>paycheckPlan(await buildAdvice(c),c.state,c.feed);

test('one check covers calendar debits through the following payday, without changing cash or spending',async()=>{
  const c=household({transactions:[{id:'pending',accountId:'cash',date:'2027-01-04',pending:true,amountCents:1000,merchant:'Example'}]});
  c.state.bills.push(bill('2027-01-06',12000),bill('2027-01-13',18000),bill('2027-01-14',5000),bill('2027-01-30',2000,'submitted'));
  const plan=await buildAdvice(c);
  const before=structuredClone({c,plan});
  assert.deepEqual(paycheckPlan(plan,c.state,c.feed),{
    source:'manual',date:'2027-01-06',followingDate:'2027-01-13',openingCents:19000,
    incomeCents:50000,lowCents:32000,highCents:60000,billsCents:32000,essentialsCents:10000,
    gasCents:2500,groceriesCents:6500,otherCents:1000,cushionCents:10000,marginCents:17000,
    beforePayCents:2000,lowBalanceCents:2000,lowDate:'2027-01-06',
    stressIncomeCents:32000,stressDate:'2027-01-09',stressMarginCents:-1000,stressLowCents:-1000,stressLowDate:'2027-01-09'
  });
  assert.deepEqual({c,plan},before);
  assert.equal(plan.safeToSpendCents,0);
});

test('rounded gas, groceries and other shares match the existing reserve down to the cent',async()=>{
  const c=household();
  c.state.profile.horizonDays=3;
  c.state.profile.essentialsCents=3;
  c.state.coach.essentials={gasCents:1,groceriesCents:1,otherCents:1};
  const result=await preview(c);
  assert.deepEqual([result.essentialsCents,result.gasCents,result.groceriesCents,result.otherCents],[10,4,3,3]);
  c.state.coach.essentials.groceriesCents=2;
  assert.equal(await preview(c),null);
  c.state.coach.essentials=null;
  const unsplit=await preview(c);
  assert.deepEqual([unsplit.essentialsCents,unsplit.gasCents,unsplit.groceriesCents,unsplit.otherCents],[10,null,null,null]);
});

test('a payment delayed beyond the projection window contributes nothing to that window',async()=>{
  const c=household({followingDate:'2027-01-07'});
  delete c.state.coach.income.lowCents;
  delete c.state.coach.income.highCents;
  const result=await preview(c);
  assert.equal(result.lowCents,null);
  assert.equal(result.highCents,null);
  assert.equal(result.stressIncomeCents,37500);
  assert.equal(result.stressMarginCents,6000);
  assert.equal(result.stressLowDate,'2027-01-07');
  c.state.coach.income.lowCents=0;
  assert.equal((await preview(c)).stressIncomeCents,0);
});

test('hold previews when checking, timing, review status or manual inputs no longer match',async()=>{
  const c=household();
  const original={...c,plan:await buildAdvice(c)};
  for(const change of [
    x=>x.plan.status='hold', x=>x.plan.previewOnly=true, x=>x.plan.forecast=null,
    x=>x.plan.creditHoldReasons=['Review'], x=>x.plan.asOf='2027-01-04T12:15:00.000Z',
    x=>x.feed.payday.accountId='different', x=>x.feed.payday.through='2027-01-03', x=>x.state.planning.confirmed=false,
    x=>x.feed.payday.newIds=['new'], x=>x.plan.forecast.confirmPayday=true,
    x=>x.state.coach.income.date='2027-01-05', x=>x.state.coach.income.followingDate='2027-01-06',
    x=>x.state.coach.income.followingDate='2027-06-20', x=>x.state.coach.income.highCents=45000,
    x=>x.state.coach.income.lowCents=55000, x=>x.state.coach.income.commissionCents=-5,
    x=>x.state.coach.income.baseCents=1e11
  ]) {
    const copy=structuredClone(original);
    change(copy);
    const {plan,state,feed}=copy;
    const reasons=[];
    assert.equal(paycheckPlan(plan,state,feed,r=>reasons.push(r)),null,String(change));
    assert.equal(reasons.length,1);
    assert.ok(reasons[0].length>0);
  }
});

test('exclude plausible early or pending pay without treating an incidental refund as a second income source',async()=>{
  const row=pay('2027-01-04');
  for(const tx of [row,{...row,amountCents:-30000},{...row,amountCents:-45000,pending:true},
    {...row,amountCents:-60420,pending:true},{...row,amountCents:-31000},
    {...row,merchant:'Unlabeled deposit',pending:true}]) {
    const c=household({transactions:[tx]});
    const reasons=[];
    assert.equal(paycheckPlan(await buildAdvice(c),c.state,c.feed,r=>reasons.push(r)),null);
    assert.match(reasons[0],/deposit/);
  }
  for(const tx of [{...row,accountId:'other'},{...row,merchant:'Store refund',amountCents:-5000},pay('2026-12-27')])
    assert.equal((await preview(household({transactions:[tx]}))).incomeCents,50000);
});

function regular(options={}) {
  const transactions=['2026-12-11','2026-12-18','2026-12-25','2027-01-01'].map((date,i)=>pay(date,35000+i*10000));
  const c=household({date:'2027-01-08',transactions,...options});
  c.state.coach.personal={changingJobs:false,payType:'regular'};
  return c;
}

test('manual estimate takes precedence, otherwise use only a single verified payroll schedule',async()=>{
  const c=regular();
  assert.equal((await preview(c)).source,'manual');
  c.state.coach.income=null;
  const result=await preview(c);
  assert.equal(result.source,'history');
  assert.equal(result.date,'2027-01-08');
  assert.equal(result.followingDate,'2027-01-15');
  assert.equal(result.incomeCents,50000);
  assert.equal(result.lowCents,35000);
  assert.equal(result.highCents,65000);
  assert.equal(result.stressIncomeCents,37500); // Past range is evidence, not a user-selected floor.
  assert.doesNotMatch(JSON.stringify(result),/pay-|Example Works/);
  for(const personal of [{changingJobs:true},{payType:'variable'},{payType:'multiple'},{payType:'draw'}]) {
    c.state.coach.personal=personal;
    assert.equal(await preview(c),null);
  }
  const transactions=c.feed.transactions;
  const reversal={...pay('2027-01-02'),id:'reverse',amountCents:65000,reversalOf:transactions.at(-1).id};
  for(const options of [{date:'2027-01-09'},{transactions:transactions.slice(-2)},{transactions:[...transactions,reversal]},
      {transactions:[...transactions,{...pay('2027-01-02'),merchant:'Another payroll'}]}]) {
    const x=regular(options);
    x.state.coach.income=null;
    assert.equal(await preview(x),null);
  }
});

test('historical twice-monthly schedule keeps the month-end anchor across February',async()=>{
  const dates=['2026-11-15','2026-11-30','2026-12-15','2026-12-31','2027-01-15','2027-01-31','2027-02-15','2027-02-28'];
  const c=regular({today:'2027-03-02',date:'2027-03-15',transactions:dates.map(d=>pay(d))});
  c.state.coach.income=null;
  assert.equal((await preview(c)).followingDate,'2027-03-31');
});

test('a monthly check in February keeps its original January anchor for March',async()=>{
  const c=regular({today:'2027-02-01',date:'2027-02-28',
    transactions:['2026-11-29','2026-12-29','2027-01-29'].map(d=>pay(d))});
  c.state.coach.income=null;
  assert.equal((await preview(c)).followingDate,'2027-03-29');
});
