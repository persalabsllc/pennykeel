import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {calculate} from '../src/engine.mjs';
import {describe} from '../src/transactions.mjs';
import {alertCandidates} from '../src/alert-rules.mjs';
import {billStatus} from '../public/bill-status.mjs';
import {budgetParts} from '../public/budget.mjs';
import {simulate} from '../public/projection.mjs';

const now='2027-01-25T15:00:00Z';
const today='2027-01-25';
const bill=(id,amountCents,patch={})=>({id,label:id,amountCents,dueDate:today,bankAccountId:'cash',
  bankSource:'live',priority:'essential',verified:true,status:'open',reflected:false,...patch});
const debit=(id,amountCents,patch={})=>({id,merchant:'Rent',accountId:'cash',date:today,
  pending:false,amountCents,...patch});
const suggested=p=>p.actions.filter(a=>a.decision==='pay').map(a=>a.billId).sort();

async function review({bills,rows=[],choices={},paydayIds=[],cash=160000,income}){
  const accounts=[{id:'cash',kind:'checking',availableCents:cash,observedAt:now}];
  const state={accounts,bills,planning:{source:'live',primaryAccountId:'cash',confirmed:true},
    profile:{timeZone:'America/New_York',nextPayday:'2027-01-27',horizonDays:6,
      essentialsCents:0,cushionCents:10000,goal:'balanced'},coach:{income}};
  const feed=describe({rows,choices,paydayIds,meta:{as_of:now,provider_updated_at:now,
    history_status:'HISTORICAL_UPDATE_COMPLETE'}},state,'live',{checking:'cash',accountIds:new Set(['cash'])},now);
  const plan=await buildAdvice({state,accounts,feed,now});
  assert.equal(plan.status,'ready');
  assert.ok(budgetParts(plan),'the budget must account for every cent');
  const noPay=simulate(plan.forecast,{amountCents:0,cadence:'once',scenario:'none'});
  const balance=noPay.series.find(d=>d.date===plan.protectThrough).closingCents;
  assert.equal(balance,cash-plan.billsReservedCents-plan.essentialsCents-plan.pendingOutflowCents);
  return {plan,feed,state,alerts:alertCandidates({state,plan,feed,now}).map(a=>a.kind)};
}

test('a partial posting protects the remainder and calls for review across decisions, bills and alerts',async()=>{
  const rows=[debit('part',30000)];
  for(const status of ['open','issued','scheduled','submitted','paid']){
    const rent=bill('Rent',100000,{status,reflected:status!=='open'});
    const {plan,feed,alerts}=await review({bills:[rent],rows,cash:80000});
    const [action]=plan.actions;
    assert.equal(billStatus(rent,feed.matches[0],action).key,'partial');
    assert.equal(action.decision,'verify',status);
    assert.equal(plan.billsReservedCents,70000,status);
    assert.equal(plan.safeToSpendCents,0);
    assert.ok(!alerts.includes('paid') && !alerts.includes('savings'));
    const complete=await review({bills:[rent],rows:[...rows,debit('rest',70000)],cash:10000});
    assert.equal(complete.plan.billsReservedCents,0);
    assert.equal(complete.plan.actions[0].decision,'paid');
    assert.ok(complete.alerts.includes('paid'));
  }
});

test('a reflected payment cannot release more than the evidence covers, even during a split payment',async()=>{
  const bills=[bill('Rent',100000,{status:'submitted',reflected:true})];
  const pending=debit('partial',25000,{pending:true});
  for(const balanceReflected of [null,true]){
    const rows=[{...pending,balanceReflected}];
    const first=await review({bills,rows});
    assert.equal(first.plan.billsReservedCents,75000);
    assert.equal(first.plan.pendingOutflowCents,0);
    const split=await review({bills,rows:[...rows,debit('posted',45000)]});
    assert.equal(split.plan.billsReservedCents,30000);
    assert.equal(split.plan.pendingOutflowCents,0);
    const full=await review({bills,rows:[...rows,debit('posted',75000)]});
    assert.equal(full.plan.billsReservedCents,0);
  }
  // Keep an explicit full-balance confirmation when no contradictory evidence exists.
  assert.equal((await review({bills})).plan.billsReservedCents,0);
  const unreflected=await review({bills,rows:[{...pending,balanceReflected:false}]});
  assert.equal(unreflected.plan.billsReservedCents,100000);
  assert.equal(unreflected.plan.pendingOutflowCents,0);
});

test('a larger debit explicitly matched by the member keeps its warning without prompting another payment',async()=>{
  const bills=[bill('Rent',100000)];
  const {plan,feed,alerts}=await review({bills,rows:[debit('paid',110000)],choices:{paid:'Rent'}});
  assert.equal(billStatus(bills[0],feed.matches[0],plan.actions[0]).group,'review');
  assert.equal(plan.actions[0].decision,'paid');
  assert.match(plan.actions[0].reason,/extra debit/);
  assert.equal(plan.billsReservedCents,0);
  assert.ok(!alerts.includes('paid'));
});

test('competing bills share a single funding test regardless of name and order',async()=>{
  const essential=bill('Rent',100000);
  const other=bill('Utilities',50001);
  const later=bill('Dues',50001,{priority:'normal',dueDate:'2027-01-27'});
  for(const [row,expected] of [
    [other,[]],[{...other,label:'A'},[]],[later,['Rent']],
    [{...later,status:'issued'},[]],[{...later,dueDate:today},[]],[{...later,verified:false},[]]
  ]) {
    for(const bills of [[essential,row],[row,essential]]){
      const {plan,state}=await review({bills});
      assert.equal(plan.shortfallCents,1);
      assert.deepEqual(suggested(plan),expected);
      assert.deepEqual(suggested(calculate(state,now)),expected);
    }
  }
  const covered=await review({bills:[essential,other],cash:160001});
  assert.deepEqual(suggested(covered.plan),['Rent','Utilities']);
});

test('no recommendation uses the next paycheck to bypass an essential reserve or a deposit review',async()=>{
  const income={date:'2027-01-27',followingDate:'2027-02-10',baseCents:240000,commissionCents:0,otherCents:0};
  const due=bill('Internet',50001,{priority:'normal'});
  const rent=bill('Rent',100000,{dueDate:'2027-01-30'});
  const tight=await review({bills:[rent,due],income});
  assert.equal(tight.plan.shortfallCents,1);
  assert.deepEqual(suggested(tight.plan),[]);
  const unknown=debit('credit',-240000,{pending:true,merchant:'Unlabeled deposit'});
  const pending=await review({bills:[due],income,rows:[unknown]});
  assert.ok(pending.plan.paycheckHold);
  assert.deepEqual(suggested(pending.plan),[]);
  const posted=debit('posted',-240000,{merchant:'Acme payroll'});
  const waiting=await review({bills:[due],rows:[posted],paydayIds:['posted']});
  assert.equal(waiting.plan.paydayReview,true);
  assert.deepEqual(suggested(waiting.plan),[]);
  assert.deepEqual(suggested((await review({bills:[due],rows:[posted]})).plan),['Internet']);
});

test('an earlier match cannot clear a revised bill until the current amounts reconcile',async()=>{
  const {state,feed}=await review({bills:[bill('Rent',100000)],rows:[debit('full',100000)]});
  state.bills[0].amountCents++;
  const held=await buildAdvice({state,feed,accounts:state.accounts,now});
  assert.equal(held.status,'hold');
  assert.equal(held.actions[0].decision,'verify');
  assert.equal(held.billsReservedCents,100001);
  assert.equal(held.safeToSpendCents,0);
  assert.match(held.issues[0],/bill amount/);
  assert.equal(feed.matches[0].status,'matched');
  const updated=await review({bills:state.bills,rows:feed.transactions});
  assert.equal(updated.plan.actions[0].decision,'verify');
  assert.equal(updated.plan.billsReservedCents,1);
  updated.feed.matches[0].remainingCents=0;
  assert.equal((await buildAdvice({state,feed:updated.feed,accounts:state.accounts,now})).status,'hold');
});

test('an unreconciled total strips cash recommendations on the server and recovers after correction',async()=>{
  const income={date:'2027-01-27',followingDate:'2027-02-10',baseCents:240000,commissionCents:0,otherCents:0};
  const {state,feed}=await review({bills:[bill('Rent',20000)],income});
  const goal={id:'reserve',savedCents:0,targetCents:100000,dueDate:today,
    budget:{start:today,initialCents:0,rateCents:100000}};
  state.goalPlans=[{source:'live',checking:'cash',plan:{items:[goal]}}];
  const run=()=>buildAdvice({state,feed,accounts:state.accounts,now});
  const extra=debit('bad',1000.5,{pending:true,merchant:'Shop'});
  feed.transactions.push(extra);
  const held=await run();
  assert.equal(held.status,'hold');
  assert.match(held.issues[0],/budget totals/);
  assert.equal(held.previewOnly,false);
  assert.equal(held.previewForecast,null);
  assert.equal(held.forecast,null);
  assert.equal(held.paycheck,null);
  assert.equal(held.goalFunding,null);
  assert.deepEqual(suggested(held),[]);
  assert.equal(held.actions[0].reason,held.issues[0]);
  for(const field of ['savingsCents','investingCents','debtCents','monthlyFunRemainingCents','safeToSpendCents'])
    assert.equal(held[field],0);
  extra.amountCents=1001;
  const current=await run();
  assert.equal(current.status,'ready');
  assert.ok(current.safeToSpendCents>0 && current.paycheck);
  assert.equal(current.goalFunding.protectedCents,goal.targetCents);
  assert.deepEqual(suggested(current),['Rent']);
});

test('reserves beyond the visible forecast remain usable and include later obligations',async()=>{
  const bills=[bill('Rent',30000),bill('Insurance',68000,{dueDate:'2027-05-03'})];
  const {state,feed}=await review({bills});
  state.profile.nextPayday='2027-05-01';
  state.profile.essentialsCents=1000;
  const p=await buildAdvice({state,feed,accounts:state.accounts,now});
  assert.equal(p.status,'ready');
  assert.ok(p.forecast.days.at(-1).date<p.protectThrough);
  assert.equal(p.billsReservedCents,98000);
  assert.equal(p.forecast.days.reduce((n,d)=>n+d.billsCents,0),30000);
  assert.ok(budgetParts(p));
});
