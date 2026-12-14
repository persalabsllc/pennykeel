import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../local/database.mjs';
import { api } from '../src/api.mjs';
import { editGoals,publicGoals } from '../src/goals.mjs';
import { goalPace,addMonths,localDate } from '../public/saving.mjs';

const now='2026-12-14T01:00:00Z';
const sample={id:'',source:'sample',checking:'A',version:0,label:'Family vacation',targetCents:400000,savedCents:0,dueDate:'2027-06-13',action:'save'};

test('target pace uses household calendar, end of month, completion and overdue',()=>{
  const today=localDate({timeZone:'America/New_York'},new Date(now));
  assert.equal(today,'2026-12-13');
  assert.equal(addMonths(today,6),sample.dueDate);
  assert.equal(addMonths('2028-01-31',1),'2028-02-29');
  assert.equal(goalPace(sample,today).monthlyCents,66667);
  assert.equal(goalPace({...sample,savedCents:100000},today).monthlyCents,50000);
  assert.equal(goalPace({...sample,dueDate:'2026-12-17'},today).weeklyCents,400000);
  assert.equal(goalPace({...sample,savedCents:400000},'2027-06-14').overdue,false);
  assert.equal(goalPace(sample,'2027-06-14').overdue,true);
});

test('goal books separate checking accounts and reject stale or malformed edits',()=>{
  const state={profile:{timeZone:'UTC'},planning:{source:'sample',primaryAccountId:'A',confirmed:true}};
  for(const row of [{dueDate:'2027-02-29'},{dueDate:'2026-12-13'},{targetCents:0},{savedCents:500000},{savedCents:0.5},{label:' '},{id:'other'},{checking:'B'},{source:'live'}])
    assert.throws(()=>editGoals(state,{...sample,...row},now));
  editGoals(state,sample,now);
  assert.throws(()=>editGoals(state,sample,now),/changed/);
  state.planning.primaryAccountId='B';
  assert.deepEqual(publicGoals(state).items,[]);
  state.planning.primaryAccountId='A';
  assert.equal(publicGoals(state).items.length,1);
});

test('editing and deleting a saved target cannot change cash or create a payment',async t=>{
  const env={DB:openDatabase(':memory:')};
  t.after(()=>env.DB.close());
  const origin='https://workspace.example';
  let cookie='',member='';
  const req=(path,body)=>api(new Request(origin+'/api/'+path,{method:body?'POST':'GET',
    headers:{origin,cookie,'content-type':'application/json','X-PennyKeel-Member':member},
    body:body?JSON.stringify(body):undefined}),env);
  const res=await req('auth/signup',{email:'goals@example.test',password:'temporary test passphrase'});
  cookie=res.headers.get('set-cookie').split(';')[0];
  member=(await res.json()).user.id;
  await req('profile',{name:'Example',essentialsCents:30000,cushionCents:50000,horizonDays:30,goal:'stability'});
  const first=await (await req('connect',{scenario:'steady',consent:true})).json();
  const edit={...sample,checking:first.planning.primaryAccountId,dueDate:addMonths(localDate(first.profile),6)};
  const put=async body=>{
    const r=await req('goals',body);assert.equal(r.status,200);
    const state=await (await req('state')).json();
    for(const key of ['availableCents','savingsCents','safeToSpendCents','billsReservedCents'])
      assert.equal(state.decision[key],first.decision[key]);
    assert.deepEqual(state.bills,first.bills);
    return state.goals;
  };
  const added=await put(edit);
  assert.equal(added.version,1);
  const {id}=added.items[0];
  assert.equal((await req('goals',edit)).status,409);
  const progress=await put({...edit,id,savedCents:50000,version:1});
  assert.equal(progress.items[0].savedCents,50000);
  const reserve=await put({...edit,action:'reserves',months:6,emergencyCents:150000,version:2});
  assert.equal(reserve.months,6);
  const final=await put({...edit,id,action:'remove',version:3});
  assert.deepEqual(final.items,[]);
  assert.equal(final.emergencyCents,150000);
});
