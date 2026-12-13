import assert from 'node:assert/strict';
import test from 'node:test';
import {simulate,assumptions} from '../public/projection.mjs';
import {cashCalendar} from '../src/forecast.mjs';
import {buildAdvice} from '../src/advisory.mjs';

function calendar(options={}) {
  return cashCalendar({today:'2026-12-29',nextPayday:'2026-12-30',
    openingCents:100000,cushionCents:10000,obligations:[],essentials:()=>0,
    transactions:[],accountId:'cash',...options});
}
const paycheck={amountCents:10001,cadence:'weekly'};
const credits=plan=>plan.series.filter(d=>d.payCents).map(d=>[d.date,d.payCents]);
const dates=(c,cadence)=>credits(simulate(c,{...paycheck,cadence})).map(([date])=>date);

test('monthly and twice-monthly pay recover the original day after short and leap months',()=>{
  const c=calendar({today:'2027-01-15',nextPayday:'2027-01-31'});
  assert.deepEqual(dates(c,'monthly'),['2027-01-31','2027-02-28','2027-03-31']);
  assert.deepEqual(dates(c,'semimonthly'),['2027-01-31','2027-02-15','2027-02-28','2027-03-15','2027-03-31']);
  const feb=calendar({today:'2027-02-20',nextPayday:'2027-02-28'});
  assert.deepEqual(dates(feb,'semimonthly').slice(0,3),['2027-02-28','2027-03-15','2027-03-31']);
  const leap=calendar({today:'2028-01-15',nextPayday:'2028-01-15'});
  assert.deepEqual(dates(leap,'semimonthly'),
    ['2028-01-15','2028-01-31','2028-02-15','2028-02-29','2028-03-15','2028-03-31']);
  assert.deepEqual(dates(calendar(),'biweekly').slice(0,3),['2026-12-30','2027-01-13','2027-01-27']);
  assert.deepEqual(dates(calendar(),'once'),['2026-12-30']);
});

test('a delayed, smaller or missed paycheck only affects the first deposit',()=>{
  const c=calendar();
  const expected=credits(simulate(c,paycheck));
  const stress=credits(simulate(c,{...paycheck,scenario:'stress'}));
  assert.deepEqual(expected[0],['2026-12-30',10001]);
  assert.deepEqual(stress[0],['2027-01-02',7500]); // Fractional cents round down.
  assert.deepEqual(stress.slice(1),expected.slice(1));
  assert.deepEqual(credits(simulate(c,{...paycheck,scenario:'missed'})),expected.slice(1));
  assert.deepEqual(credits(simulate(c,{...paycheck,cadence:'once',scenario:'missed'})),[]);
  assert.deepEqual(credits(simulate(c,{...paycheck,scenario:'none'})),[]);
  assert.deepEqual(credits(simulate(c,assumptions(c))),[]);
});

test('a same-day debit breaches the cushion before payroll and hypothetical spending is counted once',()=>{
  const c=calendar({obligations:[{label:'Rent',dueDate:'2026-12-30',reservedCents:95000}]});
  const original=structuredClone(c);
  const plan=simulate(c,paycheck);
  assert.equal(plan.low.date,'2026-12-30');
  assert.equal(plan.low.lowCents,5000);
  assert.equal(plan.breach.date,'2026-12-30');
  assert.equal(plan.low.closingCents,15001);
  assert.equal(plan.headroomCents,-5000);
  const purchase=simulate(c,{...paycheck,purchaseCents:4321});
  assert.equal(purchase.headroomCents,-9321);
  assert.equal(purchase.closingCents,plan.closingCents-4321);
  assert.deepEqual(c,original);
});

test('90 days include in-flight and overdue bills now and stop after the final day',()=>{
  const c=calendar({obligations:[
    {label:'Late bill',dueDate:'2026-12-15',reservedCents:500},
    {label:'Paper check',dueDate:'2027-07-01',reservedCents:2200,inFlight:true},
    {label:'Last day',dueDate:'2027-03-28',reservedCents:300},
    {label:'Later',dueDate:'2027-03-29',reservedCents:12500}],
    essentials:date=>Math.ceil((1+(Date.parse(date)-Date.parse('2026-12-29'))/86400000)*100/3)});
  assert.equal(c.days.length,90);
  assert.equal(c.days[0].billsCents,2700);
  assert.equal(c.days.at(-1).date,'2027-03-28');
  assert.equal(c.days.at(-1).billsCents,300);
  assert.equal(simulate(c,{...paycheck,scenario:'none'}).closingCents,94000);
});

function household(payCents,lastThree=['2027-01-10','2027-01-17','2027-01-24']) {
  const now='2027-01-29T15:00:00Z';
  return {now,state:{
    profile:{timeZone:'America/New_York',nextPayday:'2027-01-31',horizonDays:14,essentialsCents:0,
      cushionCents:10000,goal:'balanced'},
    planning:{source:'sample',primaryAccountId:'cash',savingsAccountIds:['save'],confirmed:true},
    bills:[],billTemplates:[{id:'loan',label:'Loan',firstDueDate:'2027-02-05',amountCents:40000,
      bankSource:'sample',bankAccountId:'cash',priority:'essential',provider:'portal',
      verified:true,enabled:true,amountMode:'fixed',revision:1}]},
    accounts:[{id:'cash',kind:'checking',availableCents:100000,observedAt:now},
      {id:'save',kind:'savings',availableCents:0,observedAt:now}],
    feed:{connected:true,matches:[],transactions:lastThree.map(date=>({date,id:'posted-'+date,
      merchant:'Example payroll',accountId:'cash',pending:false,amountCents:-payCents}))}};
}
const extras=p=>p.savingsCents+p.investingCents+p.debtCents+p.monthlyFunRemainingCents;

test('a later recurring bill reduces extras under stress and optimistic projections never fund extras',async()=>{
  const p=await buildAdvice(household(40000));
  assert.equal(p.protectThrough,'2027-02-03');
  assert.deepEqual(p.forecast.days.filter(d=>d.billsCents).map(d=>d.date),['2027-02-05','2027-03-05','2027-04-05']);
  assert.equal(p.stressLow.date,'2027-02-05');
  assert.equal(p.futureReserveCents,10000); // $400 due before second pay, first check cut to $300.
  assert.equal(extras(p),80000);
  const high=await buildAdvice(household(300000));
  assert.equal(high.futureReserveCents,0);
  assert.equal(extras(high),90000); // Only the $1,000 already in checking less $100 cushion.
});

test('an early posted paycheck never becomes a second projected deposit on the pending payday',async()=>{
  const p=await buildAdvice(household(40000,['2027-01-15','2027-01-22','2027-01-29']));
  assert.equal(p.forecast.pattern.cadence,'weekly');
  const hint=assumptions(p.forecast);
  assert.equal(hint.early,true);
  assert.equal(hint.amountCents,0);
  assert.equal(p.paydayReview,true);
  assert.equal(extras(p),0);
  assert.deepEqual(credits(simulate(p.forecast,hint)),[]);
});
