import test from 'node:test';
import assert from 'node:assert/strict';
import {editGoals,allocateGoals,publicGoals} from '../src/goals.mjs';
import {goalPace} from '../public/saving.mjs';
import {budgetParts} from '../public/budget.mjs';
import {api} from '../src/api.mjs';
import {openDatabase} from '../local/database.mjs';

const stateFor=()=>({planning:{confirmed:true,source:'sample',primaryAccountId:'x'},profile:{timeZone:'America/New_York'}});
const ready=()=>({status:'ready',monthlyFunRemainingCents:40000,monthlyFunCents:42000,monthlyFunSpentCents:2000,
  safeToSpendCents:10000,savingsCents:20000,investingCents:10000,debtCents:3000,
  futureReserveCents:4500,billsReservedCents:100000,pendingOutflowCents:10000,creditPaymentsReservedCents:0,
  essentialsCents:40000,cushionCents:25000,availableCents:252500,shortfallCents:0});
const start='2027-01-31';
function save(state,changes={},day=start) {
  editGoals(state,{action:'save',source:'sample',checking:'x',version:publicGoals(state).version,id:'',
    label:'Trip',targetCents:400000,savedCents:0,dueDate:'2027-07-31',...changes},day+'T19:00:00Z');
  return publicGoals(state).items.find(i=>i.label===(changes.label||'Trip'));
}
function apply(s,day=start,patch={}) {
  const p={...ready(),...patch};
  allocateGoals(s,p,day);
  return p;
}
test('budget protection is opt-in and funds goals once without changing required reserves',()=>{
  const state=stateFor();
  const g=save(state);
  assert.deepEqual(apply(state),ready());
  save(state,{id:g.id,protect:true});
  const after=apply(state);
  assert.equal(after.goalFunding.protectedCents,66667);
  assert.equal(after.savingsCents,66667);
  assert.equal(after.investingCents,0);
  assert.equal(after.monthlyFunRemainingCents,3333);
  assert.equal(after.safeToSpendCents,833);
  assert.equal(budgetParts(after).total,ready().availableCents);
  for(const k of ['availableCents','billsReservedCents','pendingOutflowCents','essentialsCents','debtCents','futureReserveCents','cushionCents'])
    assert.equal(after[k],ready()[k]);
  assert.equal(apply(state,start,{paydayReview:true}).goalFunding,undefined);
  state.planning.primaryAccountId='y';
  assert.deepEqual(apply(state),ready());
  state.planning.primaryAccountId='x';
  save(state,{id:g.id,protect:false});
  assert.deepEqual(apply(state),ready());
});
test('monthly targets credit saved progress, retain the original day across February and cap at the remaining amount',()=>{
  const state=stateFor();
  const goal=save(state,{protect:true});
  save(state,{id:goal.id,savedCents:66667},'2027-02-04');
  assert.equal(apply(state,'2027-02-27').goalFunding.protectedCents,0);
  assert.equal(apply(state,'2027-02-28').goalFunding.protectedCents,66667);
  assert.equal(apply(state,'2027-03-30').goalFunding.protectedCents,66667);
  assert.equal(apply(state,'2027-03-31').goalFunding.gapCents,63334);
  save(state,{id:goal.id,savedCents:399999},'2027-07-30');
  assert.equal(apply(state,'2027-07-31').goalFunding.protectedCents,1);
  save(state,{id:goal.id,savedCents:400000},'2027-07-31');
  assert.deepEqual(apply(state,'2027-07-31'),ready());
  assert.equal(goalPace({targetCents:34000,savedCents:0,dueDate:'2027-03-03'},start).monthlyCents,31000);
});
test('earliest deadline gets first claim and oversubscribed goals never draw on essentials',()=>{
  const state=stateFor();
  const trip=save(state,{protect:true});
  const repair=save(state,{label:'Repair',protect:true,targetCents:40000,dueDate:'2027-02-20'});
  const after=apply(state);
  assert.deepEqual(after.goalFunding.rows,[
    {id:repair.id,requestedCents:40000,protectedCents:40000},
    {id:trip.id,requestedCents:66667,protectedCents:30000}]);
  assert.equal(after.goalFunding.gapCents,36667);
  assert.equal(after.safeToSpendCents,0);
  assert.equal(budgetParts(after).total,ready().availableCents);
});

test('a saved split estimate close to prior pay survives refresh and requires matching evidence for a separate check',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2026-12-13T22:00:00Z')});
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  const origin='https://workspace.example';
  const headers={'content-type':'application/json',origin};
  async function send(path,body,status=200) {
    const r=await api(new Request(origin+'/api/'+path,{method:body?'POST':'GET',headers,body:JSON.stringify(body)}),env);
    const output=await r.json();
    assert.equal(r.status,status,path+' '+(output.error||''));
    if(path==='auth/signup'){
      headers.cookie=r.headers.get('set-cookie').split(';')[0];
      headers['X-PennyKeel-Member']=output.user.id;
    }
    return output;
  }
  await send('auth/signup',{email:'household@sample.test',password:'a private demo passphrase'});
  await send('profile',{name:'Example',horizonDays:22,goal:'stability',essentialsCents:10000,cushionCents:40000,timeZone:'America/New_York',nextPayday:'2027-01-01'});
  await send('connect',{scenario:'steady',consent:true});
  const before=await send('state');
  const bank=await send('bank/feed');
  const date='2026-12-15', primaryAccountId=before.planning.primaryAccountId;
  await send('coach',{tab:'income',version:0,expectedSource:'sample',expectedChecking:primaryAccountId,
    expectedPayday:before.profile.nextPayday,expectedAsOf:bank.asOf,
    income:{date,followingDate:'2026-12-30',baseCents:230000,commissionCents:87500,otherCents:0}});
  const saved=await send('state');
  assert.equal(saved.decision.paydayOverlap.date,date);
  assert.equal(saved.decision.paydayReview,true);
  const prior=bank.payday.sources[0].deposits[0];
  const form={source:'sample',primaryAccountId,asOf:bank.asOf,reviewIds:[],nextPayday:date,expectedPayday:date,
    coachVersion:saved.coach.version,previousDate:prior.date,previousDepositId:prior.id,separatePay:true};
  for(const patch of [{coachVersion:0},{previousDepositId:'different'},{previousDate:'2026-12-10'},{asOf:'stale'},{nextPayday:'2026-12-16'}])
    await send('payday',{...form,...patch},409);
  await send('profile',{...before.profile,previousSettings:before.profile,coachVersion:0},409);
  await send('profile',{...saved.profile,previousSettings:{...saved.profile,cushionCents:3},coachVersion:saved.coach.version},409);
  await send('payday',{...form,coachVersion:0,separatePay:false,nextPayday:'2026-12-20'},409);
  await send('payday',form);
  const after=await send('state');
  assert.ok(!after.decision.paydayReview);
  assert.equal(after.decision.paycheck.date,date);
  assert.equal(after.decision.paycheck.incomeCents,317500);
  assert.equal(after.decision.availableCents,before.decision.availableCents);
  await send('payday',form,409);
});
