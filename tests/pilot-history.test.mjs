import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {historyActive,recordReview,reportHistory,startHistory} from '../src/pilot-history.mjs';

const state={
  profile:{timeZone:'America/New_York',nextPayday:'2027-03-13',essentialsCents:7000,
    horizonDays:7,cushionCents:5000,goal:'balanced'},
  planning:{source:'sample',primaryAccountId:'private-account',savingsAccountIds:[],confirmed:true},
  bills:[{id:'private-bill',label:'private utility',dueDate:'2027-03-13',amountCents:9000,
    bankSource:'sample',verified:true,priority:'normal',status:'open',reflected:false}]
};
const day1='2027-03-13T14:00:00Z', day2='2027-03-14T14:00:00Z', day3='2027-03-15T14:00:00Z';
const start=()=>startHistory(state,day1);
async function fixture(now=day1,amount=100000,withPay=false) {
  const transactions=withPay?['2027-02-20','2027-02-27','2027-03-06'].map(date=>({
    accountId:'private-account',id:'private-'+date,date,pending:false,merchant:'private payroll',amountCents:-40000
  })):[];
  return buildAdvice({now,state:{...state,profile:{...state.profile,nextPayday:now.slice(0,10)}},
    accounts:[{id:'private-account',kind:'checking',availableCents:amount,observedAt:now}],
    feed:{connected:true,matches:[],transactions}});
}

test('sixty local dates span DST, include the last day and stop before day 61',async()=>{
  const h=startHistory(state,'2027-03-14T04:30:00Z'); // 11:30pm on March 13.
  assert.equal(h.firstDay,'2027-03-13');
  assert.equal(h.lastDay,'2027-05-11');
  const last='2027-05-12T03:59:59Z', done='2027-05-12T04:00:00Z';
  assert.equal(historyActive(h,last),true);
  assert.equal(historyActive(h,done),false);
  assert.equal(historyActive(h,'2027-03-13T04:59:59Z'),false);
  assert.equal(reportHistory(h,day1).dayNumber,1);
  assert.equal(reportHistory(h,day2).dayNumber,2);
  recordReview(h,await fixture('2027-05-11T12:00:00Z'),'2027-05-11T12:00:00Z');
  const frozen=structuredClone(h);
  recordReview(h,await fixture(done),done);
  assert.deepEqual(h,frozen);
  const report=reportHistory(h,done);
  assert.equal(report.dayNumber,60);
  assert.equal(report.active,false);
  assert.equal(report.daysMissed,59);
  assert.equal(report.daysReviewed,1);
  assert.equal(report.comparisonCount,0);
  assert.equal(report.meanAbsoluteErrorCents,null);
});

test('freeze first valid expected close including normal pay and compare only to next fresh observation',async()=>{
  const h=start();
  recordReview(h,await fixture(day1,100000,true),day1);
  assert.equal(reportHistory(h,day1).latest.expectedCloseCents,130000); // 100k + 40k pay - 9k bill - 1k essentials.
  const later='2027-03-13T22:00:00Z';
  recordReview(h,await fixture(later,109500),later);
  assert.equal(h.reviews.length,1);
  assert.equal(h.reviews[0].expectedCloseCents,130000);
  const stale={...await fixture(day2,50000),observedAt:'2027-03-14T13:44:59Z'};
  recordReview(h,stale,day2);
  assert.equal(h.reviews[0].observedNextCents,null);
  assert.equal(reportHistory(h,day2).daysOnHold,1);
  const fresh='2027-03-14T15:00:00Z', latest='2027-03-14T19:00:00Z';
  recordReview(h,await fixture(fresh,121000),fresh);
  recordReview(h,await fixture(latest,140000),latest);
  const report=reportHistory(h,latest);
  assert.equal(report.daysOnHold,0);
  assert.equal(report.reviews[1].observedNextCents,121000);
  assert.equal(report.reviews[1].errorCents,-9000);
  assert.equal(report.latest.availableCents,140000);
  assert.equal(report.latest.expectedCloseCents,111000); // Unknown pay earns no credit.
  assert.equal(report.previous.availableCents,121000);
  assert.deepEqual(report.reviews.map(r=>r.date),['2027-03-14','2027-03-13']);
  recordReview(h,await fixture(day3,112000),day3);
  const result=reportHistory(h,day3);
  assert.equal(result.comparisonCount,2);
  assert.equal(result.daysMissed,0);
  assert.equal(result.meanAbsoluteErrorCents,5000);
});

test('missed local dates are never bridged or backfilled and unrelated sources cannot change results',async()=>{
  const h=start();
  recordReview(h,await fixture(day1),day1);
  recordReview(h,{...await fixture(day2),source:'plaid'},day2);
  assert.equal(reportHistory(h,day2).daysMissed,0); // Today is still in progress.
  recordReview(h,await fixture(day3),day3);
  recordReview(h,await fixture(day2),day2);
  const result=reportHistory(h,day3);
  assert.equal(result.daysReviewed,2);
  assert.equal(result.daysMissed,1);
  assert.equal(result.comparisonCount,0);
  assert.equal(result.previous.observedNextCents,null);
  result.latest.expectedCloseCents=1;
  assert.notEqual(reportHistory(h,day3).latest.expectedCloseCents,1);
});

test('an observation must be from the next local day even just across midnight',async()=>{
  const h=start(), midnight='2027-03-14T05:00:00Z';
  recordReview(h,await fixture(day1),day1);
  recordReview(h,{...await fixture(midnight),observedAt:'2027-03-14T04:59:00Z'},midnight);
  assert.equal(reportHistory(h,midnight).comparisonCount,0);
  assert.equal(reportHistory(h,midnight).latest.availableCents,null);
});

test('fresh checking can score yesterday when the current plan is held, while private details stay out',async()=>{
  const h=start();
  recordReview(h,await fixture(day1),day1);
  const held={...await fixture(day2,90000),status:'hold',issues:['Confirm your next expected payday.','private details'],
    creditHoldReasons:['Confirm private-creditor'],modelReason:'private model text',forecast:null};
  recordReview(h,held,day2);
  const result=reportHistory(h,day2);
  assert.equal(result.daysOnHold,1);
  assert.equal(result.comparisonCount,1);
  assert.equal(result.meanAbsoluteErrorCents,0);
  assert.equal(result.latest.expectedCloseCents,null);
  assert.equal(result.latest.allowanceCents,null);
  assert.match(result.latest.holdReasons.join(' '),/payday/);
  assert.doesNotMatch(JSON.stringify([h,result]),/private/i);
});

test('same-day bill evidence transitions are counts, never cumulative or user-confirmed matches',async()=>{
  const h=start(), base=await fixture();
  const run=(minute,status)=>{
    const time='2027-03-13T14:0'+minute+':00Z';
    const plan={...base,actions:[{...base.actions[0],status},{status:'user_confirmed',decision:'paid'}]};
    recordReview(h,plan,time);
    return reportHistory(h,time);
  };
  assert.equal(run(0,'pending').latest.pending,1);
  const posted=run(1,'matched');
  assert.equal(posted.latest.matched,1);
  assert.equal(posted.latest.pending,0);
  assert.equal(posted.previous.pending,1);
  assert.equal(run(2,'matched').previous.pending,1);
  const returned=run(3,'returned');
  assert.equal(returned.latest.returned,1);
  assert.equal(returned.latest.matched,0);
  assert.match(returned.changes.join(' '),/returned/);
  assert.equal(returned.daysReviewed,1);
  assert.equal(h.reviews.length,1);
});

test('a complete 60-day pilot keeps exactly 60 summaries and 59 adjacent comparisons',async()=>{
  const h=start();
  for(let i=0;i<61;i++) {
    const at=new Date(Date.parse(day1)+i*86400000).toISOString();
    const plan=await fixture(at);
    recordReview(h,plan,at);
    recordReview(h,plan,at);
  }
  const report=reportHistory(JSON.parse(JSON.stringify(h)),'2027-05-12T19:00:00Z');
  assert.equal(report.daysReviewed,60);
  assert.equal(report.daysMissed,0);
  assert.equal(report.comparisonCount,59);
  assert.equal(report.latest.observedNextCents,null);
  assert.equal(report.latest.date,h.lastDay);
  assert.equal(report.reviews.at(-1).date,h.firstDay);
  assert.ok(JSON.stringify(h).length<50000);
});
