import test from 'node:test';
import assert from 'node:assert/strict';
import {goalAnswer} from '../public/goal-chat.mjs';

function sample(items=[]) {
  const asOf='2026-12-13T21:00:00Z';
  const days=Array.from({length:90},(_,n)=>({date:new Date(Date.parse(asOf)+n*86400000).toISOString().slice(0,10),billsCents:800,essentialsCents:1100}));
  return {ready:true,state:{
    planning:{source:'sample',primaryAccountId:'c',savingsAccountIds:['s'],confirmed:true},
    accounts:[{kind:'savings',id:'s',observedAt:asOf,availableCents:100000}],
    goals:{items}
  },plan:{asOf,observedAt:asOf,transactionsSyncedAt:asOf,source:'sample',availableCents:140000,status:'ready',forecast:{days},shortfallCents:0,cushionCents:50000,savingsCents:30000},
  bank:{source:'sample',asOf,connected:true,payday:{accountId:'c',newIds:[]}}};
}

const trip='I want to take a $4000 vacation in 6 months.. make sure I have enough in savings to cover that';
const record={id:'1',label:'Vacation',targetCents:400000,savedCents:40000,dueDate:'2027-06-13'};
test('Penney keeps cost, savings and time separate and never auto-saves',()=>{
  const c=sample(), copy=structuredClone(c);
  const answer=goalAnswer(trip,c);
  assert.deepEqual(answer.goalDraft,{label:'Vacation',targetCents:400000,savedCents:0,dueDate:'2027-06-13'});
  assert.match(answer.text,/\$666\.67 a month/);
  const update=goalAnswer('I already have $500 saved',c,answer.context);
  assert.equal(update.goalDraft.savedCents,50000);
  assert.equal(update.goalDraft.targetCents,400000);
  assert.match(update.text,/\$583\.34/);
  const extended=goalAnswer('what about 8 months instead?',c,update.context);
  assert.equal(extended.goalDraft.dueDate,'2027-08-13');
  assert.match(extended.text,/\$437\.50/);
  assert.deepEqual(c,copy);
});

test('saved goal status does not create a duplicate, amounts are user tracked',()=>{
  const c=sample([record]);
  const status=goalAnswer('how’s my vacation goal doing?',c);
  assert.equal(status.goalDraft,undefined);
  assert.match(status.text,/\$600\.00 a month/);
  const revised=goalAnswer('I have $1,200 saved',c,status.context);
  assert.equal(revised.goalDraft.id,'1');
  assert.match(revised.text,/exceed/);
  assert.equal(c.state.goals.items[0].savedCents,40000);
});

test('multiple goals, cash shortfalls and date clarification',()=>{
  const c=sample([{...record,label:'Bike'}]);
  const q=goalAnswer('I want to save $4,000 for vacation by June',c);
  const answer=goalAnswer('the 13th',c,q.context);
  assert.equal(answer.goalDraft.dueDate,'2027-06-13');
  assert.match(answer.text,/\$1,266\.67 a month/);
  c.plan.shortfallCents=200;
  const plan=goalAnswer('Save $4k for a trip by June 13, 2027',c);
  assert.match(plan.text,/hold off/);
  assert.equal(plan.goalDraft.targetCents,400000);
  assert.equal(goalAnswer(trip,{...c,ready:false}),null);
  c.bank.payday.newIds=['unknown'];
  assert.equal(goalAnswer(trip,c),null);
});

test('no duration-price mixups, invented targets, or unrelated question capture',()=>{
  const c=sample();
  for(const q of ['Can I buy an $800 aquarium on January 15?','How much should I save?', 'Can I spend $200 this weekend?'])
    assert.equal(goalAnswer(q,c),null);
  assert.equal(goalAnswer('A vacation in six months',c).goalDraft,undefined);
  assert.equal(goalAnswer('I need to save $100 or $200 in six months',c).goalDraft,undefined);
  assert.equal(goalAnswer('I want to save $2500 for a car in 4 months',c).goalDraft.label,'Car');
  assert.equal(goalAnswer('Save up for a bike in three months',c).goalDraft,undefined);
});
test('a monthly contribution does not silently become the goal or change the time horizon',()=>{
  const c=sample();
  const start=goalAnswer('Save $4,000 for vacation',c);
  const withDate=goalAnswer('June 13, 2027',c,start.context);
  assert.equal(withDate.goalDraft.dueDate,'2027-06-13');
  const test=goalAnswer('What about $500 a month?',c,withDate.context);
  assert.match(test.text,/166\.67 a month short/);
  assert.equal(test.context.goal.targetCents,400000);
  const different=goalAnswer('Save $2,000 for a bike in 3 months from today',c,test.context);
  assert.equal(different.goalDraft.label,'Bike');
  assert.equal(different.goalDraft.dueDate,'2027-03-13');
});
