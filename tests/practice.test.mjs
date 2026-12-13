import assert from 'node:assert/strict';
import test from 'node:test';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {api,runForTenant} from '../src/api.mjs';
import {recordReview,startHistory} from '../src/pilot-history.mjs';

const origin='https://planner.example';
const optIn={consent:true,source:'sample'};

async function good(response) {
  const r=await response, body=await r.json();
  assert.equal(r.status,200,JSON.stringify(body));
  assert.match(r.headers.get('cache-control'),/no-store/);
  return body;
}

function setup(t) {
  const env={DB:openDatabase(':memory:'),PENNYKEEL_IDENTITY_KEY:randomBytes(32).toString('base64url')};
  t.after(()=>env.DB.close());
  const call=(path,body,cookie,from=origin)=>api(new Request(origin+'/api/'+path,{
    method:body===undefined?'GET':'POST',
    headers:{origin:from,'content-type':'application/json',...(cookie?{cookie}:{})},
    body:body===undefined?undefined:JSON.stringify(body)
  }),env);
  async function household(email='member@example.test') {
    const signup=await call('auth/signup',{email,password:'Sample-only-test-credential-25'});
    const {user}=await good(signup);
    const cookie=signup.headers.get('set-cookie').split(';')[0];
    const send=(path,body,from)=>call(path,body,cookie,from);
    const read=async()=>JSON.parse(await env.DB.prepare('SELECT snapshot FROM households WHERE member_id=?')
      .bind(user.id).first('snapshot'));
    const review=()=>runForTenant(env,user.id,{automatic:true});
    await good(send('profile',{name:'Private demo household',essentialsCents:28000,cushionCents:10000,
      timeZone:'UTC',goal:'balanced',horizonDays:14,nextPayday:new Date(Date.now()+28*86400000).toISOString().slice(0,10)}));
    const sample=await good(send('connect',{scenario:'steady',consent:true}));
    return {send,review,read,sample};
  }
  return {env,household,call};
}

test('practice review requires separate consent and an authenticated same-origin request',async t=>{
  const {household,call}=setup(t);
  assert.equal((await call('pilot')).status,401);
  assert.equal((await call('pilot/start',optIn)).status,401);
  const {send,read,review}=await household();
  await review();
  const initial=await good(send('pilot'));
  assert.equal(initial.available,true);
  assert.equal(initial.sample,true);
  assert.equal(initial.mode,null);
  assert.equal(initial.history,null);
  assert.equal((await send('pilot/start',optIn,'https://another.example')).status,403);
  for(const body of [{source:'sample'},{...optIn,consent:false},{...optIn,consent:'true'}]) {
    const r=await send('pilot/start',body);
    assert.ok(r.status>=400 && r.status<500);
  }
  assert.equal((await good(send('pilot'))).history,null);
  assert.ok(!(await read()).reviewTrial);
});

test('practice review cannot fall back to unencrypted history when the server key is missing',async t=>{
  const {household,env}=setup(t);
  delete env.PENNYKEEL_IDENTITY_KEY;
  const {send,read}=await household();
  const status=await good(send('pilot'));
  assert.equal(status.available,false);
  assert.equal(status.history,null);
  assert.ok((await send('pilot/start',optIn)).status>=400);
  assert.ok(!(await read()).reviewTrial);
});

test('sample history is encrypted, isolated per household and updated by scheduled reviews',async t=>{
  const {household}=setup(t);
  const {send,read,review,sample}=await household();
  const other=await household('neighbor@example.test');
  await good(send('pilot/start',optIn));
  await review();
  const before=await good(send('pilot'));
  assert.equal(before.mode,'sample');
  assert.equal(before.history.active,true);
  assert.equal(before.history.daysReviewed,1);
  assert.equal(before.history.source,'sample');
  assert.equal(before.history.latest.availableCents,sample.decision.availableCents);
  assert.ok(Number.isSafeInteger(before.history.latest.expectedCloseCents));
  const encrypted=(await read()).reviewTrial;
  assert.equal(typeof encrypted,'string');
  assert.match(encrypted,/^v1\.[\w-]+\.[\w-]+$/);
  assert.equal((await good(other.send('pilot'))).history,null);
  const state=await good(send('state'));
  assert.equal(state.reviewTrial,undefined);
  assert.ok(!JSON.stringify(state).includes(encrypted));
  const bill=sample.bills[0];
  const event=async kind=>{
    await good(send('bank/sample-event',{eventId:'trial-'+kind,billId:bill.id,kind,source:'sample'}));
    await review();
    const {history}=await good(send('pilot'));
    assert.equal(history.daysReviewed,1);
    assert.equal(history.latest.expectedCloseCents,before.history.latest.expectedCloseCents);
    assert.ok(!JSON.stringify(history).includes(bill.label));
    assert.ok(!JSON.stringify(history).includes(bill.id));
    return history;
  };
  const pending=await event('pending');
  assert.equal(pending.latest.pending,1);
  assert.equal(pending.latest.availableCents,before.history.latest.availableCents-bill.amountCents);
  const posted=await event('post');
  assert.equal(posted.latest.matched,1);
  assert.equal(posted.latest.pending,0);
  assert.equal(posted.latest.availableCents,pending.latest.availableCents);
  const returned=await event('return');
  assert.equal(returned.latest.returned,1);
  assert.equal(returned.latest.matched,0);
  assert.equal(returned.latest.availableCents,before.history.latest.availableCents);
  assert.match(returned.changes.join(' '),/returned/);
  assert.equal((await good(other.send('pilot'))).history,null);
});

test('erase requires confirmation, removes history and prevents its recreation on refresh',async t=>{
  const {household}=setup(t);
  const {send,read,review}=await household();
  await good(send('pilot/start',optIn));
  const denied=await send('pilot/erase',{confirm:false});
  assert.ok(denied.status>=400 && denied.status<500);
  assert.ok((await read()).reviewTrial);
  await good(send('pilot/erase',{confirm:true}));
  assert.ok(!(await read()).reviewTrial);
  await review();
  assert.equal((await good(send('pilot'))).history,null);
  assert.equal((await good(send('state'))).planning.source,'sample');
});

test('disconnecting even a disposable sample purges practice history',async t=>{
  const {household}=setup(t);
  const {send,read,review}=await household('sample-'+crypto.randomUUID()+'@example.invalid');
  await good(send('pilot/start',optIn));
  assert.ok((await read()).reviewTrial);
  await good(send('disconnect',{}));
  assert.ok(!(await read()).reviewTrial);
  assert.equal((await good(send('pilot'))).history,null);
  await good(send('connect',{scenario:'steady',consent:true}));
  await review();
  assert.equal((await good(send('pilot'))).history,null);
});

test('a live history never imports a sample or sandbox plan',()=>{
  const now='2027-04-01T11:00:00Z';
  const history=startHistory({profile:{timeZone:'UTC'},planning:{source:'live'}},now);
  for(const source of ['sample','plaid']) recordReview(history,{source},now);
  assert.equal(history.reviews.length,0);
  recordReview(history,{source:'live',observedAt:now,availableCents:50000,status:'hold'},now);
  assert.equal(history.reviews[0].availableCents,50000);
});
