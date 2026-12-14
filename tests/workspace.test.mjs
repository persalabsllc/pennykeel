import assert from 'node:assert/strict';
import test from 'node:test';
import {api} from '../src/api.mjs';
import {openDatabase} from '../local/database.mjs';
import {planLifetime,holdForUpdate} from '../public/bank-refresh.mjs';
import {spendingStatus} from '../public/plan-status.mjs';
import {todayPage} from '../public/mobile.mjs';

const start='2027-01-01T04:58:00.000Z';
async function session(t){
  t.mock.timers.enable({apis:['Date'],now:Date.parse(start)});
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  const origin='https://workspace.example';
  const headers={origin,'content-type':'application/json'};
  async function send(path,body) {
    const res=await api(new Request(origin+'/api/'+path,{method:body?'POST':'GET',headers,body:JSON.stringify(body)}),env);
    assert.equal(res.status,200,path);
    const data=await res.json();
    if(data.user) {
      headers.cookie=res.headers.get('set-cookie').split(';')[0];
      headers['X-PennyKeel-Member']=data.user.id;
    }
    return data;
  }
  await send('auth/signup',{email:'case@example.test',password:'A private testing passphrase 32'});
  await send('profile',{name:'Example',timeZone:'America/New_York',horizonDays:14,
    goal:'balanced',essentialsCents:10000,cushionCents:20000});
  await send('connect',{scenario:'variable',consent:true});
  return async()=>{
    const {workspace,...state}=await send('state?include=workspace');
    return {state,plan:state.decision,bank:workspace.bank};
  };
}

test('a household crosses midnight without carrying yesterday’s plan or resetting the bank timestamp',async t=>{
  const load=await session(t);
  const {state,plan,bank}=await load();
  assert.equal(state.bills[0].dueDate,'2026-12-31');
  assert.equal(state.profile.nextPayday,'2027-01-14');
  assert.equal(bank.payday.through,'2026-12-31');
  assert.equal(plan.forecast.days[0].date,bank.payday.through);
  assert.equal(planLifetime(plan,bank,state),120000);
  t.mock.timers.tick(120000);
  const next=await load();
  assert.equal(next.bank.payday.through,'2027-01-01');
  assert.equal(next.plan.forecast.days[0].date,next.bank.payday.through);
  assert.equal(next.plan.observedAt,plan.observedAt);
  assert.equal(planLifetime(next.plan,next.bank,state),13*60000);
  assert.equal(planLifetime(plan,next.bank,state),0);
  assert.equal(spendingStatus({...next,bank}),'bank');
  assert.equal(spendingStatus(next),'ready');
});

test('one cent, mismatched account, new payroll and an interrupted refresh all suppress the cash decision',async t=>{
  const context=await (await session(t))();
  const {plan,bank}=context;
  const stateFor=changes=>spendingStatus({...context,plan:{...plan,...changes}});
  assert.equal(stateFor({}),'ready');
  assert.equal(stateFor({investingCents:plan.investingCents+1}),'inconsistent');
  assert.equal(stateFor({paycheckHold:'Check this deposit'}),'income');
  assert.equal(stateFor({creditHoldReasons:['Confirm balance']}),'credit');
  assert.equal(stateFor({status:'hold'}),'plan');
  assert.equal(stateFor({previewOnly:true}),'bank');
  assert.equal(spendingStatus({...context,waiting:true}),'bank');
  assert.equal(spendingStatus({...context,bank:{...bank,payday:{...bank.payday,accountId:'elsewhere'}}}),'bank');
  assert.equal(spendingStatus({...context,bank:{...bank,payday:{...bank.payday,newIds:['pay']}}}),'payday');
  const held=holdForUpdate({...plan,goalFunding:{protectedCents:35000}},false);
  assert.equal(held.goalFunding,null);
  assert.equal(held.previewForecast,null);
  assert.equal(stateFor(held),'bank');
});

test('Today directs a missing or past payday to the date form, not another bank refresh',async t=>{
  const c=await (await session(t))();
  const ui={esc:String,usd:String,when:String,action:String,nav:(_,text)=>text};
  for(const nextPayday of [null,'2026-12-19']) {
    c.state.profile.nextPayday=nextPayday;
    const html=todayPage({...c,plan:{...c.plan,status:'hold',forecast:null,paycheck:null},
      ready:false,waiting:false,billRows:[],now:new Date(start)},ui);
    assert.match(html,/Set next payday/);
    assert.doesNotMatch(html,/Check your connection|Updating…/);
  }
});
