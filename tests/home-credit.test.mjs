import assert from 'node:assert/strict';
import test from 'node:test';
import {dock,morePage,todayPage} from '../public/mobile.mjs';

const state={profile:{timeZone:'UTC',nextPayday:'2027-01-15'},planning:{confirmed:true,source:'sample',primaryAccountId:'main'}};
const plan={availableCents:450000,safeToSpendCents:23650,observedAt:'2027-01-02T12:00:00Z',periodEnd:'2027-01-15'};
const ui={usd:cents=>'$'+(cents/100).toFixed(2),when:String,esc:String,
  action:(key,text)=>`<button data-action="${key}">${text}</button>`,
  nav:(view,text)=>`<button data-view="${view}">${text}</button>`};
const today=overrides=>todayPage({state,plan,now:new Date(plan.observedAt),billRows:[],ready:true,canBrief:true,
  bank:{connected:true,source:'sample',payday:{accountId:'main',through:'2027-01-02'}},...overrides},ui);

test('Credit is in Money and remains one tap from Today during a bank update',()=>{
  const more=morePage(state,ui);
  const money=more.slice(more.indexOf('<h2>Money'),more.indexOf('<h2>Preferences'));
  assert.match(money,/data-view="credit"[\s\S]*Score, collections and payoff plan/);
  assert.equal(more.match(/data-view="credit"/g).length,1);
  for(const view of ['credit','collections','monitor']) {
    const tabs=dock(view,{plan:'Today',bills:'Bills',penney:'Penney',budget:'Budget',more:'More'});
    assert.match(tabs,/data-view="more" aria-current="page"/);
    assert.equal(tabs.match(/aria-current=/g).length,1);
  }
  for(const page of [today(),today({ready:false,waiting:true,refreshing:true})]){
    assert.match(page,/data-view="credit" aria-labelledby="pk-go-credit"/);
    assert.match(page,/id="pk-go-credit">Credit</);
    assert.match(page,/aria-label="Ask Penney"/);
    assert.equal(page.match(/data-action="sync"/g).length,1);
  }
});

test('Today labels the checking balance separately and withholds both amounts when advice pauses',()=>{
  const ready=today();
  assert.match(ready,/Safe to spend[\s\S]+\$236\.50[\s\S]+Checking <b>\$4500\.00/);
  assert.match(ready,/data-action="analyst"/);
  for(const patch of [{waiting:true},{plan:{...plan,creditHoldReasons:['Review payment']}},
    {plan:{...plan,paydayReview:true}}]) {
    const page=today({ready:false,...patch});
    assert.doesNotMatch(page,/\$236\.50|\$4500\.00|data-action="analyst"/);
    assert.match(page,/On hold/);
  }
});
