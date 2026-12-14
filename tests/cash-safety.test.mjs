import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {describe} from '../src/transactions.mjs';
import {alertCandidates} from '../src/alert-rules.mjs';
import {budgetParts} from '../public/budget.mjs';
import {initialPay,forecastScenario} from '../public/forecast.mjs';
import {assumptions} from '../public/projection.mjs';
import {roadmapData} from '../public/roadmap.mjs';

const day=86400000;
const add=(date,n)=>new Date(Date.parse(date)+n*day).toISOString().slice(0,10);
const debit=(date,amountCents,options={})=>({id:date,date,amountCents,accountId:'cash',
  merchant:'Rent',category:'Rent',pending:true,transfer:false,balanceReflected:null,...options});
const payroll=(dates,n=100000)=>dates.map(date=>debit(date,-n,{merchant:'Acme Payroll',category:'Income Wages',pending:false}));
const rent=(dueDate,amountCents,options={})=>({id:'rent',dueDate,amountCents,label:'Rent',bankSource:'live',
  bankAccountId:'cash',verified:true,status:'open',reflected:false,priority:'essential',...options});
const saved=(date,followingDate,baseCents,lowCents=null)=>({date,followingDate,baseCents,lowCents,otherCents:0,commissionCents:0});
const extras=p=>p.monthlyFunRemainingCents+p.savingsCents+p.investingCents+p.debtCents;
async function household({today='2027-01-26',nextPayday='2027-01-29',bills=[],rows=[],cash=200000,
  essentialsCents=0,horizonDays=30,cushionCents=10000,income=null,choices={},separatePay,paydayIds=[]}={}) {
  const now=today+'T12:00:00.000Z';
  const accounts=[{id:'cash',kind:'checking',observedAt:now,availableCents:cash},
    {id:'save',kind:'savings',observedAt:now,availableCents:0}];
  const state={accounts,planning:{confirmed:true,source:'live',primaryAccountId:'cash',savingsAccountIds:['save']},
    profile:{nextPayday,horizonDays,essentialsCents,cushionCents,goal:'balanced',timeZone:'UTC'},coach:{income},bills,separatePay};
  const feed=describe({rows,choices,paydayIds,meta:{as_of:now,provider_updated_at:now,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
    state,'live',{checking:'cash',accountIds:new Set(['cash','save'])},now);
  const plan=await buildAdvice({state,accounts,feed,now});
  assert.equal(plan.status,'ready');
  assert.ok(budgetParts(plan));
  const pay=initialPay(plan,plan.forecast);
  const project=scenario=>forecastScenario(plan.forecast,pay,{scenario}).result;
  return {state,feed,plan,pay,project,alerts:()=>alertCandidates({state,plan,feed,now}).map(a=>a.kind)};
}

test('independent pending charges above the bill balance stay protected even with the same payee',async()=>{
  const a=await household({bills:[rent('2027-01-26',100000)],cash:160000,
    rows:[debit('2027-01-25',100000),debit('2027-01-26',100000)]});
  assert.equal(a.plan.actions[0].decision,'verify');
  assert.equal(a.plan.billsReservedCents,100000);
  assert.equal(a.plan.pendingOutflowCents,100000);
  assert.equal(a.plan.shortfallCents,50000);
  assert.equal(extras(a.plan),0);
  assert.equal(a.project('expected').low.lowCents,-40000);
  assert.ok(!a.alerts().includes('savings'));

  for(const merchant of ['Rent','Other']) {
    const b=await household({today:'2027-03-07',nextPayday:'2027-03-17',essentialsCents:14000,horizonDays:14,
      bills:[rent('2027-03-09',60000)],cash:80000,rows:[debit('2027-03-07',60000,{pending:false}),
        debit('2027-03-07',60000,{id:'second',merchant}),debit('2027-03-07',1525,{id:'other',merchant:'Shop'})]});
    assert.equal(b.plan.pendingOutflowCents,61525);
    assert.equal(b.plan.shortfallCents,16525);
    assert.equal(b.plan.safeToSpendCents,0);
    assert.equal(extras(b.plan),0);
    assert.ok(!b.alerts().includes('savings'));
    if(merchant==='Rent') assert.ok(!b.alerts().includes('paid'));
  }
});

test('reserve only unknown costs after a partial debit, reflected pending payment and another distinct pending charge',async()=>{
  const {plan}=await household({bills:[rent('2027-01-26',100000)],rows:[
    debit('2027-01-24',30000,{pending:false}),debit('2027-01-25',45000,{balanceReflected:true}),
    debit('2027-01-26',50000)]});
  assert.equal(plan.billsReservedCents,25000);
  assert.equal(plan.pendingOutflowCents,25000);
  assert.equal(plan.actions[0].decision,'verify');
  assert.equal(extras(plan),140000);
});

test('same-day reversal reopens a settled bill and suppresses paid alerts, and contradictory legacy inputs require review',async()=>{
  for(const merchant of ['Reversed Rent','Rent Reversed','ACH Reversed Payment Rent']) {
    const x=await household({bills:[rent('2027-01-26',60000,{status:'paid',reflected:true})],
      rows:[debit('2027-01-26',60000,{pending:false}),debit('2027-01-26',-60000,{merchant,id:'credit',pending:false})]});
    assert.equal(x.plan.actions[0].status,'returned');
    assert.equal(x.plan.actions[0].decision,'verify');
    assert.equal(x.plan.billsReservedCents,60000);
    assert.ok(!x.alerts().includes('paid'));
  }
  const {plan}=await household({bills:[rent('2027-01-26',8550,{reflected:true})]});
  assert.equal(plan.actions[0].decision,'verify');
  assert.equal(plan.billsReservedCents,8550);
});

test('a manual assignment resolves a compatible ambiguity and stays undoable after a material edit',async()=>{
  const options={choices:{posted:'rent'},rows:[debit('2027-01-26',60100,{pending:false,id:'posted'})]};
  const original=await household({...options,bills:[rent('2027-01-26',60000)]});
  assert.deepEqual(original.feed.matches[0].assignedIds,['posted']);
  assert.equal(original.plan.actions[0].decision,'paid');
  const larger=await household({...options,bills:[rent('2027-01-26',70000)]});
  assert.equal(larger.plan.actions[0].status,'partial');
  assert.equal(larger.plan.billsReservedCents,9900);
  for(const change of [{label:'Water',bankMerchant:'Water company'},{dueDate:'2027-02-15'}]){
    const x=await household({...options,bills:[rent('2027-01-26',60100,change)]});
    assert.deepEqual(x.feed.matches[0].assignedIds,['posted']);
    assert.equal(x.feed.matches[0].staleAssignment,true);
    assert.equal(x.plan.actions[0].decision,'verify');
    assert.equal(x.plan.actions[0].reservedCents,60100);
    assert.ok(!x.alerts().includes('paid'));
  }
});

test('a manual pay shortfall suppresses optional commitments, savings advice and positive alerts',async()=>{
  const x=await household({cash:120000,income:saved('2027-01-29','2027-02-05',10000),bills:[rent('2027-02-02',220000)]});
  const {state,plan,feed}=x;
  assert.equal(plan.paycheck.lowBalanceCents,-90000);
  assert.equal(plan.paycheck.stressLowCents,-92500);
  assert.equal(plan.stressLow.firstBreach,'2027-02-02');
  assert.equal(plan.futureReserveCents,110000);
  assert.equal(plan.safeToSpendCents,0);
  assert.equal(extras(plan),0);
  assert.equal(roadmapData({state,plan,bank:feed,ready:true}).saveNowCents,0);
  assert.ok(!x.alerts().includes('savings'));
  assert.ok(x.alerts().includes('shortfall'));
});

test('pending payroll with historical evidence cannot enter the forecast through a fallback',async()=>{
  const weekly=payroll(['2027-01-08','2027-01-15','2027-01-22']);
  const pending={...payroll(['2027-01-28'])[0],pending:true};
  const x=await household({today:'2027-01-28',rows:[...weekly,pending],cash:120000,bills:[rent('2027-02-02',170000)]});
  assert.equal(x.plan.paycheck,undefined);
  assert.match(x.plan.paycheckHold,/deposit/);
  assert.equal(x.pay.amountCents,0);
  assert.equal(assumptions(x.plan.forecast).amountCents,0);
  assert.equal(extras(x.plan),0);
  for(const scenario of ['expected','stress','missed','none']){
    const result=x.project(scenario);
    assert.equal(result.low.lowCents,-50000);
    assert.ok(result.series.every(d=>!d.payCents));
  }
  const disagreement=await household({rows:weekly,nextPayday:'2027-01-27'});
  assert.equal(disagreement.pay.amountCents,0);
  assert.equal(disagreement.plan.paycheck,undefined);
  const stale=await buildAdvice({state:x.state,feed:x.feed,accounts:x.state.accounts,now:'2027-01-28T12:15:00.000Z'});
  assert.equal(stale.status,'hold');
  assert.equal(initialPay(stale,stale.previewForecast).amountCents,0);
  assert.equal(assumptions(stale.previewForecast).amountCents,0);
  const sameDay=await household({today:'2027-01-29',rows:[...weekly,pending]});
  assert.equal(sameDay.pay.amountCents,0);
  assert.match(sameDay.plan.paycheckHold,/deposit/);
});

test('a distinct confirmed check keeps its dates without overriding a newer or pending deposit',async()=>{
  const nextPayday='2026-12-15', lastDate='2026-12-01';
  const options={today:'2026-12-13',nextPayday,rows:payroll(['2026-09-01','2026-10-01','2026-11-01',lastDate])};
  assert.deepEqual((await household(options)).plan.paydayOverlap,{date:nextPayday,lastDate});
  options.income=saved(nextPayday,'2026-12-31',317500);
  const held=await household(options);
  assert.equal(held.plan.paydayReview,true);
  assert.equal(extras(held.plan),0);
  const separatePay={source:'live',accountId:'cash',date:nextPayday,lastDate,depositId:lastDate,amountCents:100000};
  const x=await household({...options,separatePay});
  assert.equal(x.plan.paydayReview,false);
  assert.equal(x.plan.paycheck.incomeCents,317500);
  assert.deepEqual(x.project('expected').series.filter(d=>d.payCents).map(d=>d.date),[nextPayday]);
  for(const change of [{date:'2026-12-16'},{lastDate:'2026-12-02'},{accountId:'other'},{source:'sample'},{depositId:'other'},{amountCents:100001},{amountCents:undefined}]){
    assert.equal((await household({...options,separatePay:{...separatePay,...change}})).plan.paydayReview,true);
  }
  for(const update of [{paydayIds:[lastDate]},{rows:[...options.rows,{...payroll([options.today],317500)[0],pending:true}]}]){
    const again=await household({...options,separatePay,...update});
    assert.equal(again.plan.paydayReview,true);
    assert.equal(again.plan.paydayOverlap,undefined);
    assert.equal(again.pay.amountCents,0);
  }
});

test('the forecast and preview agree on twice-monthly dates and on monthly anchors after February',async()=>{
  const x=await household({nextPayday:'2027-02-05',rows:payroll(['2026-12-05','2026-12-22','2027-01-05','2027-01-22']),
    cash:120000,bills:[rent('2027-02-21',220000)]});
  assert.equal(x.plan.paycheck.followingDate,'2027-02-22');
  assert.equal(x.project('stress').low.lowCents,-25000);
  assert.equal(x.plan.paycheck.stressLowCents,-25000);
  assert.equal(extras(x.plan),0);
  const monthly=await household({today:'2027-02-01',nextPayday:'2027-02-28',rows:payroll(['2026-11-29','2026-12-29','2027-01-29'])});
  assert.deepEqual(monthly.project('expected').series.filter(d=>d.payCents).map(d=>d.date),['2027-02-28','2027-03-29','2027-04-29']);

  const pad=n=>String(n).padStart(2,'0');
  let qualified=0;
  for(let first=1;first<=15;first++) for(let second=16;second<=28;second++){
    const rows=payroll(['2026-12-','2027-01-'].flatMap(m=>[m+pad(first),m+pad(second)]));
    const y=await household({today:'2027-01-30',nextPayday:'2027-02-'+pad(first),rows});
    if(y.plan.forecast.pattern?.cadence!=='semimonthly')continue;
    qualified++;
    const following='2027-02-'+pad(second);
    assert.equal(y.plan.paycheck.followingDate,following);
    for(const scenario of ['expected','stress']){
      const credits=y.project(scenario).series.filter(d=>d.payCents);
      assert.equal(credits[1].date,following);
      assert.equal(credits[3].date,'2027-03-'+pad(second));
    }
  }
  assert.equal(qualified,72);
});

test('1,000 seeded households conserve checking and match independent expected and stressed daily balances',async()=>{
  let seed=1477;
  const random=n=>(seed=(Math.imul(1664525,seed)+1013904223)>>>0)%n;
  for(let i=0;i<1000;i++){
    const today=add('2027-01-01',random(720));
    const payday=1+random(40), following=payday+1+random(31);
    const nextPayday=add(today,payday), cushionCents=random(50000), cash=random(700000)-10000;
    const horizonDays=1+random(60), essentialsCents=random(200000);
    const bills=Array.from({length:random(7)},(_,i)=>rent(add(today,random(130)-15),1+random(120000),
      {label:'Bill '+i,id:'id'+i,status:random(7)?'open':'issued'}));
    const rows=Array.from({length:random(3)},(_,i)=>debit(today,1+random(30000),{merchant:'Shop '+i,id:'p'+i,category:'Shopping'}));
    const amount=1+random(500000), low=random(amount);
    const income=saved(nextPayday,add(today,following),amount,low);
    const x=await household({today,nextPayday,cushionCents,cash,horizonDays,essentialsCents,bills,rows,income});
    const {plan:p}=x;
    // Direct cumulative totals, independent of the daily running ledger.
    const end=new Date(today);
    end.setUTCMonth(end.getUTCMonth()+1,0);
    const through=Math.max(payday+3,(+end-Date.parse(today))/day);
    const opening=cash-rows.reduce((n,t)=>n+t.amountCents,0);
    const due=days=>bills.reduce((n,b)=>n+(b.status==='issued'||Date.parse(b.dueDate)<=Date.parse(today)+days*day?b.amountCents:0),0);
    const costs=days=>Math.floor(((days+1)*essentialsCents+horizonDays-1)/horizonDays);
    const balance=days=>opening-due(days)-costs(days);
    const margin=balance(through)-cushionCents;
    assert.equal(p.billsReservedCents,due(through));
    assert.equal(p.essentialsCents,costs(through));
    assert.equal(p.shortfallCents,Math.max(0,-margin));
    let limit=margin;
    for(const [mode,credit,when] of [['expected',amount,payday],['stress',Math.min(low,Math.floor(amount*.75)),payday+3]]){
      const {series}=x.project(mode);
      assert.equal(series.length,90);
      for(let j=0;j<90;j++){
        const before=balance(j)+(j>when?credit:0);
        assert.equal(series[j].lowCents,before);
        assert.equal(series[j].closingCents,before+(j===when?credit:0));
        if(j<=following && mode==='stress') limit=Math.min(limit,before-cushionCents);
      }
      const preview=mode==='expected'?p.paycheck.marginCents:p.paycheck.stressMarginCents;
      assert.equal(preview,series[following].closingCents-cushionCents);
    }
    assert.equal(extras(p),Math.max(0,limit));
    assert.ok(p.safeToSpendCents<=p.monthlyFunRemainingCents);
  }
});

test('a verified refund restores same-month extras only for the original posted purchase',async()=>{
  const charge=debit('2027-01-10',20000,{id:'cinema',merchant:'Cinema',category:'Entertainment',pending:false});
  const refund=debit('2027-01-20',-20000,{id:'refund',merchant:'Cinema Refund',category:'Refund',pending:false});
  const original=await household();
  // Same-day reversal can sort before its debit. A provider reference can
  // also unambiguously attribute a partial refund from a different descriptor.
  for(const changes of [{},{date:charge.date,id:'before'}]){
    const {plan,feed}=await household({rows:[charge,{...refund,...changes}]});
    assert.equal(feed.spending.months.at(-1).spendingCents,0);
    assert.equal(plan.monthlyFunSpentCents,0);
    assert.equal(plan.monthlyFunRemainingCents,original.plan.monthlyFunRemainingCents);
  }
  const partial=await household({rows:[charge,{...refund,merchant:'Bank',amountCents:-5000,refundedTransactionId:charge.id}]});
  assert.equal(partial.plan.monthlyFunSpentCents,15000);
  for(const change of [{pending:true},{amountCents:-20001},{accountId:'save'},{merchant:'Cinema',category:'Other'}]){
    assert.equal((await household({rows:[charge,{...refund,...change}]})).plan.monthlyFunSpentCents,20000);
  }
  const ambiguous=await household({rows:[charge,{...charge,id:'cinema2'},refund]});
  assert.equal(ambiguous.plan.monthlyFunSpentCents,40000);
  const old=await household({rows:[{...charge,date:'2026-12-31'},refund,{...charge,id:'opera',merchant:'Opera'}]});
  assert.equal(old.plan.monthlyFunSpentCents,20000);
});
