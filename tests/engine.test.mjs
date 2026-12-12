import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../src/engine.mjs';
import { decide } from '../src/model.mjs';

const now = '2032-08-10T12:00:00Z';
const later = '2032-08-10T12:20:00Z';
const state = () => ({
  profile: { name: 'Fictional tenant', essentialsCents: 25000, cushionCents: 17000, horizonDays: 15, goal: 'balanced' },
  accounts: [{ id: 'ch', kind: 'checking', availableCents: 117000, observedAt: now },
    { id: 'sa', kind: 'savings', availableCents: 1000, observedAt: now }],
  bills: [], mandate: { enabled: true, limitCents: 70000, allowSavings: true, allowInvesting: true, allowFun: true }
});
const bill = (id, amountCents, extra = {}) => ({ id, label: 'Example utility', amountCents, dueDate: '2032-08-10',
  priority: 'essential', status: 'open', reflected: false, verified: true, provider: 'sandbox', ...extra });
const decision = (s, id, at = now) => calculate(s, at).actions.find(a => a.billId === id);
const cents = (...values) => values.reduce((a,b) => a+b,0);

test('verified due bills can be funded with scheduled withdrawals and other reserves protected', () => {
  const s = state(); s.bills = [bill('power', 19000), bill('check', 25000, { status: 'issued', dueDate: '2032-11-01' })];
  const r = calculate(s, now);
  assert.equal(r.status, 'pay_bills'); assert.equal(r.committedCents, 44000);
  assert.equal(r.discretionaryCents, 0); assert.equal(decision(s, 'power').executionEligible, true);
  assert.equal(decision(s, 'check').decision, 'hold');
});

test('settlement and reconciliation are separate; a reflected withdrawal is never double-reserved', () => {
  const s = state();
  for (const status of ['scheduled', 'submitted', 'issued', 'paid']) {
    s.bills = [bill('rent', 12000, { status, reflected: false })];
    assert.equal(calculate(s, now).committedCents, 12000);
    s.bills[0].reflected = true;
    const r = calculate(s, now);
    assert.equal(r.committedCents, 0);
    assert.equal(r.discretionaryCents, status === 'paid' ? 75000 : 0);
  }
});

test('shortfall protects issued expenses and only proposes fully covered essential items', () => {
  const s = state();
  s.bills = [bill('food', 17000), bill('issued', 12000, { status:'issued', priority:'normal' }),
    bill('later', 89000, { priority:'normal', dueDate:'2032-08-20' })];
  assert.equal(calculate(s, now).status, 'shortfall'); assert.equal(decision(s,'food').decision, 'pay');
  s.accounts[0].availableCents = 70999;
  assert.equal(decision(s,'food').decision,'hold');
  assert.equal(calculate(s,now).allocation.funCents,0);
});

test('competing urgent bills cannot be overcommitted', () => {
  const s = state(); s.accounts[0].availableCents = 75000;
  s.bills = [bill('a',21000),bill('b',22000)];
  assert.equal(calculate(s,now).actions.filter(a=>a.decision==='pay').length,0);
});

test('unverified and conflicting payment evidence keep cash blocked', () => {
  const s = state(); s.bills = [bill('lease',60000,{verified:false})];
  assert.equal(decision(s,'lease').decision,'hold'); assert.equal(calculate(s,now).discretionaryCents,0);
  s.bills[0].reflected=true; assert.equal(calculate(s,now).status,'hold');
});

test('holds on stale, missing, future, invalid, or ambiguous source balances', () => {
  const s=state(); s.bills=[bill('p',900)];
  for (const t of [later,'2032-08-10T11:00:00Z','not-a-time']) {
    assert.equal(calculate(s,t).actions.filter(a=>a.decision==='pay').length,0);
  }
  s.accounts[0].availableCents=null;assert.equal(calculate(s,now).status,'hold');
  s.accounts[0].availableCents=80000;s.accounts.push({...s.accounts[0],id:'more'});
  assert.equal(calculate(s,now).status,'hold');
});

test('malformed, duplicate and missing inputs fail closed', () => {
  const s=state(); s.bills=[bill('a',12000),bill('a',5000)]; assert.equal(calculate(s,now).status,'hold');
  s.bills=[bill('a',-50)]; assert.equal(calculate(s,now).status,'hold');
  s.bills=[];s.profile.cushionCents=null; assert.equal(calculate(s,now).status,'hold');
  assert.equal(calculate(null,now).status,'hold');
});

test('portal, missing grant, and cap affect execution without hiding advice', () => {
  const s=state();s.bills=[bill('r',1000,{provider:'portal'})];
  assert.equal(decision(s,'r').decision,'pay');assert.equal(decision(s,'r').executionEligible,false);
  s.bills[0].provider='sandbox';s.mandate.enabled=false;
  assert.equal(decision(s,'r').decision,'pay');assert.equal(decision(s,'r').executionEligible,false);
  s.mandate.enabled=true;s.mandate.limitCents=999;assert.equal(decision(s,'r').executionEligible,false);
  s.mandate.limitCents=1000;assert.equal(decision(s,'r').executionEligible,true);
  s.mandate.billIds=[];assert.equal(decision(s,'r').executionEligible,false);
  s.mandate.billIds=['r'];assert.equal(decision(s,'r').executionEligible,true);
});

test('surplus and allocations respond to changing savings and goals; cash in savings never pays a bill', () => {
  const s=state();const r=calculate(s,now);assert.equal(r.discretionaryCents,75000);
  assert.equal(cents(...Object.values(r.allocation)),75000);
  s.accounts[1].availableCents=800000; const funded=calculate(s,now);
  assert.equal(funded.allocation.savingsCents,0);assert.ok(funded.allocation.investingCents>r.allocation.investingCents);
  s.profile.goal='stability';assert.equal(calculate(s,now).allocation.investingCents,0);
  s.mandate.allowFun=false;assert.equal(calculate(s,now).allocation.retainCents,75000);
  s.accounts[0].availableCents=100;s.bills=[bill('over',20000)];assert.equal(decision(s,'over').decision,'hold');
});

test('uses household date for lead windows around midnight UTC', () => {
  const s=state(), utc='2032-08-11T02:00:00Z'; s.accounts.forEach(a=>a.observedAt=utc);
  s.bills=[bill('window',5000,{dueDate:'2032-08-13'})];
  s.profile.timeZone='America/New_York';assert.equal(decision(s,'window',utc).decision,'reserve');
  s.profile.timeZone='UTC';assert.equal(decision(s,'window',utc).decision,'pay');
});

const sampleReply = extra => ({pay:[],savingsCents:0,investingCents:0,funCents:0,reason:'Keep cash available.',...extra});
function model(reply, hook = () => {}) {
  return {OPENAI_MODEL:'sample-model',OPENAI_API_KEY:'dummy',CLOCK:()=>0,FETCH:async(url,options)=>{
    hook(url,options);
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[
      {type:'output_text',text:JSON.stringify(reply)}]}]});
  }};
}

test('model proposes partial variable allocation using minimized input',async()=>{
  const s=state();const r=await decide(s,now,model(sampleReply({savingsCents:37001,funCents:921}),(_url,options)=>{
    const request=JSON.parse(options.body);assert.equal(request.store,false);
    assert.ok(!request.input.includes(s.profile.name));assert.equal(request.text.format.strict,true);
  }));
  assert.equal(r.engine,'model');assert.equal(r.allocation.retainCents,37078);assert.equal(r.allocation.funCents,921);
});

test('key-only configuration uses the default model and preserves an explicit model choice',async()=>{
  for(const selected of [undefined,'project-model']) {
    const settings=model(sampleReply(),(_url,options)=>{
      assert.equal(JSON.parse(options.body).model,selected ?? 'gpt-5.4-mini');
    });
    settings.OPENAI_MODEL=selected;
    assert.equal((await decide(state(),now,settings)).modelStatus,'validated');
  }
});

test('validated model can defer a fully funded bill and select another',async()=>{
  const s=state();s.bills=[bill('first',9000),bill('second',3000)];
  const r=await decide(s,now,model(sampleReply({pay:[1]})));
  assert.deepEqual(r.actions.map(a=>[a.decision,a.executionEligible]),[['hold',false],['pay',true]]);
});

test('rejects overspending, fractional and disabled buckets; never releases funds on error',async()=>{
  const s=state();s.mandate.allowInvesting=false;
  for(const fields of [{funCents:75001},{investingCents:1},{savingsCents:0.3},{funCents:30000,savingsCents:45001}]){
    const r=await decide(s,now,model(sampleReply(fields)));assert.equal(r.status,'hold');
    assert.equal(r.allocation.funCents+r.allocation.savingsCents,0);assert.equal(r.allocation.retainCents,75000);
  }
});

test('blocks duplicate, out-of-bounds, pending and expired payment selections',async()=>{
  const s=state();s.bills=[bill('ready',9000),bill('pending',7000,{status:'submitted'})];
  for(const pay of [[0,0],[1],[2]]){const r=await decide(s,now,model(sampleReply({pay})));
    assert.equal(r.status,'hold');assert.ok(!r.actions.some(a=>a.executionEligible));}
  const opts=model(sampleReply({pay:[0]}));const times=[0,16*60000];opts.CLOCK=()=>times.shift();
  assert.equal((await decide(s,now,opts)).status,'hold');
});

test('offline rules and configured-but-failed models are visibly distinct',async()=>{
  const s=state();s.bills=[bill('u',500)];
  assert.equal((await decide(s,now)).modelStatus,'not_configured');
  const r=await decide(s,now,{OPENAI_MODEL:'needs-key'});assert.equal(r.status,'hold');assert.equal(r.modelStatus,'unavailable');
});

test('a previous fun allowance stays in checking and is protected against duplicate allocation or bill proposals', () => {
  const s = state();
  s.funEarmarkedCents = 12345;
  assert.equal(calculate(s,now).availableCents,117000);
  assert.equal(calculate(s,now).discretionaryCents,62655);
  s.bills=[bill('critical',62656),bill('later',15000,{priority:'normal',dueDate:'2032-08-22'})];
  assert.equal(decision(s,'critical').decision,'hold');
  s.funEarmarkedCents=-1;
  assert.equal(calculate(s,now).status,'hold');
});
