import test from 'node:test';
import assert from 'node:assert/strict';
import {cashCalendar} from '../src/forecast.mjs';
import {simulate} from '../public/projection.mjs';
import {initialPay,forecastScenario,forecastPage,wireForecast,applyPurchase,captureForecast,restoreForecast} from '../public/forecast.mjs';

const today='2026-12-13', date='2027-01-15', amount=80000;
function sample(options={}) {
  const forecast=cashCalendar({today,nextPayday:'2026-12-15',openingCents:100000,cushionCents:50000,
    obligations:[],transactions:[],essentials:()=>0,accountId:'checking',...options});
  return {status:'ready',periodEnd:forecast.nextPayday,forecast,safeToSpendCents:0,
    savingsCents:5000,investingCents:0,debtCents:0};
}
const ui={when:String,usd:n=>'USD'+n,line:(key,val)=>key+' '+val,esc:String,entries:(_,v)=>v,
  intro:()=>'',action:()=>'',nav:()=>''};
function render(p) {
  const fields=new Map();
  const q=key=>{
    if(!fields.has(key)) fields.set(key,{value:'',dataset:{},style:{},validity:{valid:true},setAttribute(){},replaceChildren(){},classList:{toggle(){},add(){}}});
    return fields.get(key);
  };
  const root={querySelector:q,querySelectorAll:()=>[]};
  const pay=initialPay(p,p.forecast);
  q('[data-pay]').value=pay.amountCents?String(pay.amountCents/100):'';
  q('[data-frequency]').value=pay.cadence;
  wireForecast(root,p,ui);
  return {root,q};
}

test('an $800 January purchase affects its own date once, before any same-day deposit',()=>{
  const {forecast}=sample({nextPayday:date});
  const pay={cadence:'once',amountCents:200000};
  const base=simulate(forecast,pay);
  const scenario=simulate(forecast,{...pay,purchaseCents:amount,purchaseDate:date});
  assert.deepEqual(scenario.series.slice(0,33),base.series.slice(0,33));
  assert.equal(scenario.breach.date,date);
  assert.equal(scenario.low.lowCents,20000);
  assert.equal(scenario.low.payCents,200000);
  assert.equal(scenario.low.closingCents,220000);
  assert.equal(scenario.closingCents,base.closingCents-amount);
  assert.equal(scenario.series.filter(d=>d.purchaseCents).length,1);
  for(const purchaseDate of ['2026-12-12','2027-02-30','2027-03-13','01/15','',null])
    assert.throws(()=>simulate(forecast,{...pay,purchaseCents:amount,purchaseDate}),RangeError);
});

test('the low scenario keeps the purchase dated even when pay arrives late',()=>{
  const {forecast}=sample();
  const pay={amountCents:300000,cadence:'once',manual:{incomeCents:300000,stressIncomeCents:100000,stressDate:'2026-12-18'}};
  const {result,useLow}=forecastScenario(forecast,pay,{scenario:'stress',purchaseDate:date,purchaseCents:amount});
  assert.equal(useLow,true);
  assert.equal(result.low.lowCents,100000);
  assert.equal(result.closingCents,120000);
  assert.equal(result.series.find(d=>d.purchaseCents).date,date);
});

test('a handoff uses a one-time pay estimate, preserves a dated purchase on refresh and resets cleanly',()=>{
  const p=sample(), before=structuredClone(p);
  const html=forecastPage(p,ui);
  assert.match(html,/data-purchase-date required min="2026-12-13" max="2027-03-12"/);
  const {root,q}=render(p);
  assert.equal(applyPurchase(root,{amount,date,testPay:200000}),true);
  assert.equal(q('[data-purchase]').value,'800.00');
  assert.equal(q('[data-frequency]').value,'once');
  assert.match(q('[data-detail]').innerHTML,/Test purchase −USD80000/);
  assert.match(q('[data-caption]').textContent,/USD200000 on 2026-12-15[\s\S]+USD80000 on 2027-01-15/);
  assert.doesNotMatch(q('[data-check]').textContent,/current allowance/);
  q('[data-include]').checked=true;
  q('[data-include]').onchange();
  assert.doesNotMatch(q('[data-detail]').innerHTML,/Planned set-asides/);
  assert.match(q('[data-detail]').innerHTML,/Projected close USD215000/);
  const next=render(p);
  restoreForecast(next.root,captureForecast(root));
  assert.equal(next.q('[data-purchase-date]').value,date);
  assert.equal(next.q('[data-pay]').value,'2000.00');
  next.q('#fc-date').value='0';
  next.q('#fc-date').oninput();
  assert.match(next.q('[data-detail]').innerHTML,/Planned set-asides −USD5000/);
  assert.doesNotMatch(next.q('[data-detail]').innerHTML,/Test purchase/);
  next.q('[data-reset]').onclick();
  assert.equal(next.q('[data-purchase-date]').value,today);
  assert.equal(next.q('[data-pay]').value,'');
  assert.equal(captureForecast(next.root),null);
  assert.deepEqual(p,before);
});

test('earlier cushion gaps are separate, and invalid handoffs cannot charge today or bypass a hold',()=>{
  const p=sample({openingCents:30000});
  const {root,q}=render(p);
  for(const override of [{date:'2027-05-01'},{amount:-1},{testPay:1.1},{scenario:'invalid'}])
    assert.equal(applyPurchase(root,{amount,date,...override}),false);
  assert.equal(captureForecast(root),null);
  assert.equal(applyPurchase(root,{amount,date,testPay:400000,scenario:'stress'}),true);
  assert.match(q('[data-check]').textContent,/2026-12-13, even before the 2027-01-15 purchase/);
  assert.match(q('[data-caption]').textContent,/USD300000 on 2026-12-18/);
  q('[data-purchase-date]').value='';
  q('[data-purchase-date]').oninput();
  assert.match(q('[data-check]').textContent,/Choose a purchase date/);
  assert.equal(q('.fc-day').hidden,true);
  for(const hold of [{paydayReview:true},{paycheckHold:'Check deposits'},{previewOnly:true,previewForecast:p.forecast}])
    assert.equal(applyPurchase(render({...p,...hold}).root,{amount,date,testPay:200000}),false);
});

test('a single total by January 15 replaces all checks and is counted after the purchase that day',()=>{
  const {forecast}=sample();
  const before=structuredClone(forecast);
  const pay={amountCents:650000,cadence:'weekly',manual:{incomeCents:650000,stressIncomeCents:100000,stressDate:'2026-12-18'}};
  const run=(scenario,testPayDate=date)=>forecastScenario(forecast,pay,{scenario,testPayDate,purchaseDate:date,purchaseCents:amount});
  const expected=run('expected').result;
  const purchase=expected.series.find(d=>d.date===date);
  assert.equal(purchase.purchaseCents,80000);
  assert.equal(purchase.lowCents,20000);
  assert.equal(purchase.closingCents,670000);
  assert.equal(expected.closingCents,670000);
  assert.deepEqual(expected.series.filter(d=>d.payCents).map(d=>d.date),[date]);
  assert.equal(run('expected','2027-01-14').result.low.lowCents,100000);
  assert.equal(run('stress').useLow,false);
  const stressed=run('stress').result;
  assert.equal(stressed.series.find(d=>d.payCents).date,'2027-01-18');
  assert.equal(stressed.closingCents,507500);
  for(const mode of ['missed','none']) assert.equal(run(mode).result.closingCents,20000);
  for(const bad of ['','2026-12-12','2027-03-13','2027-02-30',null]) assert.throws(()=>run('expected',bad),RangeError);
  assert.deepEqual(forecast,before);
});

test('a dated income test explains the posting assumption, supports edits, and restores the planned schedule',()=>{
  const p=sample();
  p.forecast.pattern={cadence:'weekly',amountCents:125000,lastDate:'2026-12-08',count:5};
  const before=structuredClone(p);
  const {root,q}=render(p);
  const input={amount,date,testPay:650000,testPayDate:date};
  for(const bad of [{testPay:undefined},{testPayDate:null},{testPayDate:'2027-02-30'},{testPayDate:'2027-04-01'}])
    assert.equal(applyPurchase(root,{...input,...bad}),false);
  assert.equal(captureForecast(root),null);
  assert.equal(applyPurchase(root,input),true);
  assert.equal(q('[data-pay-date]').value,date);
  assert.equal(q('[data-pay-date]').disabled,false);
  assert.equal(q('[data-pay]').value,'6500.00');
  assert.equal(q('[data-frequency]').disabled,true);
  assert.equal(q('[data-planned-payday]').hidden,true);
  assert.match(q('[data-caption]').textContent,/USD650000 once on 2027-01-15, after expenses.*USD80000 on 2027-01-15/);
  assert.match(q('[data-detail]').innerHTML,/Test purchase −USD80000.*Before payroll USD20000.*Total estimated income \+USD650000.*Projected close USD670000/);
  q('[data-pay-date]').value='';
  q('[data-pay-date]').oninput();
  assert.match(q('[data-check]').textContent,/Choose an income date/);
  q('[data-pay-date]').value='2027-01-14';
  q('[data-pay-date]').oninput();
  assert.match(q('[data-caption]').textContent,/USD650000 once on 2027-01-14/);
  const next=render(p);
  restoreForecast(next.root,captureForecast(root));
  assert.equal(next.q('[data-pay-date]').value,'2027-01-14');
  assert.equal(next.q('[data-frequency]').disabled,true);
  next.q('[data-reset]').onclick();
  assert.equal(next.q('[data-pay-date]').disabled,true);
  assert.equal(next.q('[data-frequency]').disabled,false);
  assert.equal(next.q('[data-frequency]').value,'weekly');
  assert.equal(next.q('[data-pay]').value,'1250.00');
  assert.match(next.q('[data-caption]').textContent,/USD125000 on 2026-12-15/);
  // A new bank observation may already contain some of the projected pay.
  const refreshed=render({...p,observedAt:'2026-12-13T14:00:00Z'});
  restoreForecast(refreshed.root,captureForecast(root));
  assert.equal(refreshed.q('[data-pay-date]').disabled,true);
  assert.equal(refreshed.q('[data-purchase]').value,'800.00');
  assert.doesNotMatch(refreshed.q('[data-caption]').textContent,/USD650000/);
  assert.deepEqual(p,before);
});

test('purchase tests protect funded goals once, including when all planned set-asides are selected',()=>{
  const p=sample();
  p.goalFunding={protectedCents:3000};
  p.savingsCents=5000;
  p.investingCents=2000;
  p.debtCents=1000;
  const original=structuredClone(p);
  const {root,q}=render(p);
  assert.match(q('[data-summary]').innerHTML,/USD100000/);
  assert.match(forecastPage(p,ui),/USD3000 protected for your goals/);
  assert.equal(applyPurchase(root,{amount:48000,date,scenario:'none'}),true);
  assert.match(q('[data-summary]').innerHTML,/USD49000/);
  assert.match(q('[data-check]').textContent,/below your cushion/);
  q('[data-include]').checked=true;
  q('[data-include]').onchange();
  assert.match(q('[data-summary]').innerHTML,/USD44000/);
  q('#fc-date').value='0';
  q('#fc-date').oninput();
  assert.match(q('[data-detail]').innerHTML,/Starting cash USD100000.*Protected for goals −USD3000.*Other planned set-asides −USD5000.*Projected close USD92000/);
  q('[data-reset]').onclick();
  assert.match(q('[data-summary]').innerHTML,/USD100000/);
  assert.deepEqual(p,original);
});
