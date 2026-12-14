import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

test('standalone HTTP entry serves the app and an isolated household without provider credentials',async t=>{
  const child=spawn(process.execPath,['local/server.mjs'],{
    cwd:new URL('../',import.meta.url),
    env:{PORT:'0', HOST:'127.0.0.1', PENNYKEEL_DB:':memory:'},
    stdio:['ignore','pipe','pipe'],
  });
  t.after(async()=>{ if(child.exitCode!==null||child.signalCode!==null)return;const exit=once(child,'exit');child.kill();await exit; });
  const location=await new Promise((resolve,reject)=>{
    let stdout='',stderr='';
    child.stderr.on('data',data=>{stderr+=data});
    child.once('exit',()=>reject(Error('Startup failed: '+stderr)));
    child.stdout.on('data',data=>{
      stdout+=data;
      const match=/http:\/\/127\.0\.0\.1:\d+/.exec(stdout);
      if(match)resolve(match[0]);
    });
  });
  const start=await fetch(location);
  assert.equal(start.status,200);
  assert.match(await start.text(),/PennyKeel/i);
  assert.ok(start.headers.get('content-security-policy'));
  for (const asset of ['app.js','plan-status.mjs','mobile.mjs','bill-status.mjs','penney.mjs','purchase-date.mjs','purchase.mjs','autopay.mjs','activity.mjs','budget.mjs','ai-privacy.mjs','forecast.mjs','projection.mjs','spending.mjs','payday.mjs','bank-refresh.mjs',
      'spending-chat.mjs','goal-chat.mjs','savings-time.mjs','household-chat.mjs','pay-history.mjs','pay-history-chat.mjs','priority-chat.mjs','outlook.mjs','roadmap.mjs','saving.mjs',
      'coach-editor.mjs','coach-voice.mjs','paycheck.mjs','alerts.mjs','push-client.mjs','alerts-sw.js',
      'credit-plan.mjs','credit-view.mjs','credit-editor.mjs']) {
    const response=await fetch(location+'/'+asset);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/javascript/);
  }
  const creditStyle=await fetch(location+'/credit.css');
  assert.equal(creditStyle.status,200);
  assert.match(creditStyle.headers.get('content-type'),/text\/css/);
  const denied=await fetch(location+'/api/state');
  assert.equal(denied.status,401);
  const req=async(path,body,cookie)=>{
    const headers={Origin:location,'Content-Type':'application/json'};
    if(cookie)headers.Cookie=cookie;
    return fetch(location+path,{method:'POST',body:JSON.stringify(body),headers});
  };
  const auth=await req('/api/auth/signup',{email:'smoke@example.test',password:'A-demo-only-passphrase-28'});
  assert.equal(auth.status,200);
  const cookie=auth.headers.get('set-cookie').split(';')[0];
  const fixture=await req('/api/connect',{scenario:'steady',consent:true},cookie);
  assert.equal(fixture.status,200);
  const profile=await req('/api/profile',{name:'Smoke household',essentialsCents:35000,cushionCents:15000,horizonDays:14,goal:'balanced'},cookie);
  assert.equal(profile.status,200);
  const preview=await req('/api/run',{},cookie);
  assert.equal(preview.status,200);
  const workspace=await preview.json();
  assert.equal(workspace.decision.engine,'policy');
  assert.equal(workspace.decision.status,'ready');
  assert.equal(workspace.decision.forecast.days.length,90);
  assert.equal(workspace.decision.forecast.pattern?.cadence,'monthly');
  assert.equal((await req('/api/mandate',{enabled:true},cookie)).status,410);
  const bank=await fetch(location+'/api/bank/feed?source=sample',{headers:{Cookie:cookie}});
  assert.equal(bank.status,200);
  assert.ok((await bank.json()).candidates.length>0);
  const enrollment=await req('/api/credit/enroll',{mode:'demo',consent:true,alertsEnabled:true},cookie);
  assert.equal(enrollment.status,200);
  assert.equal((await enrollment.json()).connected,true);
  const credit=await req('/api/credit/demo-update',{},cookie);
  assert.equal(credit.status,200);
  assert.ok((await credit.json()).flags.some(row=>row.type==='past_due'));
  const revoked=await req('/api/credit/disconnect',{},cookie);
  assert.equal((await revoked.json()).connected,false);
  assert.ok(workspace.decision.actions.some(row=>row.decision==='pay'));
  const signout=await req('/api/auth/signout',{},cookie);
  assert.equal(signout.status,200);
  assert.equal((await fetch(location+'/api/state',{headers:{Cookie:cookie}})).status,401);
});
