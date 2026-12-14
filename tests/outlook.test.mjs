import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';
import {outlookData,outlookPage} from '../public/outlook.mjs';

const ui={usd:n=>'USD'+n,when:d=>d,action:(_,label)=>label,nav:(_,label)=>label,esc:s=>s.replaceAll('<','&lt;')};
async function sample(balance=58000) {
  const now='2026-12-13T16:00:00Z', date='2026-12-15';
  const state={
    profile:{timeZone:'UTC',nextPayday:date,goal:'balanced',cushionCents:50000,horizonDays:30,essentialsCents:40000},
    planning:{source:'sample',primaryAccountId:'c',confirmed:true},
    bills:[{id:'electric',amountCents:8000,label:'electric',bankSource:'sample',bankAccountId:'c',status:'open',
      verified:true,priority:'essential',dueDate:date}],
    coach:{income:{baseCents:240000,commissionCents:0,otherCents:0,date,followingDate:'2027-01-15',lowCents:90000},
      essentials:{gasCents:25000,groceriesCents:15000,otherCents:0}}
  };
  const bank={source:'sample',connected:true,matches:[],transactions:[
    {date:'2026-12-12',amountCents:500,category:'gas',accountId:'c',pending:true,id:'debit'}
  ],payday:{accountId:'c',through:'2026-12-13',newIds:[],sources:[]}};
  const plan=await buildAdvice({state,feed:bank,now,accounts:[{id:'c',kind:'checking',availableCents:balance,observedAt:now}]});
  plan.paycheck=paycheckPlan(plan,state,bank);
  return {plan,state,bank};
}

test('outlook separates the cushion dip before pay from a recovery and actual extras',async()=>{
  const c=await sample(),before=structuredClone(c);
  const d=outlookData(c);
  assert.equal(d.openingCents,57500);
  assert.deepEqual(d.points.map(p=>p.closingCents),[57500,249500,209500,169500]);
  assert.deepEqual(d.deposits.map(r=>r.payCents),[240000]);
  assert.equal(d.low.date,'2026-12-15');
  assert.equal(d.low.lowCents,45500);
  assert.equal(d.stableDate,d.low.date);
  assert.equal(d.reliefDate,d.low.date);
  assert.equal(d.breach.date,d.low.date);
  assert.equal(d.series.find(r=>r.date==='2027-01-13').marginCents,196833);
  assert.deepEqual(d.essentials,{through:'2026-12-15',totalCents:4000,billsCents:8000,gapCents:4500,coveredCents:0,
    gasCents:2500,groceriesCents:1500,otherCents:0});
  const html=outlookPage(c,ui);
  assert.match(html,/Safe for extras today.*USD0/);
  assert.match(html,/data-ol-test="stress"/);
  assert.match(html,/One estimated deposit/);
  assert.deepEqual(c,before);
});

test('stress scenario honors the smaller saved low and distinguishes temporary relief',async()=>{
  const c=await sample();
  const stress=outlookData(c,'stress');
  assert.deepEqual(stress.deposits.map(d=>[d.payCents,d.date]),[[90000,'2026-12-18']]);
  assert.equal(stress.reliefDate,'2026-12-18');
  assert.equal(stress.stableDate,null);
  assert.equal(stress.essentials.through,stress.reliefDate);
  const noPay=outlookData(c,'none');
  assert.equal(noPay.deposits.length,0);
  assert.equal(noPay.reliefDate,null);
  assert.equal(noPay.stableDate,null);
  assert.equal(noPay.low.lowCents,-70500);
});

test('manual, incomplete or blocked income never silently becomes recurring pay',async()=>{
  const c=await sample(59500);
  c.plan.forecast.pattern={amountCents:900000,cadence:'weekly',lastDate:'2026-12-01'};
  c.plan.paycheck=null;
  const data=outlookData(c);
  assert.equal(data.deposits.length,0);
  assert.equal(data.essentials.coveredCents,1000);
  assert.equal(data.essentials.gapCents,3000);
  const html=outlookPage(c,ui);
  assert.match(html,/Add income estimate/);
  assert.doesNotMatch(html,/data-ol-test/);
  c.plan.paycheckHold='Possible overlap <test>';
  assert.match(outlookPage(c,ui),/Possible overlap &lt;test>/);
  c.state.coach.essentials=null;
  assert.equal(outlookData(c).essentials.gasCents,null);
  c.plan.forecast.manualPay=false;
  c.plan.paycheckHold=null;
  assert.ok(outlookData(c).deposits.length>1);
});

test('stale or mismatched feed, unconfirmed pay or an active hold suppresses all figures',async()=>{
  const c=await sample();
  for(const patch of [{ready:false},{waiting:true},{bankError:true},{bank:{...c.bank,payday:{accountId:'x'}}},
    {bank:{...c.bank,payday:{accountId:'c',newIds:['new']}}},
    ...[{status:'hold'},{previewOnly:true},{paydayReview:true},{source:'live'},{forecast:null},
      {observedAt:'2026-12-13T12:00:00Z'},{creditHoldReasons:['Check credit']}].map(p=>({plan:{...c.plan,...p}}))]){
    assert.equal(outlookData({...c,...patch}),null);
    assert.doesNotMatch(outlookPage({...c,...patch},ui),/USD|ol-hero/);
  }
});
