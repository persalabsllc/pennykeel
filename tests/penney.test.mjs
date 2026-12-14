import test from 'node:test';
import assert from 'node:assert/strict';
import {answerPenney,askPenney,clearPenney,penneyPage} from '../public/penney.mjs';
import {spendSummary} from '../src/matches.mjs';

const asOf='2027-01-04T12:00:00Z';
function context(){
  const state={planning:{source:'live',primaryAccountId:'checking',confirmed:true},
    profile:{horizonDays:14,essentialsCents:12600,nextPayday:'2027-01-06'},
    coach:{essentials:{gasCents:4200,groceriesCents:8400,otherCents:0},personal:{nickname:'Kai'}}};
  const bank={source:'live',connected:true,asOf,providerUpdatedAt:asOf,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'checking',sources:[],newIds:[]},matches:[{billId:'r1',status:'matched',postedCents:120000,
      matches:[{date:'2027-01-02',amountCents:120000,pending:false}]}]};
  const plan={source:'live',asOf,observedAt:asOf,transactionsSyncedAt:asOf,providerUpdatedAt:asOf,status:'ready',periodEnd:'2027-01-06',
    safeToSpendCents:8400,monthlyFunRemainingCents:12000,availableCents:85500,cushionCents:50000,protectThrough:'2027-01-31',
    forecast:{openingCents:85500,cushionCents:50000,days:[{date:'2027-01-04',billsCents:14500,essentialsCents:12600}]},
    paycheck:{date:'2027-01-06',followingDate:'2027-01-13',incomeCents:240000,stressIncomeCents:180000,stressDate:'2027-01-09',
      billsCents:14500,essentialsCents:12600,lowBalanceCents:63800,lowDate:'2027-01-06',stressLowCents:58400,stressLowDate:'2027-01-09',cushionCents:50000}};
  const bills=[{id:'r1',label:'Apartment rent',dueDate:'2027-01-01',amountCents:120000,verified:true,status:'paid',bankSource:'live'}];
  return {key:'account',source:'live',canBrief:true,plan,state,bank,bills};
}
test('hypothetical purchase and follow-ups keep amounts in cents and never change the funded plan',()=>{
  const c=context(),untouched=structuredClone(c);
  assert.match(askPenney('Can I afford to spend $40 tonight?',c).text,/\$44\.00/);
  assert.match(askPenney('What if pay is late?',c).text,/\$1,800\.00.*\$40\.00.*\$544\.00.*\$44\.00 above/);
  assert.match(askPenney('What about $55.27 instead?',c).text,/\$528\.73.*\$28\.73 above/);
  assert.match(askPenney('What if it comes on time?',c).text,/\$582\.73/);
  assert.match(askPenney('And another $54.73?',c).text,/\$110\.00 is \$26\.00 over/);
  assert.match(askPenney('What if I miss my paycheck?',c).text,/\$474\.00/);
  assert.match(answerPenney('What can I spend this month?',c).text,/\$120\.00.*\$84\.00/);
  assert.match(answerPenney('gas and groceries?',c).text,/\$42\.00.*\$84\.00.*planned amounts/);
  assert.deepEqual(c,untouched);
});
test('purchase parser does not silently turn malformed or ambiguous amounts into a recommendation',()=>{
  const c=context();
  for(const amount of ['-40','$3k','$99/weekly','$5.457','$1,00','20%','20 or 30','$4 each','25 cents']){
    assert.match(answerPenney('Can I spend '+amount+'?',c).text,/one purchase amount/,amount);
  }
  assert.match(answerPenney('Can I spend $1,400.50 on dinner?',c).text,/\$1,316\.50 over/);
  assert.match(answerPenney('Will my paycheck of $1,500 land?',c).text,/test a different take-home/);
  c.plan.paycheckHold='Review deposits first.';
  assert.match(answerPenney('What if payday is late?',c).text,/Review deposits/);
});
test('one bank match is distinct from credit by the biller, and exception states supersede manual entries',()=>{
  const c=context();
  const rent=askPenney('Did rent clear?',c);
  assert.equal(rent.items[0].status.key,'matched');
  assert.match(rent.text,/Jan 2.*biller/);
  assert.equal(askPenney('when was it due?',c).items[0].id,'r1');
  const m=c.bank.matches[0];
  for(const status of ['returned','reversed','pending','partial','review']){
    Object.assign(m,{status,postedCents:status==='partial'?501:0,matches:[]});
    const answer=answerPenney('Did my rent clear?',c);
    assert.equal(answer.items[0].status.key,status);
    assert.doesNotMatch(answer.text,/latest matching debit posted/);
  }
  assert.match(answerPenney('Did my mortgage come out?',c).text,/couldn’t match/);
  c.bills.push({...c.bills[0],id:'r2',dueDate:'2027-02-01'},{...c.bills[0],id:'r3',bankAccountId:'different'});
  assert.equal(answerPenney('Did my rent clear?',c).items.length,2);
  assert.match(answerPenney('Can you pay my rent?',c).text,/can’t send/);
});
test('category totals use posted spending from selected accounts with prior month follow-up',()=>{
  const c=context();
  const tx=(id,date,amountCents,pending=false)=>({id,merchant:'Cafe',accountId:'checking',category:'Dining',date,amountCents,pending});
  c.bank.spending=spendSummary([tx('a','2026-12-01',3100),tx('b','2027-01-01',3400),tx('c','2027-01-02',1100,true),
    {...tx('d','2026-12-07',1200),category:'Fuel'}],asOf);
  assert.match(askPenney('How much have I spent eating out this month?',c).text,/January.*Dining & drinks[^]*\$34\.00/);
  assert.match(askPenney('What about last month?',c).text,/December.*Dining & drinks[^]*\$31\.00/);
  assert.match(askPenney('Gas last month?',c).text,/Fuel[^]*\$12\.00/);
  assert.match(askPenney('How much have I spent on groceries?',c).text,/don’t see posted/);
});
test('expired data, account changes, missing setup and plan holds do not reuse an old spending decision',()=>{
  for(const change of [
    c=>c.waiting=true,c=>c.source=null,c=>c.bank.connected=false,c=>c.bankError='error',
    c=>c.plan.status='hold',c=>c.plan.previewOnly=true,c=>c.plan.creditHoldReasons=['Check credit'],
    c=>c.state.planning.primaryAccountId='other',c=>c.bank.payday.newIds=['first'],c=>c.plan.paydayReview=true,
    c=>c.plan.observedAt='2027-01-04T11:45:00Z',c=>c.bank.providerUpdatedAt='2027-01-04T09:05:00Z',
    c=>c.plan.forecast=null]){
    const c=context();
    askPenney('Can I spend $40?',c);
    assert.match(penneyPage(c),/\$44\.00/);
    change(c);
    assert.doesNotMatch(penneyPage(c),/\$44\.00|OpenAI briefing|Can I spend \$40/,String(change));
    assert.doesNotMatch(askPenney('Can I spend $40?',c).text,/\$/,String(change));
  }
});
test('chat is scoped, clearable and escapes both user questions and register data',()=>{
  const c=context();
  c.bills[0].label='Rent <img onerror=alert(1)>';
  c.bills[0].id='r1" onclick="bad()';
  askPenney('Did my rent clear? <script>alert(1)</script>',c);
  assert.doesNotMatch(penneyPage(c),/<script>|<img| onclick="bad/);
  assert.match(penneyPage(c),/Rent &lt;img/);
  assert.doesNotMatch(penneyPage({...c,key:'other'}),/Rent &lt;img/);
  askPenney('Can I spend $40?',c);
  assert.doesNotMatch(penneyPage({...c,plan:{...c.plan}}),/\$44\.00/);
  askPenney('Can I spend $40?',c);
  clearPenney();
  assert.doesNotMatch(penneyPage(c),/\$44\.00/);
});


test('without a pay estimate, stress through the delayed date using current checking and no deposits',()=>{
  const c=context();
  c.plan.paycheck=null;
  c.plan.forecast.delayDays=3;
  for(let n=5;n<11;n++)c.plan.forecast.days.push({date:'2027-01-'+String(n).padStart(2,'0'),billsCents:0,essentialsCents:100});
  askPenney('Can I spend $40?',c);
  const late=askPenney('What if pay is late?',c);
  assert.match(late.text,/no deposits through Jan 9.*\$40\.00.*\$539\.00/);
  assert.equal(late.view,'forecast');
  assert.match(answerPenney('How much can I spend until payday?',c).text,/\$84\.00/);
  assert.match(answerPenney('Gas and groceries until payday?',c).text,/\$42\.00.*\$84\.00/);
});
test('a payroll search only references identified deposits and a question about a past payment opens evidence',()=>{
  const c=context();
  assert.match(answerPenney('Did my paycheck post?',c).text,/haven’t identified/);
  c.bank.payday.sources=[{deposits:[{date:'2026-12-29',amountCents:140000}]},{deposits:[{date:'2027-01-03',amountCents:34000}]}];
  assert.match(answerPenney('Did my paycheck post?',c).text,/Jan 3.*\$340\.00/);
  assert.match(answerPenney('Did I pay my rent?',c).text,/matching debit posted/);
  assert.match(answerPenney('Any bills due?',c).text,/posted bank match/);
  assert.equal(answerPenney('How much did I spend at Store X?',c).view,'activity');
});
