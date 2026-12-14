import test from "node:test";
import assert from "node:assert/strict";
import {bankCheckMessage, bankLifetime, canUpdate, retryDelay, holdForUpdate, bankUpdateMessage, chatUpdateLabel} from "../public/bank-refresh.mjs";

const minute=60000, now=Date.parse("2026-12-13T18:00:00Z");
const stamp=(elapsed=0)=>new Date(now-elapsed).toISOString();
const feed={source:"live",connected:true,historyStatus:"HISTORICAL_UPDATE_COMPLETE",asOf:stamp(3*minute),providerUpdatedAt:stamp(120*minute)};
const plan={source:"live",status:"hold",availableCents:0,asOf:stamp(),observedAt:stamp(minute),
  transactionsSyncedAt:feed.asOf,providerUpdatedAt:feed.providerUpdatedAt};

test("server time determines when any bank observation expires, independent of plan setup",()=>{
  assert.equal(bankLifetime(plan,feed),12*minute);
  assert.equal(bankLifetime({...plan,observedAt:stamp(14*minute)},feed),minute);
  assert.equal(bankLifetime({...plan,observedAt:stamp(15*minute)},feed),0);
  const providerUpdatedAt=stamp(48*60*minute-321);
  assert.equal(bankLifetime({...plan,providerUpdatedAt},{...feed,providerUpdatedAt}),321);
  for(const edit of [{availableCents:null},{asOf:null},{observedAt:stamp(-5000)},{providerUpdatedAt:stamp()},{transactionsSyncedAt:null}])
    assert.equal(bankLifetime({...plan,...edit},feed),0);
  for(const edit of [{source:"sample"},{connected:false},{historyStatus:"INITIAL_UPDATE_COMPLETE"},{asOf:null}])
    assert.equal(bankLifetime(plan,{...feed,...edit}),0);
  assert.equal(bankLifetime({...plan,source:"sample"},null),14*minute);
  assert.equal(bankLifetime({...plan,source:"plaid"},{...feed,source:"plaid",historyStatus:"INITIAL_UPDATE_COMPLETE"}),0);
  assert.deepEqual([0,1,2,3,4,100].map(retryDelay),[1,2,5,15,15,15].map(n=>n*minute));
});

test("automatic updates require a confirmed, eligible funding source",()=>{
  const planning={source:"live",confirmed:true,primaryAccountId:"selected"};
  const state={planning}, pilot={live:{enabled:true,phase:"selected"}};
  assert.equal(canUpdate(state,pilot),true);
  assert.equal(canUpdate(state,{live:{enabled:true,phase:"active"}}),true);
  for(const phase of ["link","choose","expired","revoking","finished",null])
    assert.equal(canUpdate(state,{live:{enabled:true,phase}}),false);
  assert.equal(canUpdate(state,{...pilot,disconnectPending:true}),false);
  assert.equal(canUpdate(state,{live:{...pilot.live,enabled:false}}),false);
  for(const edit of [{source:null},{confirmed:false},{primaryAccountId:null},{source:"sample"}])
    assert.equal(canUpdate({planning:{...planning,...edit}},pilot),false);
  assert.equal(canUpdate(null,null),false);
});

test("a temporary interruption pauses spending and uses the existing retry schedule",()=>{
  const interrupted={...feed,connected:false,retryPending:true};
  const initial={enabled:true,retry:true,retryAt:now+retryDelay(0)};
  assert.equal(bankLifetime(plan,interrupted),0);
  assert.equal(bankUpdateMessage(interrupted,initial,now),
    "Bank update interrupted. Spending guidance is paused. We’ll retry in about a minute while PennyKeel is open.");
  const retryAt=now+retryDelay(2);
  const clock=new Date(retryAt).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit"});
  assert.ok(bankUpdateMessage(interrupted,{...initial,retryAt},now).includes("retry at "+clock));
  assert.match(bankUpdateMessage(interrupted,initial,initial.retryAt),/while we retry/);
  assert.match(bankUpdateMessage(interrupted,{...initial,retry:false},now),/while we retry/);
  assert.match(bankUpdateMessage(interrupted,{...initial,enabled:false},now),/Automatic updates are paused/);
  assert.match(bankUpdateMessage({...feed,connected:false},initial,now),/Waiting for bank activity/);
  assert.doesNotMatch(bankUpdateMessage(feed,initial,now),/interrupted/);
});

test("a sleeping tab removes every actionable recommendation and only previews a coherent snapshot",()=>{
  const fresh={...plan,status:"ready",forecast:{days:[{}]},stressLow:{},safeToSpendCents:200,
    actions:[{decision:"pay"},{decision:"paid"}],creditFlags:[{suggestedCents:50}],monthlyFunSpentCents:32,
    savingsCents:100,investingCents:200,debtCents:300,monthlyFunRemainingCents:400,modelReason:"Go ahead."};
  const held=holdForUpdate(fresh,true);
  assert.equal(held.status,"hold");
  assert.equal(held.forecast,null);
  assert.equal(held.previewForecast,fresh.forecast);
  assert.equal(held.previewOnly,true);
  assert.equal(held.modelReason,null);
  assert.equal(held.monthlyFunCents,32);
  for(const key of ["safeToSpendCents","savingsCents","investingCents","debtCents","monthlyFunRemainingCents"])
    assert.equal(held[key],0);
  assert.equal(held.creditFlags[0].suggestedCents,0);
  assert.deepEqual(held.actions.map(a=>a.decision),["wait","paid"]);
  assert.equal(fresh.actions[0].decision,"pay");
  assert.equal(holdForUpdate(held,false).previewForecast,null);
});

test("chat shows a single short status during a routine update and keeps connection problems visible",()=>{
  const waiting={enabled:true,running:false,retryAt:now+minute};
  assert.match(chatUpdateLabel(feed,waiting,now),/Retry at/);
  assert.match(chatUpdateLabel(feed,{...waiting,running:true},now),/Updating/);
  assert.match(chatUpdateLabel(feed,{...waiting,retryAt:now+1500},now),/Updating/);
  for(const edit of [{connected:false},{historyTooLarge:true},{asOf:null},{historyStatus:'NOT_READY'}]){
    assert.equal(chatUpdateLabel({...feed,...edit},waiting,now),'');
  }
  assert.equal(chatUpdateLabel(feed,{...waiting,enabled:false},now),'');
  assert.match(bankUpdateMessage({...feed,historyTooLarge:true},{enabled:false},now),/storage limit/);
});

test('manual check compares bank rows independently of dates, order, count and balance',()=>{
  const first={id:'one',accountId:'c',merchant:'Cafe',date:'2026-12-11',amountCents:340,pending:true};
  const other={...first,id:'two',pending:false};
  const before={...feed,payday:{accountId:'c'},transactions:[first,other]};
  const after={...before,asOf:stamp(),providerUpdatedAt:stamp(minute),transactions:[other,{...first}]};
  assert.match(bankCheckMessage(before,after,'America/New_York'),/No transaction changes.*Dec 13.*12:59 PM/);
  for(const patch of [{pending:false},{amountCents:349},{date:'2026-12-12'},{id:'posted'},{merchant:'Cafe & Bakery'},{accountId:'s'}]) {
    assert.match(bankCheckMessage(before,{...before,transactions:[{...first,...patch},other]}),/Transaction list changed/);
  }
  assert.match(bankCheckMessage(before,{...before,transactions:[other]}),/Transaction list changed/);
  assert.match(bankCheckMessage({...before,transactions:[]},before),/Transaction list changed/);
  for(const prior of [null,{...before,source:'plaid'},{...before,connected:false},{...before,payday:{accountId:'d'}}])
    assert.match(bankCheckMessage(prior,after),/Transactions checked/);
  assert.doesNotMatch(bankCheckMessage(before,{...after,providerUpdatedAt:null}),/Plaid|Invalid/);
  assert.equal(bankCheckMessage(before,{source:'sample'}),'Sample plan recalculated.');
});
