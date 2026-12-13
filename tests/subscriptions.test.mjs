import test from 'node:test';
import assert from 'node:assert/strict';
import {monthlyPatterns, recurringActivity, recurringCandidates} from '../src/matches.mjs';

const now = '2026-12-13';
const three = (extra = {}) => ['10','11','12'].map(month => ({
  id: 'charge-' + month, merchant: 'Netflix', accountId: 'checking',
  amountCents: 1499, date: '2026-' + month + '-05', pending: false,
  category: 'ENTERTAINMENT_TV_AND_MOVIES', ...extra
}));

test('spending surfaces streaming evidence without changing the possible bill list', () => {
  const charges = three();
  charges[2].amountCents = 1509;
  const history = [charges[2], charges[0], charges[1], charges[0]];
  assert.deepEqual(recurringCandidates(history, now), []);
  assert.deepEqual(monthlyPatterns(history, now), [{
    id: 'recur:checking:netflix', merchant: 'Netflix', accountId: 'checking',
    amountCents: 1499, lastAmountCents: 1509, kind: 'subscription', count: 3,
    lastDate: '2026-12-05', predictedDate: '2027-01-05', frequency: 'monthly',
    transactionIds: ['charge-10','charge-11','charge-12']
  }]);
});

test('uses stable pricing and positive signals, keeping utility bills and loans separate', () => {
  for (const category of ['PERSONAL CARE GYMS AND FITNESS CENTERS', 'ENTERTAINMENT STREAMING', 'Subscriptions', 'Memberships']) {
    const charges = three({merchant: 'Sample service', category});
    assert.equal(monthlyPatterns(charges, now)[0].kind, 'subscription');
    charges[2].amountCents = 1700;
    assert.ok(!monthlyPatterns(charges, now).some(p => p.kind === 'subscription'));
  }
  for (const category of ['RENT_AND_UTILITIES_INTERNET', 'LOAN PAYMENTS CAR PAYMENT', 'Insurance']) {
    const charges = three({merchant: 'Sample service', category});
    const [{kind, transactionIds, lastAmountCents, ...pattern}] = monthlyPatterns(charges, now);
    assert.equal(kind, 'other');
    assert.equal(lastAmountCents, 1499);
    assert.deepEqual(transactionIds, charges.map(tx => tx.id));
    assert.deepEqual([pattern], recurringCandidates(charges, now));
  }
  for (const category of ['Entertainment', 'Food and drink groceries', 'Groceries', 'General merchandise', 'Restaurants']) {
    const patterns = monthlyPatterns(three({merchant: 'Local shop', category}), now);
    assert.deepEqual(patterns, []);
  }
});

test('one scan separates unchanged bill suggestions and monthly spending patterns', () => {
  const history = [...three(), ...three({category:'Utilities',merchant:'Power'}).map(t=>({...t,id:'power-'+t.id})),
    ...three({category:'Memberships',merchant:'Club'}).map(t=>({...t,id:'club-'+t.id}))];
  const {candidates, patterns} = recurringActivity(history, now);
  assert.deepEqual(candidates, recurringCandidates(history, now));
  assert.deepEqual(patterns, monthlyPatterns(history, now));
  assert.deepEqual(candidates.map(c=>c.merchant), ['Club','Power']);
  assert.deepEqual(patterns.map(p=>p.merchant), ['Club','Netflix','Power']);
});

test('three distinct posted monthly charges from one account are required', () => {
  const [first, middle, last] = three();
  const patterns = (...charges) => monthlyPatterns(charges, now);
  for (const change of [{pending:true}, {transfer:true}, {accountId:'savings'}, {amountCents:-1499},
    {date:'2026-11-25'}, {date:'2026-09-05'}, {amountCents:2700}]) {
    assert.deepEqual(patterns(first,{...middle,...change},last), []);
  }
  assert.deepEqual(patterns(first,middle,last,{...last,id:'second'}), []);
  assert.deepEqual(monthlyPatterns(three(), '2027-02-12'), []);
  const pending = {...last,id:'pending',pending:true};
  assert.equal(patterns(first,middle,pending,{...last,pendingTransactionId:pending.id})[0].count, 3);
});

test('credits interrupt a pattern, including a differently named reversal and a prefixed refund', () => {
  const refund = {id:'credit',date:'2026-12-06',amountCents:-1499,accountId:'checking',pending:false,category:'Refund'};
  const charges = three();
  for (const merchant of ['Netflix','Refund Netflix']) {
    assert.deepEqual(monthlyPatterns([...charges,{...refund,merchant}], now), []);
  }
  assert.deepEqual(monthlyPatterns([...charges,{...refund,merchant:'Card issuer',reversalOf:'charge-12'}], now), []);
  assert.equal(monthlyPatterns([...charges,{...refund,merchant:'Netflix',accountId:'savings'}], now).length, 1);
});
