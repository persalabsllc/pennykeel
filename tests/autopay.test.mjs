import test from 'node:test';
import assert from 'node:assert/strict';
import {openDatabase} from '../local/database.mjs';
import {getSnapshot,saveSnapshot} from '../src/store.mjs';
import {api} from '../src/api.mjs';
import {runScheduled} from '../src/schedule.mjs';
import {runPaymentPractice,practiceProcessor} from '../src/autopay.mjs';

const day='2027-01-31', instant=day+'T18:00:00Z', sync={action:'sync'};
const origin='https://practice.example';
async function fixture(t) {
  const db=openDatabase(':memory:');
  t.after(()=>db.close());
  const env={DB:db,FETCH:()=>{throw Error('No network in practice');}};
  const signup=await api(new Request(origin+'/api/auth/signup',{method:'POST',headers:{origin,'Content-Type':'application/json'},
    body:JSON.stringify({email:'member@example.invalid',password:'Sample-only-Password'})}),env);
  const {id}= (await signup.json()).user;
  const cookie=signup.headers.get('set-cookie').split(';')[0];
  const request=(data,member=id,from=origin)=>api(new Request(origin+'/api/autopay/practice',{
    method:data?'POST':'GET',headers:{origin:from,'Content-Type':'application/json','x-pennykeel-member':member,cookie},
    body:data?JSON.stringify(data):undefined
  }),env);
  const run=(command,provider,now=instant)=>runPaymentPractice(db,id,now,command,provider);
  const snapshot=async()=>JSON.parse(await db.prepare('SELECT snapshot FROM households WHERE member_id=?').bind(id).first('snapshot'));
  return {db,id,env,run,request,snapshot};
}
const cmd=(view,data)=>({practice:true,day:view.today,version:view.version,...data});
const authorize=(view,opts={})=>cmd(view,{action:'authorize',id:'mortgage',payee:'Harbor Home Loans',date:view.today,count:3,amountCents:120055,approved:true,funding:view.funding,...opts});
const jump=(run,result)=>run(cmd(result,{action:'advance',date:result.nextDay}));
const first=view=>view.schedules[0].items[0].status;

test('explicit per-bill practice approval, scoped member, sanitized fixtures and stale request protection',async t=>{
  const {request,snapshot}=await fixture(t);
  const before=await snapshot();
  const view=await (await request()).json();
  assert.equal((await request(authorize(view),'other')).status,401);
  assert.equal((await request(authorize(view),undefined,'https://other.example')).status,403);
  for(const changes of [{approved:false},{practice:false},{id:'my loan'},{payee:'Different loan'},{funding:'live'},{source:'live'},{count:2},{amountCents:0},{date:'2027-13-99'},{count:'3'}])
    assert.equal((await request(authorize(view,changes))).status,400);
  const post=await request(authorize(view));assert.equal(post.status,200);
  const result=await post.json();assert.equal(first(result),'submitted');
  assert.doesNotMatch(JSON.stringify(result),/authorization|receipt|signature|key/);
  assert.equal((await request(authorize(view))).status,409);
  assert.equal((await request(authorize(result))).status,409);
  const {paymentPractice,...after}=await snapshot();
  assert.equal(paymentPractice.schedules.length,1);
  assert.deepEqual(after,before);
});
test('three monthly submissions clamp month end and count an accepted amount exactly once across all events',async t=>{
  const {run}=await fixture(t);
  let view=await run(authorize(await run()));
  assert.deepEqual(view.schedules[0].items.map(i=>i.submitDate),[day,'2027-02-28','2027-03-31']);
  assert.equal(view.reservedCents,360165);
  const free=view.remainingCents;
  for(let n=0;n<3;n++) {
    if(n>0) view=await jump(run,view);
    for(const status of ['submitted','pending','posted','credited']) {
      if(status!=='submitted') view=await jump(run,view);
      assert.equal(view.schedules[0].items[n].status,status);
      assert.equal(view.remainingCents,free);
    }
  }
  assert.equal(view.nextDay,null);
  assert.deepEqual(view.schedules[0].items[0].events.map(e=>e.status),['submitted','pending','posted','credited']);
  assert.equal(view.checkingCents,472500-360165);
  assert.equal(view.reservedCents,0);
});
test('posted return restores reserve and stops later occurrences, with no duplicate after replay',async t=>{
  const {run}=await fixture(t);
  let v=await run(authorize(await run()));
  v=await jump(run,await jump(run,v));
  assert.equal(v.checkingCents,472500-120055);
  const command=cmd(v,{action:'return',id:'mortgage',date:day});
  const result=await run(command);
  assert.equal(result.checkingCents,472500);
  assert.equal(result.remainingCents,v.remainingCents);
  assert.deepEqual(result.schedules[0].items.map(i=>i.status),['returned','stopped','stopped']);
  await assert.rejects(run(command),{code:409});
  assert.equal(first(await run(sync)),'returned');
});
test('a stopped schedule prevents new submissions without undoing accepted money or its debit',async t=>{
  const {run}=await fixture(t);
  const v=await run(authorize(await run()));
  const stopped=await run(cmd(v,{action:'stop',id:'mortgage'}));
  assert.equal(first(stopped),'submitted');
  assert.equal(stopped.schedules[0].items[1].status,'stopped');
  assert.equal(first(await jump(run,stopped)),'pending');
});
test('the cron tick owns a due occurrence once, including after concurrent requests',async t=>{
  const {run,env}=await fixture(t);
  const v=await run(authorize(await run(),{date:'2027-02-01',count:1}));
  assert.equal(first(v),'scheduled');
  const tick=()=>runScheduled(env,{clock:()=>Date.parse('2027-02-01T18:00:00Z'),refreshCredit:async()=>{}});
  await Promise.all([tick(),tick()]);
  const result=await run();assert.equal(first(result),'submitted');
  await tick();
  assert.equal((await run()).version,result.version);
  assert.equal(result.reservedCents,120055);
});
test('revoked, uncovered, missed and unverified instructions never submit',async t=>{
  const {run,db,id}=await fixture(t);
  const loan=await run(authorize(await run(),{date:'2027-02-01'}));
  const car=await run(authorize(loan,{id:'car',payee:'Bay Auto Finance',amountCents:42500,count:1}));
  assert.equal(car.schedules[1].items[0].status,'short');
  const stopped=await run(cmd(car,{action:'stop',id:'mortgage'}));
  assert.equal(first(stopped),'stopped');
  let next=await run(cmd(stopped,{action:'reset',approved:true}));
  next=await run(authorize(next),null);
  assert.equal(first(next),'blocked');
  next=await run(cmd(next,{action:'reset',approved:true}));
  next=await run(authorize(next,{date:'2027-02-01'}));
  next=await run(sync,undefined,'2027-02-02T18:00:00Z');
  assert.equal(first(next),'missed');
  next=await run();
  next=await run(cmd(next,{action:'reset',approved:true}));
  next=await run(authorize(next,{date:'2027-02-01'}));
  await db.prepare("UPDATE households SET snapshot=json_set(snapshot,'$.paymentPractice.schedules[0].authorization','forged') WHERE member_id=?").bind(id).run();
  assert.equal(first(await jump(run,next)),'blocked');
});
test('lost replies recover only by authenticated lookup and duplicate requests never resubmit',async t=>{
  const {run,snapshot}=await fixture(t);
  let sent=0,receipt;
  const fault=sign=>({...practiceProcessor(sign),submit:async req=>{
    assert.equal((await snapshot()).paymentPractice.schedules[0].items[0].status,'attempt');
    sent++;receipt=await practiceProcessor(sign).submit(req);throw Error('reply lost');
  },lookup:()=>receipt});
  const input=authorize(await run());
  const v=await run(input,fault);
  assert.equal(first(v),'unknown');
  assert.equal(v.reservedCents,360165);
  const forged=await run(sync,sign=>({...practiceProcessor(sign),lookup:()=>({...receipt,signature:'fabricated'})}));
  assert.equal(first(forged),'unknown');
  const resolved=await run(sync,fault);
  assert.equal(first(resolved),'submitted');
  assert.equal(sent,1);
});
test('payment practice never exposes or overwrites private review data and cannot grant live submission', async t=>{
  const {db,id,request,snapshot}=await fixture(t);
  const fakeReview={phase:'active',box:'encrypted-fixture-binary'};
  await db.prepare("UPDATE households SET snapshot=json_set(snapshot,'$.privateBank',json(?)) WHERE member_id=?")
    .bind(JSON.stringify(fakeReview),id).run();
  const v=await (await request()).json();
  const response=await request(authorize(v,{date:v.today,count:1}));
  const result=await response.json();
  assert.equal(response.status,200);
  assert.equal(first(result),'submitted');
  assert.doesNotMatch(JSON.stringify(result),/privateBank|encrypted-fixture-binary/);
  const {privateBank,receipts,bills,accounts}=await snapshot();
  assert.deepEqual(privateBank,fakeReview);
  assert.deepEqual([receipts,bills,accounts],[[],[],[]]);
});

test('interleaved plan and practice writes preserve both without invalidating a plan snapshot',async t=>{
  const {db,id,run,snapshot}=await fixture(t);
  const {state,revision}=await getSnapshot(db,id);
  const submitted=await run(authorize(await run()));
  const latest=await getSnapshot(db,id);
  assert.equal(latest.revision,revision);
  assert.equal(Object.hasOwn(latest.state,'paymentPractice'),false);
  const ledger=(await snapshot()).paymentPractice;
  state.profile.name='Updated plan';
  await saveSnapshot(db,id,revision,{...state,paymentPractice:{version:0}});
  assert.deepEqual((await snapshot()).paymentPractice,ledger);
  assert.equal(first(await jump(run,submitted)),'pending');
  const after=await getSnapshot(db,id);
  assert.equal(after.state.profile.name,'Updated plan');
  assert.equal(after.revision,revision+1);
  await assert.rejects(saveSnapshot(db,id,revision,state),{code:409});
});
