import test from 'node:test';
import assert from 'node:assert/strict';
import {paydayPage, paydayPreview} from '../public/payday.mjs';

const esc=s=>String(s).replaceAll('<','&lt;').replaceAll('>','&gt;');
const ui={
  esc, usd:n=>(n/100).toFixed(2), when:d=>d, intro:t=>t, note:esc, err:'',
  action:(key,label)=>key+' '+label, nav:key=>'go-'+key, line:(k,v)=>k+' '+v+' ',
  section:(t,s)=>t+' '+s, actionRow:a=>a.billId+' '+a.reservedCents,
};
function setup() {
  const now='2026-12-13T12:00:00Z';
  const state={profile:{nextPayday:'2026-12-18'},planning:{source:'live',primaryAccountId:'checking',confirmed:true}};
  const source={label:'<Example>',cadence:'weekly',nextDate:'2026-12-18',medianCents:200000,lowCents:100000,highCents:300000,
    deposits:[{id:'raw1',date:'2026-12-11',amountCents:300000},{id:'raw2',date:'2026-12-04',amountCents:100000},{id:'raw3',date:'2026-11-27',amountCents:200000}]};
  const bank={connected:true,source:'live',asOf:now,providerUpdatedAt:now,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'checking',through:'2026-12-13',newIds:[],sources:[source]}};
  const p={status:'ready',source:'live',observedAt:now,providerUpdatedAt:now,transactionsSyncedAt:now,asOf:now,protectThrough:'2026-12-31',
    forecast:{nextPayday:'2026-12-18',days:[{date:'2026-12-13'},{date:'2027-03-12'}]},periodEnd:'2026-12-18',
    availableCents:225000,billsReservedCents:90000,essentialsCents:30000,cushionCents:20000,pendingOutflowCents:10000,
    creditPaymentsReservedCents:5000,futureReserveCents:10000,safeToSpendCents:4000,monthlyFunRemainingCents:10000,
    monthlyFunCents:10000,monthlyFunSpentCents:0,shortfallCents:0,
    savingsCents:30000,investingCents:15000,debtCents:5000,actions:[
      {billId:'open',reservedCents:50000,dueDate:'2026-12-18'},
      {billId:'outstanding',reservedCents:40000,dueDate:'2027-01-01',inFlight:true},
      {billId:'later',reservedCents:10000,dueDate:'2027-01-02'},
    ]};
  const page=()=>paydayPage(p,bank,state,ui);
  return {p,bank,state,page,preview:()=>paydayPreview(p,bank,state,ui)};
}
test('cash split uses the funded monthly allowance once, with the through-payday amount as a subset',()=>{
  const {page}=setup(), html=page();
  assert.match(html,/Left to allocate 600\.00/);
  assert.match(html,/Fun left this month 100\.00/);
  assert.match(html,/Safe to spend through 2026-12-18[^]*40\.00/);
  assert.match(html,/open 50000outstanding 40000/);
  assert.doesNotMatch(html,/later 10000|<Example>|raw[123]/);
  assert.match(html,/&lt;Example&gt;/);
  assert.match(html,/Test low 1000\.00/);
  assert.match(html,/Test median 2000\.00/);
  assert.match(html,/Use 2026-12-18/);
  assert.match(html,/2000\.00 more than the last check/);
});
test('a review includes only newly posted deposits, and leaves the date blank for explicit confirmation',()=>{
  const {p,bank,page,preview}=setup();
  p.paydayReview=true;
  p.forecast.confirmPayday=true;
  bank.payday.newIds=['raw1','second'];
  bank.payday.sources.push({label:'Second employer',deposits:[{id:'second',date:'2026-12-10',amountCents:64000}]});
  assert.match(preview(),/2 new payroll deposits/);
  const html=page();
  assert.match(html,/3640\.00/);
  assert.match(html,/Second employer/);
  assert.match(html,/value=""/);
  assert.match(html,/Allocation on hold/);
  assert.doesNotMatch(html,/test-pay|Left to allocate|Suggested split|Safe to spend/);
});
test('a stale, incomplete or mismatched feed cannot confirm a date or show allocations',()=>{
  for (const patch of [{connected:false},{source:'sample'},{asOf:'2026-12-13T11:50:00Z'},
    {providerUpdatedAt:'2026-12-10T12:00:00Z'},{historyStatus:'INITIAL_UPDATE_COMPLETE'},
    {payday:{accountId:'other'}},{payday:null}]) {
    const {bank,page}=setup();
    Object.assign(bank,patch);
    assert.doesNotMatch(page(),/Confirm next payday|Suggested split|Safe to spend|raw1/);
  }
});
test('19 minutes after a good sync the checking history and next payday stay visible as a preview',()=>{
  const {p,bank,page,preview}=setup();
  p.asOf='2026-12-13T12:19:00Z';
  p.status='hold';
  p.previewForecast=p.forecast;
  p.forecast=null;
  const html=page();
  assert.match(html,/Latest posted paycheck/);
  assert.match(html,/3000\.00/);
  assert.match(html,/Median check 2000\.00/);
  assert.match(html,/Saved activity as of 2026-12-13T12:00:00Z/);
  assert.match(html,/Saved date 2026-12-18/);
  assert.match(html,/Preview only/);
  assert.match(html,/Test low 1000\.00/);
  assert.match(html,/Test median 2000\.00/);
  assert.doesNotMatch(html,/use-pay-date|Confirm next payday|Suggested split|Safe to spend|<Example>|raw1|Refresh bank data before/);
  bank.payday.newIds=['raw2'];
  p.paydayReview=true;
  assert.match(page(),/posted pay to review/);
  assert.match(preview(),/One new payroll deposit/);
  assert.doesNotMatch(page(),/test-pay|Confirm next payday/);
});
test('tab expiry and failed refreshes preserve posted pay while disabling cash decisions',()=>{
  const {p,bank,page}=setup();
  p.previewOnly=true;
  assert.match(page(),/Saved activity as of/);
  assert.doesNotMatch(page(),/test-pay|Confirm next payday|Safe to spend/);
  p.previewOnly=false;
  p.observedAt='2026-12-13T11:40:00Z';
  assert.match(page(),/Pay by source/);
  assert.doesNotMatch(page(),/Confirm next payday|Safe to spend/);
  p.observedAt=null;
  bank.connected=false;
  assert.match(page(),/last update failed/);
  assert.match(page(),/3 posted checks/);
  assert.doesNotMatch(page(),/test-pay|Confirm next payday|Safe to spend/);
  bank.connected=true;
  bank.historyStatus='INITIAL_UPDATE_COMPLETE';
  assert.match(page(),/More transactions may arrive/);
  assert.match(page(),/3 posted checks/);
  bank.payday.sources=[];
  assert.match(page(),/No payroll identified in the saved activity/);
  assert.doesNotMatch(page(),/still set the next date|Confirm next payday|Safe to spend/);
});
test('saved history is never shown across sources or checking accounts',()=>{
  const {p,bank,state,page}=setup();
  p.previewOnly=true;
  state.planning.primaryAccountId='other';
  assert.doesNotMatch(page(),/Example|paycheck|3000\.00|Saved date/);
  state.planning.primaryAccountId=bank.payday.accountId;
  bank.source='sample';
  assert.doesNotMatch(page(),/Example|paycheck|3000\.00|Saved date/);
  state.planning.source=null;
  assert.match(page(),/Start with checking/);
});
test('the due date is a prompt to check for posting, never evidence of a deposit',()=>{
  const {bank,state,page,preview,p}=setup();
  bank.payday.sources=[];
  state.profile.nextPayday=bank.payday.through;
  p.forecast.nextPayday=state.profile.nextPayday;
  assert.match(preview(),/check for a posted deposit/);
  assert.match(page(),/Watching for pay/);
  assert.match(page(),/before moving the date forward/);
  assert.doesNotMatch(page(),/New payroll deposit|Test median|use-pay-date|Refresh and check/);
});
test('data and early-pay holds survive confirmation until resolved',()=>{
  const {p,page}=setup();
  p.paydayReview=true;
  assert.match(page(),/dates overlap/);
  p.paydayReview=false;
  p.creditHoldReasons=['Check a payment.'];
  assert.match(page(),/Check a payment/);
  assert.doesNotMatch(page(),/test-pay|Safe to spend/);
  p.creditHoldReasons=[];
  p.forecast=null;
  p.status='hold';
  p.issues=['Confirm your next expected payday.'];
  assert.match(page(),/Confirm next payday/);
  assert.doesNotMatch(page(),/test-pay|Safe to spend/);
});

test('saved payroll history uses the transaction update time even after a later planner check',()=>{
  const {p,bank,page}=setup();
  p.providerUpdatedAt=bank.providerUpdatedAt='2026-12-12T21:30:00Z';
  bank.connected=false;
  assert.match(page(),/Saved activity as of 2026-12-12T21:30:00Z/);
});
