import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';
import {analyzePaydays} from '../src/pay-pattern.mjs';
import {assumptions} from '../public/projection.mjs';
import {applyPurchase,captureForecast,forecastPage,restoreForecast,wireForecast} from '../public/forecast.mjs';

const income={date:'2027-01-31',followingDate:'2027-02-14',baseCents:70000,commissionCents:20000,
  otherCents:0,lowCents:25000,highCents:null};
async function setup(coach,early=false) {
  const today='2027-01-29', now=today+'T15:00:00Z';
  const transactions=(early?[15,22,29]:[10,17,24]).map(day=>({date:'2027-01-'+day,id:'pay-'+day,
    merchant:'Example Works payroll',accountId:'cash',amountCents:-40000,pending:false}));
  const state={coach,profile:{timeZone:'UTC',nextPayday:income.date,goal:'balanced',cushionCents:10000,
    horizonDays:14,essentialsCents:0},planning:{source:'sample',primaryAccountId:'cash',confirmed:true},
    bills:[{id:'loan',label:'Loan',amountCents:40000,dueDate:'2027-02-05',bankSource:'sample',
      bankAccountId:'cash',status:'open',verified:true,priority:'essential'}]};
  const feed={source:'sample',connected:true,matches:[],transactions,
    payday:{...analyzePaydays(transactions,'cash',today),accountId:'cash',through:today,newIds:[]}};
  const plan=await buildAdvice({state,feed,now,accounts:[{id:'cash',kind:'checking',availableCents:100000,observedAt:now}]});
  plan.paycheck=paycheckPlan(plan,state,feed,reason=>{plan.paycheckHold=reason;});
  return plan;
}

const ui={intro:()=>'',action:(_a,_b,_c,attrs)=>attrs||'',nav:()=>'',entries:(_,value)=>value,esc:String,usd:String,when:String,line:()=>''};
function render(plan) {
  const html=forecastPage(plan,ui);
  const nodes=new Map();
  const q=key=>{
    if(key==='[data-use-forecast]' && !html.includes('data-use-forecast'))return null;
    if(!nodes.has(key)) nodes.set(key,{style:{},dataset:{},value:'',validity:{valid:true},setAttribute(){},classList:{toggle(){}}});
    return nodes.get(key);
  };
  const stress={dataset:{scenario:'stress'},setAttribute(){}};
  const root={querySelector:q,querySelectorAll:()=>[stress]};
  const pay=q('[data-pay]'),frequency=q('[data-frequency]');
  pay.value=html.match(/data-pay [^>]*value="([^"]*)"/)[1];
  frequency.value=html.match(/data-frequency>(\w+)/)[1];
  q('[data-pay-date]').disabled=true;
  wireForecast(root,plan,ui);
  return {root,html,pay,frequency,stress,q};
}

test('only a single edited expected check can be brought into Income for review',async()=>{
  const a=render(await setup({personal:{payType:'variable'}}));
  const save=a.q('[data-use-forecast]');
  assert.equal(save.hidden,true);
  a.pay.value='1234.56';
  a.pay.oninput();
  assert.equal(save.hidden,false);
  assert.equal(save.dataset.estimate,'123456');
  a.frequency.value='weekly';
  a.frequency.onchange();
  assert.equal(save.hidden,true);
  assert.equal(applyPurchase(a.root,{amount:10000,date:'2027-02-02',scenario:'expected',testPay:250000,testPayDate:'2027-02-02'}),true);
  assert.equal(save.hidden,true);
  assert.equal(save.dataset.estimate,'');
  a.q('[data-reset]').onclick();
  assert.equal(save.hidden,true);
  assert.equal(render(await setup({income})).q('[data-use-forecast]'),null);
  assert.equal(render(await setup({},true)).q('[data-use-forecast]'),null);
});

test('changing jobs, variable pay and manual estimates disable historical check projections without releasing reserves',async()=>{
  const regular=await setup();
  assert.equal(regular.forecast.pattern.amountCents,40000);
  assert.equal(regular.futureReserveCents,10000);
  for(const coach of [{personal:{changingJobs:true}}, {personal:{payType:'draw'}}, {personal:{payType:'multiple'}},
    {personal:{payType:'variable'}}, {income}]) {
    const plan=await setup(coach);
    assert.equal(plan.forecast.pattern,null);
    assert.equal(plan.stressLow,null);
    // An explicit $250 low check covers less of the $400 bill than the
    // $300 historical stress check. Preserve the more conservative reserve.
    assert.equal(plan.futureReserveCents,coach.income?15000:regular.futureReserveCents);
    assert.equal(plan.safeToSpendCents,coach.income?18750:regular.safeToSpendCents);
    if(!coach.income) assert.equal(render(plan).pay.value,'');
    const early=await setup(coach,true);
    assert.equal(early.paydayReview,true);
    assert.equal(assumptions(early.forecast).early,true);
    assert.equal(early.safeToSpendCents,0);
    assert.equal(render(early).pay.value,'');
  }
});

test('forecast starts and resets with exactly one check and mirrors the saved low estimate once',async()=>{
  const a=render(await setup({income}));
  assert.match(a.html,/No later deposits are assumed/);
  assert.equal(a.pay.value,'900.00');
  assert.equal(a.frequency.value,'once');
  assert.match(a.q('[data-summary]').innerHTML,/150000/);
  a.stress.onclick();
  assert.match(a.q('[data-caption]').textContent,/25000 on 2027-02-03/);
  assert.match(a.q('[data-summary]').innerHTML,/85000/);
  a.pay.value='1200';
  a.pay.oninput();
  assert.match(a.q('[data-caption]').textContent,/90000 on 2027-02-03/);
  a.frequency.value='weekly';
  a.frequency.onchange();
  a.q('[data-reset]').onclick();
  assert.equal(a.frequency.value,'once');
  assert.equal(a.pay.value,'900.00');
  assert.match(a.q('[data-summary]').innerHTML,/150000/);
});

test('a review hold drops the estimate and previous income edits on refresh',async()=>{
  const initial=render(await setup({income}));
  initial.pay.value='1200';
  initial.pay.oninput();
  const held=render(await setup({income:{...income,date:'2027-02-01'}}));
  assert.match(held.html,/Update the estimate/);
  restoreForecast(held.root,captureForecast(initial.root));
  assert.equal(held.pay.value,'');
  assert.match(held.q('[data-caption]').textContent,/No future deposits counted/);
});
