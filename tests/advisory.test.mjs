import assert from 'node:assert/strict';
import test from 'node:test';
import {buildAdvice} from '../src/advisory.mjs';

const now='2026-12-10T15:00:00Z';
function context(source='sample') {
  return {now,state:{planning:{source,primaryAccountId:'cash',savingsAccountIds:['reserve'],confirmed:true},
    profile:{timeZone:'UTC',horizonDays:15,nextPayday:'2026-12-24',cushionCents:5000,essentialsCents:3000,goal:'balanced'},bills:[]},
    accounts:[{id:'cash',kind:'checking',availableCents:110000,observedAt:now},
      {id:'reserve',kind:'savings',availableCents:150000,observedAt:now}],
    feed:{connected:true,asOf:now,historyStatus:'HISTORICAL_UPDATE_COMPLETE',matches:[],transactions:[]},credit:null};
}
const bill={id:'a',label:'Utility',dueDate:'2026-12-10',amountCents:12000,verified:true,priority:'essential',
  status:'open',reflected:false,bankAccountId:'cash',bankSource:'sample'};
const cents=p=>p.monthlyFunRemainingCents+p.debtCents+p.savingsCents+p.investingCents;
test('uncertain returned or duplicate debits hold the complete bill even if marked reflected',async()=>{
  const c=context();c.state.bills=[{...bill,status:'paid',reflected:true}];
  c.feed.matches=[{billId:'a',postedCents:12000,pendingCents:0,remainingCents:12000,status:'review',matches:[],reviewIds:['refund']}];
  const p=await buildAdvice(c);
  assert.equal(p.billsReservedCents,12000);assert.equal(p.actions[0].decision,'verify');
});
test('incomplete linked sync, stale balances, negative cash and pending unreflected outflows',async()=>{
  const c=context('plaid');
  c.feed.historyStatus='NOT_READY';
  let p=await buildAdvice(c);assert.equal(p.status,'hold');assert.equal(cents(p),0);
  c.feed.historyStatus='INITIAL_UPDATE_COMPLETE';
  c.feed.transactions=[{id:'pending',accountId:'cash',amountCents:81000,date:'2026-12-10',pending:true,balanceReflected:null}];
  p=await buildAdvice(c);assert.equal(p.pendingOutflowCents,81000);assert.ok(cents(p)<=21000);
  c.accounts[0].availableCents=-1000;
  p=await buildAdvice(c);assert.equal(cents(p),0);assert.ok(p.shortfallCents>0);
  c.accounts[0].availableCents=110000;c.accounts[0].observedAt='2025-01-01T00:00:00Z';
  p=await buildAdvice(c);assert.equal(p.status,'hold');assert.equal(cents(p),0);
});
test('known monthly fun spending reduces the remaining allowance dollar for dollar',async()=>{
  const c=context();
  const initial=await buildAdvice(c);
  c.feed.transactions=[{id:'dining',accountId:'cash',merchant:'Cafe',category:'Restaurants',amountCents:1250,date:'2026-12-10',pending:false}];
  c.accounts[0].availableCents-=1250;
  const p=await buildAdvice(c);
  assert.equal(p.monthlyFunCents,initial.monthlyFunCents);
  assert.equal(p.monthlyFunRemainingCents,initial.monthlyFunRemainingCents-1250);
  assert.ok(p.safeToSpendCents<=p.monthlyFunRemainingCents);
});
test('unresolved arrears pauses extras, verified collections only use uncommitted cash without repeat recommendations',async()=>{
  const c=context();
  const arrears={accountId:'arrears',label:'Auto loan',type:'past_due',status:'reported_past_due',amountCents:null};
  const collection={accountId:'collector',label:'Elm Recovery',type:'collection',status:'verified',amountCents:18000,verifiedAt:now};
  c.credit={connected:true,mode:'demo',flags:[arrears,collection]};
  let p=await buildAdvice(c);assert.equal(cents(p),0);assert.ok(p.creditHoldReasons.length);
  c.state.bills=[{...bill,creditAccountId:'arrears',label:'Auto loan'}];
  p=await buildAdvice(c);assert.equal(p.billsReservedCents,12000);assert.equal(p.debtCents,18000);
  c.feed.transactions=[{id:'collection',merchant:'ELM RECOVERY ONLINE',accountId:'cash',date:now.slice(0,10),amountCents:18000,pending:true}];
  p=await buildAdvice(c);assert.equal(p.debtCents,0);assert.equal(p.creditFlags.find(f=>f.type==='collection').status,'possible_payment');
  c.feed.transactions=[];c.state.bills.push({...bill,id:'c',creditAccountId:'collector',label:'Collections'});
  p=await buildAdvice(c);assert.equal(p.debtCents,0);
  c.state.planning.source='plaid';p=await buildAdvice(c);assert.deepEqual(p.creditFlags,[]);
});
test('money sent to a collector is committed until bank posting; unknown amounts protect extras',async()=>{
  const c=context();
  const f={accountId:'e',label:'Elm Recovery',type:'collection',status:'payment_sent',amountCents:null,sentAt:now,sentAmountCents:9000};
  c.credit={connected:true,mode:'demo',flags:[f]};
  const sent=await buildAdvice(c);assert.equal(sent.creditPaymentsReservedCents,9000);assert.equal(sent.debtCents,0);
  c.feed.transactions=[{id:'e',accountId:'cash',date:now.slice(0,10),merchant:'Elm Recovery',amountCents:9000,pending:true,balanceReflected:null}];
  const pending=await buildAdvice(c);
  assert.equal(pending.pendingOutflowCents,9000);assert.equal(pending.creditPaymentsReservedCents,0);
  assert.equal(cents(pending),cents(sent));
  c.feed.transactions[0].pending=false;c.accounts[0].availableCents-=9000;
  const posted=await buildAdvice(c);
  assert.equal(posted.creditPaymentsReservedCents,0);assert.equal(cents(posted),cents(sent));
  f.sentAmountCents=null;assert.equal(cents(await buildAdvice(c)),0);
});
