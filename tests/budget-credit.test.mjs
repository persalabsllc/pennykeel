import test from 'node:test';
import assert from 'node:assert/strict';
import {budgetPage} from '../public/budget.mjs';

const now='2027-01-11T03:45:00Z';
const state={profile:{timeZone:'America/New_York',horizonDays:7,essentialsCents:12000},
  planning:{source:'sample',primaryAccountId:'checking',confirmed:true}};
const ui={
  bank:{source:'sample',connected:true,payday:{accountId:'checking',through:'2027-01-10',newIds:[]}},
  usd:n=>'USD'+n,esc:String,when:(d,options)=>d===now?options.timeZone:d,
  action:(_,label)=>label,nav:(dest,label)=>`<button data-view="${dest}">${label}</button>`,intro:t=>t
};
const plan={
  source:'sample',asOf:now,observedAt:now,status:'ready',month:'2027-01',
  periodEnd:'2027-01-16',protectThrough:'2027-01-16',availableCents:60000,
  forecast:{nextPayday:'2027-01-16',days:Array.from({length:7},(_,i)=>({date:'2027-01-'+(10+i)}))},
  billsReservedCents:5000,pendingOutflowCents:1000,creditPaymentsReservedCents:2000,
  essentialsCents:12000,cushionCents:10000,shortfallCents:0,futureReserveCents:0,
  monthlyFunCents:5000,monthlyFunSpentCents:0,monthlyFunRemainingCents:5000,safeToSpendCents:5000,
  investingCents:0,savingsCents:18000,debtCents:7000
};

test('Budget itemizes suggested extra debt once and keeps it apart from payments already sent',()=>{
  for(const debtCents of [0,7000,25000]) {
    const p={...plan,debtCents,savingsCents:25000-debtCents};
    const html=budgetPage(p,state,ui);
    const rows=[...html.matchAll(/<summary><i[^>]*><\/i><span>(.*?)<\/span><b>USD(\d+)<\/b>/g)];
    assert.equal(rows.reduce((n,m)=>n+Number(m[2]),0),p.availableCents);
    assert.equal(rows.find(m=>m[1]==='Bills & debits')[2],'8000');
    assert.deepEqual(rows.filter(m=>m[1]==='Extra for debt').map(m=>Number(m[2])),debtCents?[debtCents]:[]);
    assert.match(html,/data-view="credit">Credit & collections/);
    assert.match(html,/In checking today.*America\/New_York/);
  }
});

test('A credit hold removes the entire allocation and links back to Credit',()=>{
  const html=budgetPage({...plan,creditHoldReasons:['Confirm a payment.']},state,ui);
  assert.match(html,/Confirm a payment\.[^]*data-view="credit">Check credit/);
  assert.doesNotMatch(html,/Extra for debt|USD|Safe to spend/);
});
