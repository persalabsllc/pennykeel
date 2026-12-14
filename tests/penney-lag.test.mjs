import test from 'node:test';
import assert from 'node:assert/strict';
import {answerPenney,submitQuestion} from '../public/penney.mjs';

const today='2027-04-12', asOf=today+'T16:30:00Z';
// Same UTC date as the check, but still the previous evening in this household.
const providerUpdatedAt=today+'T02:15:00Z';
const report='I paid Lakeside 42 workshop rent today, $935 including a late fee. Can you link the charge in checking to that bill?';
function household(){
  const source='live';
  const state={planning:{source,primaryAccountId:'cash',confirmed:true},profile:{timeZone:'America/New_York'},analyst:{snapshot:'test'}};
  const plan={source,status:'ready',asOf,observedAt:asOf,transactionsSyncedAt:asOf,providerUpdatedAt,
    availableCents:70000,safeToSpendCents:0,forecast:{days:[{date:today}]}};
  const bank={source,connected:true,asOf,providerUpdatedAt,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'cash',through:today,newIds:[]},matches:[],
    transactions:[{accountId:'cash',amountCents:1150,date:'2027-04-07',pending:false}]};
  const saved={id:'april',label:'Lakeside 42 Workshop',amountCents:90000,status:'paid',verified:true,
    reflected:true,dueDate:'2027-04-01',bankSource:source,bankAccountId:'cash'};
  const bills=[{...saved,id:'may',status:'open',reflected:false,dueDate:'2027-05-01'},saved];
  return {key:'member',source,state,bank,plan,bills,ready:true};
}

test('missing activity uses the provider time and newest row separately, with no chat request',async()=>{
  const c=household();
  let calls=0;
  const context={...c,askAI:async()=>{calls++}};
  for(const q of ['Why aren’t transactions updating?', 'Where is my cash deposit from this morning?',
    'Why are my pending payments missing?', 'When will the missing deposit show up?',
    'It’s not seeing any transactions from today even after refresh.']){
    const answer=await submitQuestion(q,()=>context);
    assert.equal(answer.view,'activity',q);
    assert.match(answer.text,/Apr 11.*10:15\sPM.*balance updates separately.*may still be missing/,q);
    assert.match(answer.note,/Apr 7.*same list/,q);
  }
  assert.equal(calls,0);
});

test('a reported total including a fee is separate from the saved installment and bank evidence',async()=>{
  const c=household();
  c.bank.transactions.push({accountId:'reserve',amountCents:93500,date:today,pending:false},
    {accountId:'cash',amountCents:-93500,date:today,pending:false});
  const original=structuredClone(c);
  let calls=0;
  const result=await submitQuestion(report,()=>({...c,askAI:async()=>{calls++}}));
  assert.equal(calls,0);
  assert.equal(result.view,'activity');
  assert.deepEqual(result.items.map(row=>row.id),['april']);
  assert.equal(result.context.billId,'april');
  assert.equal(result.items[0].amount,90000);
  assert.match(result.text,/marked the Apr 1 bill paid.*don’t see a pending or posted \$935\.00 checking debit.*\$35\.00 above.*haven’t linked/);
  assert.doesNotMatch(result.text,/matched|owed|still due|confirmed/i);
  assert.match(result.note,/Apr 11.*balance updates separately/);
  assert.deepEqual(c,original);
  assert.equal(answerPenney('I paid Lakeside 42 Workshop for May today.',c).context.billId,'may');
  for(const amount of ['$35 late fee','$900 plus $35','$1k']){
    const answer=answerPenney('I paid Lakeside 42 Workshop today with a '+amount,c);
    assert.match(answer.text,/entry says paid.*matching posted debit/);
    assert.doesNotMatch(answer.text,/checking debit dated today/);
  }
});

test('today’s saved activity and payment evidence take precedence over assumptions about lag',()=>{
  const c=household();
  c.bank.transactions.push({accountId:'cash',amountCents:93500,date:today,pending:true});
  const candidate=answerPenney(report,c);
  assert.match(candidate.text,/pending \$935\.00 debit.*amount alone/);
  assert.equal(candidate.items[0].status.key,'paid');
  c.bank.matches=[{billId:'april',status:'reversed'}];
  assert.match(answerPenney(report,c).text,/reversed/);
  c.bank.providerUpdatedAt=c.plan.providerUpdatedAt=asOf;
  assert.doesNotMatch(answerPenney('Any pending charges?',c).text,/missing/);
  c.bank.payday.accountId='reserve';
  assert.equal(answerPenney(report,c).view,'accounts');
});

test('a new same-day feed still checks the reported debit and never treats it as a confirmed match',()=>{
  const c=household();
  c.bank.providerUpdatedAt=c.plan.providerUpdatedAt=asOf;
  c.bank.transactions.push({accountId:'cash',amountCents:93500,date:today,pending:false});
  const answer=answerPenney('I paid Lakeside 42 Workshop today. It was $935 with the late fee. Can you link it?',c);
  assert.match(answer.text,/posted \$935\.00 debit.*amount alone.*haven’t linked/);
  assert.equal(answer.context.billId,'april');
  assert.match(answerPenney('Why are transactions missing?',c).text,/Apr 12.*balance updates separately/);
});
