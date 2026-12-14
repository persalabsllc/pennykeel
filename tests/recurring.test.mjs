import test from 'node:test';
import assert from 'node:assert/strict';
import { conflictsWithSchedule, materializeRecurring, standingEligible } from '../src/recurring.mjs';
import { calculate } from '../src/engine.mjs';

const now = '2032-01-31T12:00:00Z';
function household(fields={}) {
  return {
    profile:{horizonDays:65,essentialsCents:10000,cushionCents:5000,goal:'balanced'},
    accounts:[{kind:'checking',id:'checking',availableCents:100000,observedAt:now}],
    bills:[],billTemplates:[{id:'lease',label:'Example workspace',amountCents:20000,firstDueDate:'2032-01-31',
      priority:'essential',provider:'sandbox',amountMode:'fixed',verified:true,enabled:true,revision:1,...fields}],
    receipts:[],mandate:{enabled:true,limitCents:20000,billIds:[],templateIds:['lease'],templateRevisions:{lease:1}}
  };
}

test('projects unique occurrence months from original anchor, including leap February',()=>{
  const s=household();
  assert.equal(materializeRecurring(s,now).created,3);
  assert.deepEqual(s.bills.map(b=>b.dueDate),['2032-01-31','2032-02-29','2032-03-31']);
  const stored=JSON.stringify(s);assert.deepEqual(materializeRecurring(s,now),{created:0,flagged:0});
  assert.equal(JSON.stringify(s),stored);assert.equal(new Set(s.bills.map(b=>b.id)).size,3);
  const nonLeap=household({firstDueDate:'2031-01-30'});materializeRecurring(nonLeap,'2031-01-30T12:00:00Z');
  assert.deepEqual(nonLeap.bills.slice(0,3).map(b=>b.dueDate),['2031-01-30','2031-02-28','2031-03-30']);
});

test('schedule collision checks use the original anchor and honor skipped and moved months',()=>{
  const s=household(), template=s.billTemplates[0];
  const candidate={label:' EXAMPLE workspace ',dueDate:'2032-02-29'};
  assert.equal(conflictsWithSchedule(s,template,candidate),true);
  assert.equal(conflictsWithSchedule(s,template,{...candidate,dueDate:'2032-03-29'}),false);
  assert.equal(conflictsWithSchedule(s,template,{...candidate,dueDate:'2033-02-28'}),true);
  materializeRecurring(s,now);
  const [january,february]=s.bills;
  assert.equal(conflictsWithSchedule(s,template,february),false);
  assert.equal(conflictsWithSchedule(s,template,{...january,dueDate:'2033-02-28'}),true);
  february.dueDate='2032-03-02';
  assert.equal(conflictsWithSchedule(s,template,candidate),false);
  s.bills=[];
  s.skippedRecurringIds=[february.id];
  assert.equal(conflictsWithSchedule(s,template,candidate),false);
});
test('missed months and variable quotes require individual verification',()=>{
  const s=household({firstDueDate:'2031-12-31'});materializeRecurring(s,now);
  const missed=s.bills[0],today=s.bills[1];
  assert.equal(missed.verified,false);assert.equal(missed.requiresReview,true);
  assert.equal(standingEligible(s,missed,now),false);assert.equal(standingEligible(s,today,now),true);
  const variable=household({amountMode:'variable'});materializeRecurring(variable,now);
  assert.ok(variable.bills.every(b=>!b.verified&&b.requiresReview));
  const v={...variable.bills[0],verified:true,requiresReview:false,manualOverride:true};
  assert.equal(standingEligible(variable,v,now),false);
});

test('an offline scheduler cannot submit previously projected past-due bills blindly',()=>{
  const s=household();materializeRecurring(s,now);
  s.mandate.billIds=s.bills.map(b=>b.id);
  s.bills[1].status='issued';s.bills[1].reflected=true;
  s.bills[2].manualOverride=true;
  const issued=structuredClone(s.bills[1]),manual=structuredClone(s.bills[2]);
  const future='2032-04-05T12:00:00Z';
  const r=materializeRecurring(s,future);assert.equal(r.flagged,1);
  assert.equal(s.bills[0].verified,false);assert.ok(!s.mandate.billIds.includes(s.bills[0].id));
  assert.deepEqual(s.bills[1],issued);assert.deepEqual(s.bills[2],manual);
  assert.equal(standingEligible(s,s.bills[0],future),false);
});

test('standing mandate binds payee, amount, revision, frequency, occurrence, provider and explicit cap',()=>{
  const s=household();materializeRecurring(s,now);const b=s.bills[0];
  assert.equal(standingEligible(s,b,now),true);
  for(const change of [{provider:'portal'},{manualOverride:true},{label:'Changed'},
    {amountCents:2},{templateRevision:2},{occurrenceMonth:'2032-06'},{dueDate:'2032-02-01'},
    {id:'one-time'},{verified:false},{requiresReview:true},{status:'submitted'},{reflected:true}]) {
    assert.equal(standingEligible(s,{...b,...change},now),false);
  }
  s.mandate.limitCents=19999;assert.equal(standingEligible(s,b,now),false);
  s.mandate.limitCents=20000;s.mandate.templateRevisions={};assert.equal(standingEligible(s,b,now),false);
  s.mandate.templateRevisions.lease=1;s.mandate.templateIds=[];assert.equal(standingEligible(s,b,now),false);
});

test('pausing definitions or revising them revokes standing rights without erasing paid history',()=>{
  const s=household();materializeRecurring(s,now);const [a,b]=s.bills;
  a.status='paid';a.reflected=true;
  s.billTemplates[0].enabled=false;assert.equal(standingEligible(s,b,now),false);
  materializeRecurring(s,now);assert.equal(a.status,'paid');
  s.billTemplates[0].enabled=true;s.billTemplates[0].revision=2;
  assert.equal(standingEligible(s,b,now),false);
  const prior=structuredClone(s.bills);
  materializeRecurring(s,now);assert.deepEqual(s.bills,prior);
});

test('preserves legacy bills, manually rescheduled occurrences, receipts and skipped IDs',()=>{
  const s=household();materializeRecurring(s,now);
  const [j,f,m]=s.bills;
  s.bills=[{...j,id:'legacy',templateId:undefined,occurrenceMonth:undefined},
    {...f,dueDate:'2032-03-02',manualOverride:true}];s.receipts=[{billId:m.id}];
  assert.equal(materializeRecurring(s,now).created,0);
  s.receipts=[];s.skippedRecurringIds=[m.id];assert.equal(materializeRecurring(s,now).created,0);
});

test('changes to the anchor do not regenerate an already paid original month',()=>{
  const s=household();materializeRecurring(s,now);
  const jan=s.bills[0];jan.status='paid';jan.reflected=true;
  s.bills=[jan];s.billTemplates[0].firstDueDate='2032-01-17';s.billTemplates[0].revision=2;
  materializeRecurring(s,now);assert.equal(s.bills.filter(b=>b.occurrenceMonth==='2032-01').length,1);
  assert.equal(s.bills[0].dueDate,'2032-01-31');
});

test('held past installments remain unverified when viewed in the local time zone',()=>{
  const s=household({firstDueDate:'2032-01-30'});s.profile.timeZone='America/New_York';
  const utcMidnight='2032-01-31T02:00:00Z';materializeRecurring(s,utcMidnight);
  assert.equal(standingEligible(s,s.bills[0],utcMidnight),true);
  assert.equal(standingEligible(s,s.bills[0],now),false);
});

test('capacity and malformed definitions fail before writing; materialization never silently drops obligations',()=>{
  const s=household({firstDueDate:'1940-02-25'});assert.throws(()=>materializeRecurring(s,now),/500/);
  assert.deepEqual(s.bills,[]);
  s.billTemplates[0].firstDueDate='2032-02-31';assert.throws(()=>materializeRecurring(s,now),/definitions/);
  assert.deepEqual(s.bills,[]);
});

test('decision output supports a future fixed template grant separately from one-off rights',()=>{
  const s=household();materializeRecurring(s,now);
  const r=calculate(s,now);assert.equal(r.actions[0].decision,'pay');assert.equal(r.actions[0].executionEligible,true);
  assert.equal(s.mandate.billIds.length,0);s.mandate.templateIds=[];
  assert.equal(calculate(s,now).actions[0].executionEligible,false);
});
