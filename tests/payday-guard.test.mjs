import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';

const now='2026-12-30T03:00:00Z'; // Still December 29 in New York.
const rent={id:'rent',label:'Rent',amountCents:95000,dueDate:'2027-01-01',bankSource:'sample',
  bankAccountId:'cash',priority:'essential',provider:'portal',verified:true,status:'open',reflected:false};
const lease={id:'lease',label:rent.label,amountCents:rent.amountCents,firstDueDate:rent.dueDate,
  bankSource:'sample',bankAccountId:'cash',priority:'essential',provider:'portal',
  verified:true,enabled:true,amountMode:'fixed',revision:1};

function household() {
  return {now,state:{
    profile:{timeZone:'America/New_York',nextPayday:'2026-12-30',horizonDays:14,essentialsCents:0,
      cushionCents:10000,goal:'balanced'},
    planning:{source:'sample',primaryAccountId:'cash',savingsAccountIds:['save'],confirmed:true},
    bills:[],billTemplates:[]},
    accounts:[{id:'cash',kind:'checking',availableCents:100000,observedAt:now},
      {id:'save',kind:'savings',availableCents:0,observedAt:now}],
    feed:{connected:true,transactions:[],matches:[]}};
}
const extras=p=>p.monthlyFunRemainingCents+p.savingsCents+p.investingCents+p.debtCents;

test('January rent blocks December extras until checking actually reflects pay',async()=>{
  const c=household();
  c.state.bills=[{...rent}];
  c.feed.transactions=[{id:'pay',accountId:'cash',date:'2026-12-29',merchant:'Payroll',
    category:'INCOME',amountCents:-120000,pending:true}];
  const before=await buildAdvice(c);
  assert.equal(before.safeToSpendCents,0);
  assert.equal(extras(before),0);
  c.feed.transactions[0].pending=false;
  c.accounts[0].availableCents+=120000;
  const after=await buildAdvice(c);
  assert.equal(extras(after),115000); // Deposit included exactly once.
});

test('the reserve includes all three calendar days after payday and local daily essentials',async()=>{
  const c=household();
  c.state.profile.essentialsCents=14000;
  c.state.bills=[
    {...rent,id:'old',label:'Late bill',amountCents:5000,dueDate:'2026-12-28'},
    {...rent,id:'last',label:'Last protected day',amountCents:10000,dueDate:'2027-01-02'},
    {...rent,id:'later',label:'Next window',amountCents:20000,dueDate:'2027-01-03'}];
  // Cushion + past due + last protected day + 5 days of essentials, Dec 29 through Jan 2.
  assert.equal(extras(await buildAdvice(c)),100000-10000-5000-10000-5000);
});

test('month-end still protects bills when payday plus three days ends sooner',async()=>{
  const c=household();
  c.now='2026-12-10T15:00:00Z';
  for(const account of c.accounts) account.observedAt=c.now;
  c.state.profile.nextPayday='2026-12-11';
  c.state.bills=[{...rent,dueDate:'2026-12-31'}];
  assert.equal(extras(await buildAdvice(c)),0);
});

test('an issued check beyond the window stays reserved until reflected, without double counting',async()=>{
  const c=household();
  c.state.bills=[{...rent,status:'issued',dueDate:'2027-01-18',amountCents:30000}];
  assert.equal(extras(await buildAdvice(c)),60000);
  c.state.bills[0].reflected=true;
  c.accounts[0].availableCents-=30000;
  assert.equal(extras(await buildAdvice(c)),60000);
});

test('a monthly occurrence outside the stored horizon protects cash without changing household bills',async()=>{
  const c=household();
  c.state.profile.horizonDays=1;
  c.state.billTemplates=[{...lease}];
  assert.equal(extras(await buildAdvice(c)),0);
  assert.deepEqual(c.state.bills,[]);
  assert.equal(c.state.profile.horizonDays,1);
});

test('the guard honors skipped and manually edited billing months without recreating rent',async()=>{
  const c=household(),id='rec:lease:2027-01';
  c.state.billTemplates=[{...lease}];
  c.state.skippedRecurringIds=[id];
  assert.equal(extras(await buildAdvice(c)),90000);
  c.state.skippedRecurringIds=[];
  c.state.bills=[{...rent,id,templateId:'lease',templateRevision:1,occurrenceMonth:'2027-01',
    manualOverride:true,dueDate:'2027-01-02',amountCents:45000}];
  assert.equal(extras(await buildAdvice(c)),45000);
});
