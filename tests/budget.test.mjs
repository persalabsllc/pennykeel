import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';
import {budgetPage,budgetParts,wireBudget} from '../public/budget.mjs';
import {forecastPage} from '../public/forecast.mjs';
import {wireSpending} from '../public/spending.mjs';

const ui={
  bank:{source:'sample',connected:true,payday:{accountId:'c',through:'2026-12-27',newIds:[]}},
  usd:n=>'USD'+n,
  when:t=>String(t).slice(0,10),
  action:(k,label)=>label,nav:(k,label)=>label,
  esc:s=>String(s).replaceAll('<','&lt;'),intro:t=>t,
};
async function sample(balance=160000) {
  const now='2026-12-27T15:00:00Z';
  const state={
    profile:{timeZone:'UTC',nextPayday:'2026-12-30',goal:'balanced',cushionCents:50000,horizonDays:7,essentialsCents:12600},
    planning:{source:'sample',primaryAccountId:'c',confirmed:true},
    bills:[{id:'electric',amountCents:8000,label:'electric',bankSource:'sample',bankAccountId:'c',status:'open',
      verified:true,priority:'essential',dueDate:'2026-12-28'}],
    coach:{
      income:{baseCents:240000,commissionCents:0,otherCents:0,date:'2026-12-30',followingDate:'2027-01-15',lowCents:100000},
      essentials:{gasCents:4200,groceriesCents:8400,otherCents:0}
    }
  };
  const feed={source:'sample',connected:true,matches:[],transactions:[
    {id:'meal',date:'2026-12-20',amountCents:2075,category:'DINING',accountId:'c'},
    {id:'fuel',date:'2026-12-27',amountCents:6500,category:'FUEL',accountId:'c',pending:true}
  ],payday:{accountId:'c',through:'2026-12-27',newIds:[],sources:[]}};
  const plan=await buildAdvice({state,feed,now,accounts:[{id:'c',kind:'checking',availableCents:balance,observedAt:now}]});
  plan.paycheck=paycheckPlan(plan,state,feed);
  return {plan,state};
}

test('budget separates monthly and payday allowances, includes pending cash once and reconciles to cents',async()=>{
  const {plan,state}=await sample();
  const {total,parts,lateExtras}=budgetParts(plan);
  assert.equal(total,plan.availableCents);
  assert.equal(parts.find(p=>p.key==='payments').amount,14500);
  assert.equal(parts.find(p=>p.key==='essentials').amount,12600);
  assert.equal(parts.find(p=>p.key==='extras').amount+lateExtras,plan.monthlyFunRemainingCents);
  assert.ok(lateExtras>0);
  const html=budgetPage(plan,state,ui);
  assert.match(html,/Gas[\s\S]+USD4200/);
  assert.match(html,/Groceries[\s\S]+USD8400/);
  assert.match(html,/USD2075 spent/);
  assert.match(html,/data-bp-mode="stress"/);
  assert.match(html,/Full plan/);
  assert.equal(budgetParts({...plan,availableCents:plan.availableCents+1}),null);
});

test('a gap describes required funds without presenting them as funded, including overdrafts',async()=>{
  for(const balance of [79,0,-500]) {
    const {plan,state}=await sample(balance);
    const {total}=budgetParts(plan);
    assert.equal(total,plan.shortfallCents+balance);
    assert.match(budgetPage(plan,state,ui),/short<\/b> without another deposit/);
    assert.equal(plan.safeToSpendCents,0);
  }
});

test('budget omits all spending and chart amounts during stale, review, connection and credit holds',async()=>{
  const {plan,state}=await sample();
  for(const patch of [
    {status:'hold'},{previewOnly:true},{paydayReview:true},{source:'live'},{forecast:null},
    {observedAt:'2026-12-27T14:45:00Z'},{creditHoldReasons:['<unsafe>']},
    {forecast:{...plan.forecast,confirmPayday:true}},
  ]) {
    const html=budgetPage({...plan,...patch},state,ui);
    assert.match(html,/Budget on hold/);
    assert.doesNotMatch(html,/USD|data-bp-plot|<unsafe>/);
  }
  assert.match(budgetPage(null,{planning:{}},ui),/Set up accounts/);
});

test('scenario buttons use the saved low estimate across New Year and never change funded dollars',async()=>{
  const {plan}=await sample();
  const before=structuredClone(plan);
  const plot={};
  const buttons=['expected','stress','none'].map(bpMode=>({
    dataset:{bpMode},setAttribute(name,value){this[name]=value}
  }));
  const card={querySelector:()=>plot,querySelectorAll:()=>buttons};
  wireBudget({querySelector:()=>card},plan,ui);
  assert.match(plot.innerHTML,/USD240000 on 2026-12-30/);
  buttons[1].onclick();
  assert.match(plot.innerHTML,/USD100000 on 2027-01-02/);
  assert.equal(buttons[1]['aria-pressed'],'true');
  assert.match(plot.innerHTML,/USD232900/);
  buttons[2].onclick();
  assert.match(plot.innerHTML,/No deposits counted/);
  assert.match(plot.innerHTML,/USD132900/);
  assert.deepEqual(plan,before);
});

test('a possible early check leaves the forecast deposit-free until reviewed',async()=>{
  const {plan,state}=await sample();
  plan.paycheckHold='Check transaction matches.';
  const html=budgetPage(plan,state,ui);
  assert.doesNotMatch(html,/data-bp-mode/);
  assert.match(html,/Check transaction matches[\s\S]+Check payday[\s\S]+data-bp-plot/);
  const plot={};
  wireBudget({querySelector:()=>({querySelector:()=>plot,querySelectorAll:()=>[]})},plan,ui);
  assert.match(plot.innerHTML,/No deposits counted/);
});

test('the checking card puts payday and projections before the current cash breakdown',async()=>{
  const {plan,state}=await sample(79);
  const before=structuredClone(plan);
  const html=budgetPage(plan,state,ui);
  const card=html.slice(0,html.indexOf('bp-strip'));
  assert.match(card,/In checking today[\s\S]+USD79[\s\S]+Expected · 2026-12-30[\s\S]+USD240000/);
  // One check, less a pending debit, electric bill, seven days of essentials and the cushion.
  const expected=79+240000-6500-8000-12600-50000;
  assert.match(card,/Projected · 2027-01-02/);
  assert.ok(card.includes('USD'+expected+' left'));
  assert.match(card,/dip below your cushion on 2026-12-27/);
  assert.match(html,/Extras through 2026-12-30[\s\S]+USD0/);
  assert.deepEqual(plan,before);
});

test('the projection includes each modeled deposit through the protection date and never repeats a manual check',async()=>{
  const {plan,state}=await sample();
  plan.protectThrough='2027-01-13';
  const card=()=>budgetPage(plan,state,ui).split('bp-strip')[0];
  const net=160000-6500-8000-18*1800-50000;
  assert.ok(card().includes('USD'+(net+240000)+' left'));
  plan.forecast.manualPay=false;
  plan.forecast.pattern={amountCents:100000,lastDate:'2026-12-23',cadence:'weekly'};
  delete plan.paycheck;
  assert.match(card(),/3 checks through 2027-01-13[\s\S]+USD300000/);
  assert.ok(card().includes('USD'+(net+300000)+' left'));
  plan.forecast.pattern.amountCents=3000;
  plan.forecast.openingCents=1500;
  assert.ok(card().includes('USD79900 short'));
});

test('an upcoming date on its own offers a take-home estimate before the forecast chart',async()=>{
  const {plan,state}=await sample();
  delete plan.paycheck;
  const html=budgetPage(plan,state,ui);
  assert.match(html,/Payday · 2026-12-30[\s\S]+take-home estimate[\s\S]+Plan paycheck[\s\S]+data-bp-plot/);
  assert.doesNotMatch(html,/Projected ·|USD240000|data-bp-mode/);
});

test('monthly estimates and individual checks have separate evidence on both cash screens',async()=>{
  const {plan,state}=await sample();
  delete plan.paycheck;
  const withHistory={...ui,payForecast:'<section>Monthly estimates</section>',entries:()=>''};
  const card=()=>budgetPage(plan,state,withHistory).split('bp-strip')[0];
  assert.match(card(),/past deposits to estimate monthly pay.*individual checks/);
  assert.doesNotMatch(budgetPage(plan,state,ui),/estimate monthly pay/);
  plan.forecast.manualPay=false;
  plan.forecast.pattern=null;
  assert.match(card(),/no reliable amount for this payday/);
  plan.forecast.pattern={nextDate:'2026-12-31',amountCents:55000,lastDate:'2026-12-17',cadence:'biweekly'};
  for(const html of [card(),forecastPage(plan,withHistory)]) {
    assert.match(html,/saved payday differs from the date suggested by past deposits/);
    assert.doesNotMatch(html,/USD55000/);
  }
  plan.paycheckHold='Check transaction matches.';
  const held=budgetPage(plan,state,withHistory);
  assert.match(held,/Check transaction matches/);
  assert.doesNotMatch(held,/estimate monthly pay|Monthly estimates|saved payday differs/);
});

test('the latest feed must still match the selected account and have no new payroll awaiting review',async()=>{
  const {plan,state}=await sample();
  const bank={source:'sample',connected:true,payday:{accountId:'c',newIds:[]}};
  const html=feed=>budgetPage(plan,state,{...ui,bank:feed});
  assert.match(html(bank),/data-bp-plot/);
  assert.doesNotMatch(html(null),/data-bp-plot/);
  assert.doesNotMatch(html({...bank,payday:{accountId:'another'}}),/data-bp-plot/);
  assert.doesNotMatch(html({...bank,payday:{accountId:'c',newIds:['early']}}),/data-bp-plot/);
});

test('monthly spending compares posted totals only, calls out refunds and handles no transactions',()=>{
  function render(spendingCents,incomeCents,transactionCount) {
    const month={month:'2026-12',spendingCents,incomeCents,transactionCount,byCategory:{}};
    const bank={transactions:[],spending:{months:[month],currentMonth:month.month}};
    const content={};
    const root={querySelector:k=>k==='[data-breakdown]' ? content : {},querySelectorAll:()=>[],addEventListener(){}};
    wireSpending(root,bank,ui);
    return content.innerHTML;
  }
  assert.match(render(20000,40000,4),/Net spending[\s\S]*width:50.000%[\s\S]*Identified income[\s\S]*width:100.000%/);
  assert.match(render(-2000,0,1),/Net refunds[\s\S]*USD2000/);
  assert.doesNotMatch(render(0,0,0),/bp-spend-compare|NaN/);
});
