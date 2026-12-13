import test from 'node:test';
import assert from 'node:assert/strict';
import {spendSummary} from '../src/matches.mjs';
import {describe} from '../src/transactions.mjs';
import {alreadyTracked, categoryGroups, categoryLabel, spendingPage} from '../public/spending.mjs';

const now = "2026-12-13T05:30:00Z";
const debit = (id,extra={}) => ({id, accountId:"checking", merchant:"Market", amountCents:1000,
  category:"FOOD_AND_DRINK_GROCERIES", pending:false, date:"2026-12-04", ...extra});

test('each category can be reconciled to posted activity and total monthly spending', () => {
  const rows = [
    debit("a"), debit("a"), debit("b",{category:"Groceries",amountCents:3200}),
    debit("pending",{pending:true}), debit("fuel",{amountCents:1750,category:"TRANSPORTATION GAS",pendingTransactionId:"pending"}),
    debit("transfer",{transfer:true}), debit("transfer2",{category:"TRANSFER OUT SAVINGS"}),
    debit("pay",{amountCents:-40000,category:"INCOME SALARY"}),
    debit("credit",{amountCents:-500}), debit("future",{date:"2026-12-25"}),
    debit("prev",{category:"Shopping",date:"2026-11-30"}),
    debit("return",{refundedTransactionId:"prev",amountCents:-475}),
  ];
  const summary = spendSummary(rows, now);
  assert.deepEqual(summary.months.map(m=>m.month),["2026-10","2026-11","2026-12"]);
  assert.deepEqual(summary.months.map(m=>m.spendingCents),[0,1000,5475]);
  assert.equal(summary.months[2].incomeCents,40000);
  assert.deepEqual(categoryGroups(summary.months[2]),[
    {label:"Groceries", amountCents:4200, ids:["a","b"]},
    {label:"Fuel", amountCents:1750, ids:["fuel"]},
    {label:"Shopping", amountCents:-475, ids:["return"]},
  ]);
  for (const m of summary.months) {
    const ids = categoryGroups(m).flatMap(g=>g.ids);
    assert.equal(new Set(ids).size,ids.length);
    assert.equal(ids.reduce((n,id)=>n+rows.find(t=>t.id===id).amountCents,0),m.spendingCents);
  }
});

test('a same-day refund works in either ID order and cannot exceed the original or cross accounts', () => {
  for (const id of ['z','0']) {
    const credit = (key,amountCents,accountId="checking") => debit(key,{amountCents,accountId,reversalOf:id});
    const data = [credit("a",-600),debit(id),credit("b",-500),credit("c",-200,"savings"),credit("d",-400)];
    const month = spendSummary(data,now).months.at(-1);
    assert.equal(month.spendingCents,0);
    assert.deepEqual(categoryGroups(month)[0].ids,[id,"a","d"]);
  }
});

test('only selected accounts in the live feed contribute, including subscriptions tracked as bills', () => {
  const history = ["10","11","12"].flatMap(month=>["checking","hidden"].map(accountId=>
    debit(accountId+month,{accountId,merchant:"Sound Club",category:"Subscriptions",date:"2026-"+month+"-02"})));
  const context = {checking:"checking",accountIds:new Set(["checking"])};
  const bills = [{id:"B",bankSource:"live",label:"Music",bankMerchant:"Sound Club",dueDate:"2026-12-02",amountCents:1000}];
  const feed = describe({rows:history}, {bills}, "live", context, now);
  assert.equal(feed.transactions.length,3);
  assert.equal(feed.spending.patterns.length,1);
  assert.equal(feed.spending.months[2].spendingCents,1000);
  assert.equal(feed.candidates.length,0);
  const [pattern] = feed.spending.patterns;
  assert.deepEqual(pattern.transactionIds,["checking10","checking11","checking12"]);
  assert.equal(alreadyTracked(pattern,bills,context.checking),true);
  assert.equal(alreadyTracked(pattern,[{label:"SOUND - club"}],"savings"),false);
  assert.equal(alreadyTracked(pattern,[{label:"SOUND - club"}],"checking"),true);
});

test('bank descriptions group into household categories and retain unknown labels',()=>{
  for (const [bank,household] of [
    ['LOAN PAYMENTS BNPL','Buy now, pay later'],['GENERAL MERCHANDISE ONLINE MARKETPLACES','Shopping'],
    ['RENT AND UTILITIES INTERNET AND CABLE','Utilities & phone'],['GENERAL SERVICES INSURANCE','Insurance'],
    ['LOAN PAYMENTS MORTGAGE PAYMENT','Housing'],['TRANSPORTATION GAS','Fuel'],
    ['FOOD_AND_DRINK_RESTAURANT','Dining & drinks'],['LOAN PAYMENTS CREDIT CARD PAYMENT','Card payments'],
    ['Other','Other'],['','Other'],['ART SUPPLIES','Art supplies']
  ]) assert.equal(categoryLabel(bank),household);
});

test('missing history and errors never present a zero spending estimate',()=>{
  const ui = {intro:x=>x,section:(x,y)=>x+y,action:()=>'',nav:()=>'',note:x=>x};
  assert.match(spendingPage(null,null,ui),/Choose your accounts/);
  ui.source="live";
  assert.match(spendingPage(null,"Retry",ui),/Activity unavailable/);
  assert.match(spendingPage({connected:true,transactions:[]},null,ui),/Waiting for activity/);
});
