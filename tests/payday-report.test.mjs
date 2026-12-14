import test from 'node:test';
import assert from 'node:assert/strict';
import {paydayReport,recordPayday} from '../src/payday-receipt.mjs';
import {paydayPage} from '../public/payday.mjs';

const day='2027-04-16',now=day+'T16:00:00Z',next='2027-04-30';
const ui={
  esc:s=>String(s).replaceAll('<','&lt;').replaceAll('>','&gt;'),
  usd:n=>'$'+(n/100).toFixed(2),when:d=>d,intro:t=>t,note:s=>s,err:'',
  action:(key,label)=>key+' '+label,nav:key=>'go-'+key,line:(k,v)=>k+' '+v+' ',
  section:(t,s)=>t+' '+s,actionRow:a=>a.billId+' '+a.reservedCents,
};
function setup() {
  const state={planning:{source:'live',primaryAccountId:'A',confirmed:true},profile:{nextPayday:day}};
  const payroll={label:'<Plant>',deposits:[{id:'raw',date:day,amountCents:158000}]};
  const pay={accountId:'A',through:day,sources:[payroll],newIds:['raw']};
  const bank={connected:true,source:'live',asOf:now,providerUpdatedAt:now,historyStatus:'HISTORICAL_UPDATE_COMPLETE',payday:pay};
  const p={status:'ready',source:'live',observedAt:now,transactionsSyncedAt:now,asOf:now,providerUpdatedAt:now,
    forecast:{days:[{date:day}],nextPayday:next},protectThrough:next,periodEnd:next,paydayReview:true,actions:[],availableCents:168000,
    pendingOutflowCents:0,creditPaymentsReservedCents:0,billsReservedCents:100000,essentialsCents:10000,
    cushionCents:50000,futureReserveCents:0,safeToSpendCents:4000,shortfallCents:0,
    monthlyFunRemainingCents:8000,monthlyFunCents:8000,monthlyFunSpentCents:0,savingsCents:0,investingCents:0,debtCents:0};
  const report=()=>paydayReport(state,bank,p);
  const page=()=>paydayPage(p,bank,{...state,paydayReport:report()},ui);
  return {state,bank,p,report,page,pay};
}

test('a frozen history estimate survives a different median and is scoped to checking',()=>{
  const {bank,p,state,pay,report,page}=setup();
  pay.newIds=[];
  const past={id:'prior-private',date:'2027-04-02',amountCents:160000};
  pay.sources[0].deposits=[past];
  const initial={...p,paydayReview:false,paycheck:{source:'history',date:day,incomeCents:160000}};
  recordPayday(state,bank,initial);
  pay.sources[0].deposits.unshift({id:'raw',date:day,amountCents:158000});
  pay.newIds=['raw'];
  recordPayday(state,bank,p);
  assert.equal(report().expectedCents,160000);
  assert.doesNotMatch(JSON.stringify(report()),/prior-private/);
  pay.sources[0].deposits.pop();
  pay.sources.push({label:'Former employer',deposits:[past]});
  assert.equal(report().deltaCents,null);
  pay.sources.pop();
  pay.sources[0].deposits.push(past);
  assert.equal(report().deltaCents,-2000);
  assert.equal(report().daysFromExpected,0);
  assert.match(page(),/20.00 below estimate · On time/);
  assert.match(page(),/&lt;Plant&gt;/);
  assert.doesNotMatch(page(),/<Plant>|raw|Extras through/);
  recordPayday(state,bank,null,true);
  state.profile.nextPayday=next;
  pay.newIds=[];
  p.paydayReview=false;
  assert.match(page(),/Extras through 2027-04-30[^]*40.00/);
  assert.match(page(),/starts with \$1680.00 in checking/);
  p.availableCents+=158000;
  assert.match(page(),/totals don’t match/);
  state.planning.primaryAccountId='B';
  assert.equal(report(),undefined);
  pay.accountId='B';
  assert.equal(report().postedCents,null);
  assert.equal(report().expectedCents,null);
});
test('pending, unrelated or stale credits cannot create a confident pay comparison',()=>{
  const {bank,state,pay,page,report}=setup();
  state.coach={income:{date:day,baseCents:140000,commissionCents:20000,otherCents:0}};
  pay.newIds=[];
  assert.match(page(),/I haven’t identified this check/);
  assert.equal(report().postedCents,null);
  pay.newIds=['raw'];
  pay.sources[0].deposits[0].date='2027-04-10';
  assert.equal(report().deltaCents,null);
  pay.sources[0].deposits[0].date=day;
  pay.sources.push({label:'Store',deposits:[{id:'second',date:day,amountCents:200000}]});
  pay.newIds.push('second');
  assert.equal(report().deltaCents,null);
  assert.match(page(),/can’t reliably match/);
  bank.historyStatus='INITIAL_UPDATE_COMPLETE';
  assert.equal(report(),undefined);
  assert.doesNotMatch(page(),/Payday report/);
});
