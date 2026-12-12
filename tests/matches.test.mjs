import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanTransactions, matchBills, recurringCandidates, spendSummary} from '../src/matches.mjs';

const now = '2026-12-12T15:30:00Z';
const makeBill = (extra={}) => ({id:'power:dec', label:'Harbor Power', amountCents:12000, dueDate:'2026-12-06', ...extra});
const tx = (id, extra={}) => ({id, accountId:'checking', merchant:'Harbor Power', amountCents:12000,
  date:'2026-12-05', pending:false, category:'RENT_AND_UTILITIES', transfer:false, ...extra});
const payment = (data, bill=makeBill()) => matchBills([bill], data, {}, now)[0];

test('posted bank evidence closes exactly one occurrence and removal reopens it', () => {
  const bills = [makeBill({id:'nov', dueDate:'2026-11-06'}), makeBill()];
  const match = matchBills(bills, [tx('post'), tx('post')], {}, now);
  assert.equal(match[0].status, 'open');
  assert.equal(match[1].status, 'matched');
  assert.equal(match[1].postedCents, 12000);
  assert.equal(match[1].remainingCents, 0);
  assert.equal(payment([]).status, 'open');
});

test('a matching token inside an unrelated payee is insufficient; aliases and account consent are exact', () => {
  assert.equal(payment([tx('post',{merchant:'Harbor Power Sports'})]).status, 'open');
  const bill = makeBill({bankAccountId:'joint', bankMerchant:'Harbor Electric & Water'});
  assert.equal(payment([tx('post')], bill).status, 'open');
  assert.equal(payment([tx('post',{accountId:'joint',merchant:'HARBOR ELECTRIC / WATER'})], bill).status, 'matched');
});

test('pending->posted avoids double counting, partial posted payments reserve the balance', () => {
  const first = tx('p',{pending:true});
  assert.equal(payment([first]).remainingCents, 12000);
  assert.equal(payment([first]).status, 'pending');
  const post = tx('d',{pendingTransactionId:'p',amountCents:4500});
  const row = payment([first,post]);
  assert.equal(row.status, 'partial');
  assert.equal(row.pendingCents, 0);
  assert.equal(row.remainingCents, 7500);
  assert.equal(payment([first,post,tx('two',{amountCents:7500})]).status, 'matched');
});

test('duplicate and oversized debits require review with the full amount reserved', () => {
  const row = payment([tx('a'), tx('b')]);
  assert.equal(row.status, 'review');
  assert.deepEqual(row.reviewIds, ['a','b']);
  assert.equal(row.remainingCents, 12000);
  assert.equal(payment([tx('too-large',{amountCents:12001})]).status, 'review');
});

test('ambiguous debit stays uncounted and user assignment resolves only the selected bill', () => {
  const bills = [makeBill({id:'first'}), makeBill({id:'second'})];
  const data = [tx('shared')];
  const rows = matchBills(bills, data, {}, now);
  assert.deepEqual(rows.map(r => r.status), ['review','review']);
  assert.deepEqual(rows.map(r => r.postedCents), [0,0]);
  const picked = matchBills(bills, data, {shared:'first'}, now);
  assert.deepEqual(picked.map(r => r.status), ['matched','open']);
});

test('a returned debit reopens and a later replacement closes the bill', () => {
  const debit = tx('debit');
  const returned = tx('returned',{date:'2026-12-07',amountCents:-12000,category:'ACH_RETURN'});
  assert.equal(payment([debit,returned]).status, 'returned');
  assert.equal(payment([debit,{...returned,merchant:'ACH RETURN Harbor Power',category:'Other'}]).status, 'returned');
  assert.equal(payment([debit]).creditorConfirmed,false);
  assert.equal(payment([debit,returned]).remainingCents, 12000);
  const replaced = payment([debit,returned,tx('replacement',{date:'2026-12-10'})]);
  assert.equal(replaced.status,'matched');
  assert.equal(replaced.postedCents,12000);
  const explicit = {...returned, merchant:'Bank return',category:'Other',reversalOf:'debit', amountCents:-2000};
  assert.equal(payment([debit,explicit]).remainingCents,2000);
});

test('unclassified merchant credit is ambiguous; other accounts cannot reverse a debit', () => {
  const credit = tx('credit',{amountCents:-12000,category:'Other',date:'2026-12-06'});
  assert.equal(payment([tx('d'),credit]).status, 'review');
  assert.equal(payment([tx('d'),credit]).remainingCents, 12000);
  assert.equal(payment([tx('d'),{...credit,reversalOf:'d',accountId:'savings'}]).status,'matched');
});

test('removed, future, malformed and inter-account activity cannot settle a bill', () => {
  assert.equal(payment([tx('t',{transfer:true}),tx('tomorrow',{date:'2026-12-13'}),
    tx('wrong',{date:'2026-11-31'}),tx('float',{amountCents:12000.2})]).status, 'open');
  assert.deepEqual(cleanTransactions([tx('p',{pending:true}),tx('d',{pendingTransactionId:'p'})],now).map(t=>t.id),['d']);
});

const monthly = (month,extra={}) => tx('pay-'+month, {date:'2026-'+month+'-05',...extra});
test('three similar monthly debits produce a stable suggestion and next expected occurrence', () => {
  const history = ['09','10','11','12'].map(m => monthly(m));
  const [candidate] = recurringCandidates(history, now);
  assert.equal(candidate.count, 4);
  assert.equal(candidate.predictedDate,'2027-01-05');
  assert.equal(candidate.amountCents,12000);
  assert.equal(candidate.id,recurringCandidates(history.slice(1),now)[0].id);
  assert.equal(candidate.frequency,'monthly');
});
test('stale, twice-monthly, irregular, one-off, and transfer samples do not suggest a bill', () => {
  const history = ['10','11','12'].map(m => monthly(m));
  assert.deepEqual(recurringCandidates(history.slice(1),now),[]);
  assert.deepEqual(recurringCandidates([...history,tx('extra',{date:'2026-11-15'})],now),[]);
  assert.deepEqual(recurringCandidates(history.map(t => ({...t,category:'FOOD_AND_DRINK'})),now),[]);
  assert.deepEqual(recurringCandidates(history.map(t => ({...t,transfer:true})),now),[]);
  assert.deepEqual(recurringCandidates(history.map((t,i) => i===1 ? {...t,amountCents:93000} : t),now),[]);
  assert.deepEqual(recurringCandidates(history,'2027-02-12'),[]);
});

test('spending summary excludes transfers, pending funds and unclassified credits and nets a recognized refund', () => {
  const data = [tx('nov',{date:'2026-11-15',amountCents:4500}), tx('dec'),
    tx('refund',{amountCents:-2400,date:'2026-12-08',category:'RETURN',reversalOf:'dec'}),
    tx('wages',{merchant:'Payroll',category:'INCOME_WAGES',amountCents:-80000}),
    tx('transfer',{merchant:'My other account',category:'TRANSFER_OUT_ACCOUNT_TRANSFER',amountCents:60000}),
    tx('p',{merchant:'Shopping',pending:true}),tx('credit',{merchant:'Someone',amountCents:-3000,category:'Unknown'})];
  const summary = spendSummary(data,now);
  assert.equal(summary.currentMonth,'2026-12');
  assert.equal(summary.previousMonth,'2026-11');
  assert.equal(summary.months.at(-1).incomeCents,80000);
  assert.equal(summary.months.at(-1).spendingCents,9600);
  assert.equal(summary.months.at(-1).byCategory.RENT_AND_UTILITIES,9600);
  assert.equal(summary.changeCents,5100);
});
