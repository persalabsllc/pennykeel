import assert from 'node:assert/strict';
import test from 'node:test';
import {billStatus, billTimeline, billRegister} from '../public/bill-status.mjs';
import {matchBills} from '../src/matches.mjs';

const bill = {id:'home', label:'Rent', amountCents:100000, dueDate:'2026-12-01', verified:true, status:'open'};
const debit = {id:'d', accountId:'checking', merchant:'Rent', amountCents:100000, date:'2026-12-01', pending:false};
const returned = {...debit,id:'r',amountCents:-100000,date:'2026-12-02',reversalOf:'d'};
const manual = {...bill,status:'paid',reflected:true};
const evidence = (...rows) => matchBills([bill],rows,{},'2026-12-10T00:00:00Z')[0];
const ui = {
  esc: s => String(s).replaceAll('<','&lt;').replaceAll('"','&quot;'),
  usd: n => '$' + (n/100).toFixed(2),
  when: date => date, accountName: () => 'A <bank>',
};

test('manual statuses never imply a posted payment or a biller receipt',()=>{
  for(const status of ['paid','submitted','issued','scheduled']) {
    const result=billStatus({...bill,status},evidence());
    assert.equal(result.key,status);
    assert.notEqual(result.group,'posted');
  }
  assert.equal(billStatus(manual, evidence(), {status:'user_confirmed'}).label,'Marked paid by you');
  assert.equal(billStatus(bill,undefined,{inFlight:true}).key,'submitted');
  assert.equal(billStatus(bill,undefined).group,'upcoming');
  assert.equal(billStatus({...bill,requiresReview:true},evidence()).key,'unverified');
  assert.match(billStatus(bill,undefined).detail,/don’t have bank evidence/);
});

test('conflicting historical entries and stale match choices prompt review before payment',()=>{
  const invalid=billStatus({...bill,reflected:true},evidence());
  assert.equal(invalid.group,'review');
  assert.match(invalid.detail,/before paying/);
  const stale=billStatus(bill,{status:'review',staleAssignment:true,assignedIds:['d']});
  assert.equal(stale.group,'review');
  assert.match(stale.detail,/no longer matches/);
});
test('a bank exception takes priority over the user’s record until a replacement clears',()=>{
  const m=evidence(debit,returned);
  assert.equal(billStatus(manual,m).key,'returned');
  assert.equal(billStatus(manual,{status:'reversed'}).key,'reversed');
  assert.equal(billStatus(manual,evidence(debit,{...debit,id:'extra'})).group,'review');
  assert.equal(billStatus(manual,evidence(debit,{...debit,id:'extra',pending:true})).group,'review');
  const resolved=evidence(debit,returned,{...debit,id:'new',date:'2026-12-04'});
  const result=billStatus(manual,resolved);
  assert.equal(result.label,'Posted at bank');
  assert.match(result.detail,/Check with the biller/);
  const html=billTimeline(manual,m,null,ui);
  assert.match(html,/Returned[\s\S]*Your entry · Marked paid by you[\s\S]*Debit posted[\s\S]*Money returned/);
  assert.doesNotMatch(html,/\$-1000|<bank>/);
});

test('partial and pending events retain separate meanings, even after a manual update',()=>{
  const pending={...debit,pending:true,id:'p',amountCents:20000};
  const partial={...debit,amountCents:80000};
  assert.equal(billStatus(manual,evidence(pending)).label,'Pending at bank');
  assert.equal(billStatus(manual,evidence(partial)).key,'partial');
  const both=evidence(partial,pending);
  assert.equal(billStatus(manual,both).label,'Partial + pending');
  assert.equal(billStatus(manual,both).group,'review');
  const html=billTimeline(manual,both,null,ui);
  assert.match(html,/Debit posted · \$800.00/);
  assert.match(html,/Pending · \$200.00/);
  const posted={...pending,id:'d2',pending:false,pendingTransactionId:'p'};
  assert.equal(billStatus(manual,evidence(partial,pending,posted)).group,'posted');
});

test('register prioritizes returns, keeps bill and bank text escaped and preserves the active filter',()=>{
  const first={...bill,id:'<other>',label:'<br>',verified:false};
  const second={...manual,id:'"oops'};
  const m=evidence(debit,returned);
  const html=billRegister([first,second],new Map([[second.id,m]]),[], 'review',ui);
  assert.match(html,/id="bills-review"[^>]*checked/);
  assert.match(html,/data-id="&quot;oops"[\s\S]*Returned[\s\S]*data-id="&lt;other>"[\s\S]*Check statement/);
  assert.doesNotMatch(html,/<br>|Marked paid|<other>/);
  const tx={...m,matches:[{...debit,merchant:'<img>'}]};
  assert.doesNotMatch(billTimeline(first,tx,null,ui),/<img>|<bank>|<br>/);
  assert.match(billRegister([],new Map(),[],null,ui),/first bill/);
  const savings={...bill,bankAccountId:'savings'};
  assert.match(billRegister([savings],new Map(),[],null,{...ui,primary:'checking'}),/Outside checking plan/);
  assert.doesNotMatch(billRegister([bill],new Map(),[],null,{...ui,primary:'checking'}),/Outside checking plan/);
});
