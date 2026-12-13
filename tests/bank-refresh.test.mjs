import test from "node:test";
import assert from "node:assert/strict";
import {bankLifetime, canUpdate, retryDelay, holdForUpdate} from "../public/bank-refresh.mjs";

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
