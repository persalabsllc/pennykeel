import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';
import {assumptions} from '../public/projection.mjs';
import {captureForecast,forecastPage,restoreForecast,wireForecast} from '../public/forecast.mjs';

const now='2026-12-13T17:00:00Z';
const old='2026-12-13T16:44:59Z';

function household(stamp=old) {
  return {now,state:{
    profile:{timeZone:'UTC',nextPayday:'2026-12-20',cushionCents:1000,essentialsCents:1000,horizonDays:14,goal:'balanced'},
    planning:{source:'live',primaryAccountId:'cash',confirmed:true},
    bills:[{id:'rent',label:'Rent',bankSource:'live',bankAccountId:'cash',dueDate:'2026-12-13',
      amountCents:10000,verified:true,status:'open',priority:'essential'}]},
    accounts:[{id:'cash',kind:'checking',availableCents:200000,observedAt:stamp}],
    feed:{connected:true,source:'live',payday:{accountId:'cash',through:'2026-12-13',newIds:[]},
      asOf:stamp,providerUpdatedAt:stamp,historyStatus:'HISTORICAL_UPDATE_COMPLETE',matches:[],transactions:[]}};
}

test('only time-based holds allow a separate what-if, never funded recommendations',async()=>{
  const ready=await buildAdvice(household(now));
  assert.ok(ready.forecast && ready.safeToSpendCents>0);
  assert.equal(ready.previewForecast,undefined);
  assert.equal(ready.actions[0].decision,'pay');
  for(const age of [
    c=>c.accounts[0].observedAt=old,
    c=>c.feed.asOf=old,
    c=>c.feed.providerUpdatedAt='2026-12-11T16:59:59Z'
  ]) {
    const c=household(now);
    age(c);
    const plan=await buildAdvice(c);
    assert.equal(plan.status,'hold');
    assert.equal(plan.forecast,null);
    assert.equal(plan.stressLow,null);
    assert.equal(plan.previewOnly,true);
    assert.deepEqual(plan.previewForecast,ready.forecast);
    assert.equal(plan.actions[0].decision,'wait');
    for(const key of ['safeToSpendCents','monthlyFunRemainingCents','debtCents','savingsCents','investingCents'])
      assert.equal(plan[key],0);
  }
  const c=household();
  c.feed.payday.newIds=['posted'];
  const review=await buildAdvice(c);
  assert.equal(review.paydayReview,true);
  assert.equal(assumptions(review.previewForecast).early,true);
  assert.equal(assumptions(review.previewForecast).amountCents,0);
});

test('missing or incoherent snapshots cannot produce even a preview',async()=>{
  for(const breakSnapshot of [
    c=>c.state.readFailed=true, c=>c.feed.connected=false, c=>c.accounts[0].availableCents=null,
    c=>c.accounts[0].observedAt=null, c=>c.feed.providerUpdatedAt=null,c=>c.feed.asOf='bad',
    c=>c.feed.asOf='2026-12-14T12:00:00Z', c=>c.feed.historyStatus='INITIAL_UPDATE_COMPLETE',
    c=>c.state.profile.nextPayday='2026-12-12', c=>c.state.planning.confirmed=false,
    c=>c.feed.source='sample', c=>c.feed.payday.accountId='other', c=>c.feed.payday.through='2026-12-12'
  ]) {
    const c=household();
    breakSnapshot(c);
    const p=await buildAdvice(c);
    assert.equal(p.status,'hold');
    assert.equal(p.previewForecast,undefined);
    assert.equal(p.forecast,null);
    assert.equal(p.safeToSpendCents,0);
  }
});

const ui={intro:()=>'',action:()=>'',entries:()=>'',nav:()=>'',line:()=>'',esc:String,when:String,usd:String};
function simulation(plan) {
  const fields=new Map();
  const querySelector=s=>{
    if(s==='[data-include]'&&plan.previewOnly) return null;
    if(!fields.has(s)) fields.set(s,{value:'',dataset:{},validity:{valid:true},classList:{toggle(){},add(){}},style:{},setAttribute(){}});
    return fields.get(s);
  };
  const stress={dataset:{scenario:'stress'},setAttribute(){}};
  const root={querySelector,querySelectorAll:()=>[stress]};
  const pay=querySelector('[data-pay]'),frequency=querySelector('[data-frequency]'),purchase=querySelector('[data-purchase]');
  const estimate=assumptions(plan.forecast||plan.previewForecast);
  frequency.value=estimate.cadence;
  pay.value=estimate.amountCents?String(estimate.amountCents/100):'';
  wireForecast(root,plan,ui);
  return {root,pay,frequency,purchase,stress,q:querySelector};
}

test('the saved forecast allows edited scenarios and never approves a purchase',async()=>{
  const preview=await buildAdvice(household());
  const html=forecastPage(preview,ui);
  assert.match(html,/What-if preview/);
  assert.ok(html.includes(old));
  assert.doesNotMatch(html,/Can I spend it|funded allowance|data-include|planned set-asides/i);
  const a=simulation(preview);
  assert.equal(captureForecast(a.root),null);
  a.pay.value='2500';a.pay.oninput();
  a.frequency.value='weekly';a.frequency.onchange();
  a.purchase.value='7.50';a.purchase.oninput();
  a.stress.onclick();
  a.q('#fc-date').value='4';a.q('#fc-date').oninput();
  assert.match(a.q('[data-caption]').textContent,/late and 25% smaller/);
  assert.match(a.q('[data-check]').textContent,/What-if only/);
  assert.doesNotMatch(a.q('[data-check]').textContent,/fits|allowance/i);

  const b=simulation(await buildAdvice(household(now)));
  restoreForecast(b.root,captureForecast(a.root));
  assert.equal(b.pay.value,'2500');
  assert.equal(b.frequency.value,'weekly');
  assert.equal(b.purchase.value,'7.50');
  assert.match(b.q('[data-caption]').textContent,/late and 25% smaller/);
  assert.equal(b.q('[data-date]').textContent,a.q('[data-date]').textContent);
  assert.match(b.q('[data-check]').textContent,/Fits this scenario/);
  b.q('[data-reset]').onclick();
  assert.equal(captureForecast(b.root),null);
});

test('editing only the purchase allows a newer payroll pattern to populate automatically',async()=>{
  const a=simulation(await buildAdvice(household()));
  a.purchase.value='13';a.purchase.oninput();
  const ready=await buildAdvice(household(now));
  ready.forecast.pattern={amountCents:240000,cadence:'weekly',lastDate:'2026-12-13'};
  const b=simulation(ready);
  restoreForecast(b.root,captureForecast(a.root));
  assert.equal(b.purchase.value,'13');
  assert.equal(b.pay.value,'2400');
  assert.equal(b.frequency.value,'weekly');
  assert.match(b.q('[data-caption]').textContent,/Using your estimated deposits/);
});
