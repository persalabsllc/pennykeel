import test from 'node:test';
import assert from 'node:assert/strict';
import {describe} from '../src/transactions.mjs';
import {buildAdvice} from '../src/advisory.mjs';
import {analyzePaydays,detectPayPattern} from '../src/pay-pattern.mjs';
import {paydayReport,recordPayday,reviewOfPriorPayday} from '../src/payday-receipt.mjs';
import {paydayPage} from '../public/payday.mjs';
import {paydayRange,postedPayHistory,payrollHint,pendingPayroll,monthlyPayHistory} from '../public/pay-history.mjs';

const today='2026-12-13', now=today+'T18:00:00Z', next='2026-12-28';
const credit=(date,amount,merchant='Northstar Payroll',extra={})=>({
  id:date+'-'+merchant,accountId:'cash',date,amountCents:-amount,category:'INCOME',pending:false,merchant,...extra
});
const draw=credit(today,150000,'Northstar Draw');
const commission=credit(today,45000,'Northstar Commission');
const prior=[credit('2026-08-16',100000),credit('2026-10-16',150000),credit('2026-11-16',200000)];
const ui={
  esc:String,usd:n=>'$'+(n/100).toFixed(2),when:d=>d,intro:String,note:String,
  action:(_,label)=>label,nav:key=>key,line:(k,v)=>k+' '+v+' ',err:''
};

async function household(rows,paydayIds=[]) {
  const accounts=[{id:'cash',kind:'checking',observedAt:now,availableCents:300000}];
  const state={accounts,bills:[],planning:{confirmed:true,source:'live',primaryAccountId:'cash',savingsAccountIds:[]},
    profile:{nextPayday:next,horizonDays:30,essentialsCents:30000,cushionCents:45000,goal:'balanced',timeZone:'UTC'},
    coach:{personal:{payType:'draw'}}};
  const bank=describe({rows,paydayIds,meta:{as_of:now,provider_updated_at:now,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
    state,'live',{checking:'cash',accountIds:new Set(['cash'])},now);
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  return {plan,state,bank,page:()=>paydayPage(plan,bank,state,ui)};
}

test('the server and browser use exactly 120 calendar dates, inclusive of today',async()=>{
  const old=credit('2026-08-15',900000,'Former Payroll');
  const c=await household([old,...prior,draw,commission]);
  const h=postedPayHistory(c);
  assert.equal(c.bank.payday.sources.length,1);
  assert.equal(h.days,120);
  assert.equal(h.start,'2026-08-16');
  assert.equal(h.end,today);
  assert.equal(h.totalCents,645000);
  assert.equal(h.depositCount,5);
  assert.equal(h.dayCount,4);
  assert.equal(h.dayCounts.get(today),2);
  assert.equal(h.daily.get(today),195000);
  assert.equal(h.daily.has(old.date),false);
  assert.doesNotMatch(c.page(),/Former Payroll/);
});

test('same-day draw and commission share a payday across source stats, summaries and Penney without funding cash',async()=>{
  const c=await household([...prior,draw,draw,commission]);
  const noPay=await household([]);
  const [source]=c.bank.payday.sources;
  assert.equal(source.deposits.length,5);
  assert.equal(source.lowCents,100000);
  assert.equal(source.highCents,200000);
  assert.equal(source.medianCents,172500);
  assert.equal(paydayRange(postedPayHistory(c)).typical,source.medianCents);
  assert.ok(monthlyPayHistory(c));
  assert.equal(c.plan.paycheck,undefined);
  assert.equal(c.plan.forecast.pattern,null);
  assert.equal(c.plan.availableCents,noPay.plan.availableCents);
  assert.equal(c.plan.safeToSpendCents,noPay.plan.safeToSpendCents);
  assert.match(c.page(),/Latest posted pay · 2 deposits[^]*?\$1950\.00/);
  assert.match(c.page(),/Median payday \$1725\.00/);
  assert.match(c.page(),/5 posted deposits on 4 dates/);
  assert.match(c.page(),/Test median \$1725\.00/);
  assert.doesNotMatch(c.page(),/than the last check/);
  c.state.paydayReport=paydayReport(c.state,c.bank,c.plan);
  assert.match(c.page(),/Last posted · 2026-12-13[^]*?\$1950\.00/);
  const once=await household([draw,commission]);
  assert.doesNotMatch(once.page(),/Test median|Median payday/);
});

test('a bank merchant can hide the payroll description without losing the signal or retaining raw text',async()=>{
  const rows=prior.map(t=>({...t,merchant:'Northstar'}));
  for(const tx of rows)tx.payrollHint=payrollHint(tx,'Northstar PAYROLL 123456 PRIVATE');
  assert.ok(rows.every(t=>t.payrollHint==='regular'));
  assert.doesNotMatch(JSON.stringify(rows),/123456|PRIVATE/);
  assert.equal(detectPayPattern(rows,'cash',today),null);
  const bonus={...commission,merchant:'Northstar'};
  bonus.payrollHint=payrollHint(bonus,'Northstar commission');
  assert.equal(bonus.payrollHint,'component');
  const c=await household([...rows,bonus]);
  assert.equal(postedPayHistory(c).totalCents,495000);
  const ambiguous={...draw,merchant:'Direct deposit'};
  assert.equal(analyzePaydays([ambiguous],'cash',today).sources.length,0);
  assert.equal(pendingPayroll([{...ambiguous,pending:true}],'cash',today),true);
  for(const rawName of ['Payroll advance','Returned Payroll','Payroll Refund','Transfer Payroll','Payroll Charge Back']) {
    const tx=credit(today,200000,'Northstar',{category:'INCOME_WAGES'});
    tx.payrollHint=payrollHint(tx,rawName);
    assert.equal(tx.payrollHint,'excluded',rawName);
    assert.equal(analyzePaydays([tx],'cash',today).sources.length,0);
  }
});

test('pending pay holds the plan until genuine posted evidence, then review counts the posted part once',async()=>{
  const pending={...draw,id:'authorization',pending:true};
  const c=await household([...prior,pending]);
  assert.match(c.plan.paycheckHold,/pending/);
  assert.equal(c.plan.safeToSpendCents,0);
  assert.equal(monthlyPayHistory(c),null);
  assert.doesNotMatch(c.page(),/Test median|Safe to spend through|pd-month/);
  const replacement={...draw,pendingTransactionId:pending.id};
  for(const patch of [{date:'2026-12-14'},{accountId:'reserve'},{amountCents:-12.5},{amountCents:5}])
    assert.equal(pendingPayroll([pending,{...replacement,...patch}],'cash',today),true);
  const reviewing=await household([...prior,pending,replacement],[replacement.id]);
  assert.equal(reviewing.plan.paydayReview,true);
  assert.equal(reviewing.plan.safeToSpendCents,0);
  assert.equal(postedPayHistory(reviewing),null);
  assert.doesNotMatch(reviewing.page(),/Test median|Safe to spend through|pd-month/);
  const clear=await household([...prior,pending,replacement]);
  assert.equal(postedPayHistory(clear).totalCents,600000);
  assert.equal(clear.plan.availableCents,300000);
  assert.ok(clear.plan.safeToSpendCents>0);
});

test('a late commission updates its original receipt and keeps a separate future estimate only when dates and payer agree',async()=>{
  const {bank,state}=await household([draw],[draw.id]);
  state.profile.nextPayday=today;
  state.coach.income={date:today,baseCents:150000,commissionCents:45000,otherCents:0};
  recordPayday(state,bank,null,true);
  assert.equal(reviewOfPriorPayday(state,bank),false);
  state.profile.nextPayday=next;
  state.coach.income={date:next,baseCents:160000,commissionCents:0,otherCents:0};
  const review=await household([draw,commission],[commission.id]);
  recordPayday(state,review.bank,review.plan);
  const report=paydayReport(state,review.bank,review.plan);
  assert.equal(report.postedCents,195000);
  assert.equal(report.deltaCents,0);
  assert.equal(report.expectedDate,today);
  assert.equal(report.upcoming.date,next);
  assert.equal(reviewOfPriorPayday(state,review.bank),false);
  recordPayday(state,review.bank,null,true);
  assert.equal(reviewOfPriorPayday(state,review.bank),true);
  const changed=await household([draw,{...commission,amountCents:-60000}],[commission.id]);
  recordPayday(state,changed.bank,changed.plan,true);
  assert.equal(paydayReport(state,changed.bank,changed.plan).deltaCents,15000);
  assert.equal(reviewOfPriorPayday(state,changed.bank),true);
  for(const patch of [{accountId:'another'}, {newIds:['another']}, {through:next},
    {sources:[{label:'Unidentified payroll',deposits:review.bank.payday.sources[0].deposits}]}]) {
    assert.equal(reviewOfPriorPayday(state,{...review.bank,payday:{...review.bank.payday,...patch}}),false);
  }
  state.coach.income.date=state.profile.nextPayday='2026-12-15';
  assert.equal(reviewOfPriorPayday(state,review.bank),false);
});

test('payday holds the allowance at exact expiry or a conflicting provider timestamp',async()=>{
  const {plan,page}=await household([...prior,draw,commission]);
  assert.match(page(),/Safe to spend through/);
  plan.asOf='2026-12-13T18:15:00Z';
  assert.doesNotMatch(page(),/Safe to spend through|Confirm next payday|Test median/);
  plan.asOf=now;
  plan.providerUpdatedAt='2026-12-13T17:59:59Z';
  assert.doesNotMatch(page(),/Safe to spend through|Confirm next payday|Test median/);
});

test('a provider date ahead of local midnight cannot release spending before the household payday',async()=>{
  const tomorrow={...draw,date:'2026-12-14'};
  const {state}=await household([]);
  state.profile.timeZone='America/New_York';
  async function snapshot(at,ids=[]) {
    state.accounts[0].observedAt=at;
    const bank=describe({rows:[tomorrow],paydayIds:ids,meta:{as_of:at,provider_updated_at:at,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
      state,'live',{checking:'cash',accountIds:new Set(['cash'])},at);
    const plan=await buildAdvice({state,accounts:state.accounts,feed:bank,now:at});
    return {plan,bank};
  }
  const before=await snapshot('2026-12-14T03:30:00Z');
  assert.equal(before.bank.payday.through,today);
  assert.equal(before.bank.payday.sources.length,0);
  assert.match(before.plan.paycheckHold,/pending/);
  assert.equal(before.plan.safeToSpendCents,0);
  const after=await snapshot('2026-12-14T05:01:00Z',[draw.id]);
  assert.equal(after.bank.payday.sources[0].deposits.length,1);
  assert.equal(after.plan.paydayReview,true);
  assert.equal(after.plan.safeToSpendCents,0);
  const reviewed=await snapshot('2026-12-14T05:02:00Z');
  assert.ok(reviewed.plan.safeToSpendCents>0);
  assert.equal(reviewed.plan.availableCents,before.plan.availableCents);
});

test('mismatched totals cannot show a second, conflicting allowance or income projection in Payday',async()=>{
  const c=await household([...prior,draw,commission]);
  assert.ok(monthlyPayHistory(c));
  c.plan.savingsCents++;
  assert.equal(monthlyPayHistory(c),null);
  assert.match(c.page(),/totals don’t match checking/);
  assert.doesNotMatch(c.page(),/Safe to spend through|Test median|pd-month|Suggested split/);
});
