import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';
import {paycheckPlan} from '../src/paycheck.mjs';
import {analyzePaydays} from '../src/pay-pattern.mjs';
import {roadmapData,roadmapPage} from '../public/roadmap.mjs';

const ui={
  usd:n=>'USD'+n,when:t=>t,
  action:(k,label,style,attrs)=>label+' '+(attrs||''),nav:(k,label)=>label,
  esc:s=>String(s).replaceAll('<','&lt;').replaceAll('"','&quot;')
};
const trip={id:'trip',label:'Vacation',targetCents:400000,savedCents:40000,dueDate:'2027-06-13'};
async function sample(balance=180000,savings=75000){
  const now='2026-12-14T01:00:00Z',today='2026-12-13';
  const state={
    profile:{timeZone:'America/New_York',nextPayday:'2026-12-15',goal:'stability',cushionCents:50000,horizonDays:30,essentialsCents:40000},
    planning:{source:'sample',primaryAccountId:'c',savingsAccountIds:['s'],confirmed:true},
    accounts:[{id:'c',kind:'checking',availableCents:balance,observedAt:now},
      {id:'s',kind:'savings',availableCents:savings,observedAt:now}],
    bills:[{id:'cell',label:'Mobile',amountCents:8000,dueDate:'2027-01-01',verified:true,priority:'essential',bankSource:'sample',bankAccountId:'c',status:'open'}],
    goals:{version:0,emergencyCents:100000,months:3,items:[]}
  };
  const transactions=['2026-11-17','2026-11-24','2026-12-01','2026-12-08'].map((date,i)=>({
    id:'p'+i,accountId:'c',date,merchant:'Test payroll',amountCents:-120000,category:'INCOME',pending:false
  }));
  const bank={source:'sample',connected:true,transactions,matches:[],asOf:now,
    payday:{accountId:'c',through:today,newIds:[],...analyzePaydays(transactions,'c',today)}};
  const plan=await buildAdvice({state,accounts:state.accounts,feed:bank,now});
  plan.paycheck=paycheckPlan(plan,state,bank);
  return {state,plan,bank,ready:true};
}

test('reserve targets compare nested milestones against one pool, and separate savings goals from checking',async()=>{
  const c=await sample();
  const copy=structuredClone(c);
  const d=roadmapData(c);
  assert.deepEqual(c,copy);
  assert.equal(d.today,'2026-12-13');
  assert.equal(d.ready,true);
  assert.equal(d.monthlyCostCents,48000);
  assert.equal(d.saveNowCents,c.plan.savingsCents);
  assert.equal(d.reserveCents,75000);
  assert.equal(d.next.remainingCents,25000);
  assert.deepEqual(d.steps.map(s=>s.complete),[true,true,false,false]);
  assert.equal(d.steps[3].remainingCents,69000);
  assert.ok(d.monthlyPaceCents>0);
  assert.equal(d.next.date,c.plan.forecast.days[29].date);
  c.state.goals.items=[trip];
  c.state.goals.months=6;
  const revised=roadmapData(c);
  assert.equal(revised.reserveCents,35000);
  assert.equal(revised.next.id,'month');
  assert.equal(revised.steps[3].targetCents,288000);
  assert.equal(revised.goals[0].monthlyCents,60000);
  assert.equal(revised.monthlyPaceCents,d.monthlyPaceCents-60000);
  assert.equal(revised.steps[3].date,null);
  assert.equal(revised.saveNowCents,d.saveNowCents);
  assert.deepEqual(c.plan,copy.plan);
});

test('underfunded checking takes priority and new funds recalculate suggested savings and progress',async()=>{
  const tight=await sample(30000,2000000);
  const d=roadmapData(tight);
  assert.equal(d.next.id,'checking');
  assert.equal(d.next.currentCents,tight.plan.cushionCents-tight.plan.shortfallCents);
  assert.equal(d.monthlyPaceCents,null);
  assert.equal(d.saveNowCents,0);
  assert.match(roadmapPage(tight,ui),/Close the gap/);
  const funded=roadmapData(await sample(300000,2000000));
  assert.equal(funded.next,null);
  assert.ok(funded.saveNowCents>0);
});

test('stale balances, disputed deposits and mismatched account keys suppress cash guidance, but keep goal editing',async()=>{
  for(const mutate of [c=>c.ready=false,c=>c.bank.payday.accountId='different',c=>c.plan.paydayReview=true,
    c=>c.bank.payday.newIds=['new'],c=>c.plan.previewOnly=true,c=>c.plan.creditHoldReasons=['hold']]){
    const c=await sample();
    c.state.goals.items=[trip];
    mutate(c);
    const d=roadmapData(c);
    assert.equal(d.ready,false);
    assert.equal(d.saveNowCents,null);
    assert.equal(d.today,'2026-12-13');
    assert.equal(d.goals[0].monthlyCents,60000);
    assert.match(roadmapPage(c,ui),/Progress on hold.*Add goal/s);
  }
});

test('missing and old savings are unknown, and excess earmarks cannot fund reserves or generate dates',async()=>{
  for(const mutate of [c=>c.state.accounts.pop(),c=>c.state.planning.savingsAccountIds.push('unknown'),
    c=>c.state.accounts[1].observedAt='2026-12-14T00:44:00Z']){
    const c=await sample();
    mutate(c);
    const d=roadmapData(c);
    assert.equal(d.reserveCents,null);
    assert.equal(d.next.currentCents,null);
    assert.equal(d.monthlyPaceCents,null);
  }
  const c=await sample(190000,20000);
  c.state.goals.items=[trip];
  assert.equal(roadmapData(c).reserveCents,0);
  assert.match(roadmapPage(c,ui),/more saved than/);
  assert.equal(roadmapData(c).monthlyPaceCents,null);
});

test('manual or uncertain income, old goals and unresolved bills withhold recurring milestones',async()=>{
  for(const mutate of [c=>c.plan.paycheck.source='manual',c=>c.plan.forecast.pattern=null,c=>c.plan.paycheckHold='Recheck',
    c=>c.plan.actions[0].decision='verify',c=>c.state.goals.items=[{...trip,dueDate:'2026-10-05'}]]){
    const c=await sample();
    mutate(c);
    const d=roadmapData(c);
    assert.equal(d.monthlyPaceCents,null);
    assert.ok(d.steps.every(s=>s.date===null));
  }
});

test('goal titles are escaped in both rows and edit controls, and due-day or past goals use amount remaining',async()=>{
  const c=await sample();
  c.state.goals.items=[{...trip,label:'"><script>',dueDate:'2026-12-13'}];
  const html=roadmapPage(c,ui);
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/USD360000 due today/);
  assert.match(html,/data-id="trip"/);
  c.state.goals.items[0].dueDate='2026-10-13';
  assert.match(roadmapPage(c,ui),/Past your date/);
});
