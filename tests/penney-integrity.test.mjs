import test from 'node:test';
import assert from 'node:assert/strict';
import {describe} from '../src/transactions.mjs';
import {buildAdvice} from '../src/advisory.mjs';
import {holdForUpdate} from '../public/bank-refresh.mjs';
import {answerPenney,askPenney,clearPenney,penneyPage,submitQuestion} from '../public/penney.mjs';

async function household(cash=250000){
  const now='2027-01-14T01:00:00Z', source='live', nextPayday='2027-01-20';
  const accounts=[{id:'a',kind:'checking',availableCents:cash,observedAt:now}];
  const bills=[{id:'storage',label:'Storage',bankAccountId:'a',bankSource:source,verified:true,
    amountCents:10000,dueDate:'2027-01-21',priority:'normal',status:'open'}];
  const state={accounts,bills,planning:{source,primaryAccountId:'a',savingsAccountIds:[],confirmed:true},
    profile:{timeZone:'America/New_York',horizonDays:30,nextPayday,cushionCents:30000,essentialsCents:30000,goal:'balanced'},
    coach:{income:{date:nextPayday,followingDate:'2027-02-04',baseCents:170000,commissionCents:0,otherCents:0}},
    goals:{items:[]}};
  const deposit=(id,date,cents,extra={})=>({id,date,accountId:'a',amountCents:-cents,merchant:'Atlas Payroll',
    category:'Income Wages',transfer:false,pending:false,...extra});
  const rows=[deposit('a','2026-10-04',100000),deposit('b','2026-11-10',95000),
    deposit('c','2026-12-10',140000),deposit('d','2026-12-24',150000),
    deposit('e','2027-01-06',152000),deposit('commission','2027-01-06',110025,{merchant:'Atlas Commission'}),
    deposit('transfer','2027-01-07',500000,{transfer:true}),deposit('other','2027-01-09',60000,{accountId:'b'})];
  const bank=describe({rows,meta:{as_of:now,provider_updated_at:now,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
    state,source,{checking:'a',accountIds:new Set(['a'])},now);
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  assert.equal(plan.status,'ready');
  assert.equal(plan.forecast.days[0].date,'2027-01-13');
  return {state,plan,bank,bills,source,ready:true,key:'member'};
}
const updating=c=>({...c,waiting:true,ready:false,plan:holdForUpdate(c.plan,true)});

test('posted pay totals use calendar dates, split paydays and the selected account, separately from estimates',async()=>{
  const c=await household();
  const before=structuredClone(c);
  for(const q of ['How much was my last paycheck?', 'What did my most recent paycheck look like?', 'When was I paid?', 'Did my paycheck post?']){
    const reply=answerPenney(q,c,{},'outlook');
    assert.match(reply.text,/Jan 6.*\$2,620\.25.*2 posted payroll deposits/,q);
    assert.ok(!reply.projection && !reply.editPay);
  }
  assert.match(answerPenney('Was my paycheck deposited today?',c).text,/couldn’t identify.*Jan 13/);
  for(const q of ['How much did I earn in December?', 'How much did I make last month?', 'How much did I get paid last month?']){
    assert.match(answerPenney(q,c).text,/\$2,900\.00.*Dec 1 through Dec 31/);
  }
  assert.match(answerPenney('How much did I make over the past 30 days?',c).text,/\$4,120\.25.*Dec 15 through Jan 13/);
  assert.match(answerPenney('How much did I make in October?',c).note,/part of that period/);
  assert.match(answerPenney('How much did I make in June?',c).text,/earlier period/);
  const ask=q=>askPenney(q,c);
  assert.match(ask('How much did I make this month?').text,/\$2,620\.25.*Jan 1 through Jan 13/);
  assert.match(ask('What about last month?').text,/\$2,900\.00/);
  assert.match(ask('What about next month?').text,/February.*estimate/);
  assert.match(ask('What about this month?').text,/\$2,620\.25/);
  assert.equal(ask('How about shopping last month?').view,'spending');
  assert.deepEqual(structuredClone(c),before);
});

test('a negative pay scenario excludes the scheduled check, and recurring costs are not priced as single purchases',async()=>{
  const c=await household();
  const request='Can I buy a $500 laptop on Jan 26?';
  const initial=answerPenney(request,c);
  for(const q of ['What if I do not receive a paycheck?', 'What if I don’t get that check?', 'What if I receive no paychecks?']){
    const answer=answerPenney(q,c,initial.context,'payday');
    assert.match(answer.text,/no deposits/,q);
    assert.equal(answer.projection.amount,50000);
    assert.equal(answer.projection.date,'2027-01-26');
  }
  for(const q of ['Can I spend $40 a week?', 'Can I spend $20 a day?', 'Can I afford $800 a month?']){
    const result=answerPenney(q,c);
    assert.match(result.text,/one purchase amount/,q);
    assert.ok(!result.projection);
  }
  const month=answerPenney('How much will I have left after bills this month?',c);
  assert.equal(month.context.outlook.through,'2027-01-31');
  assert.equal(month.parts[1][1],250000+170000-10000-19000);
});

test('sequential questions during an update resume locally in order without carrying old answers or trials',async()=>{
  clearPenney();
  const c=await household();
  const fresh=await household(365000);
  const held=updating(c);
  fresh.askAI=async()=>assert.fail('Waiting questions must stay local');
  const q='Can I buy a $500 laptop next month?';
  for(const message of [q,'The 12th','What about $400 instead?']){
    const answer=await submitQuestion(message,()=>held);
    assert.ok(answer.updating);
    assert.doesNotMatch(answer.text,/\$/);
  }
  assert.doesNotMatch(penneyPage(held),/\$2,500|data-test-pay=/);
  assert.match(penneyPage(fresh),/data-amount="40000" data-date="2027-02-12"/);
  const math=askPenney('Show the math',fresh);
  assert.equal(math.parts[0][1],365000);
  assert.equal(math.parts.at(-2)[1],-40000);
  askPenney('My next paycheck is $7,000',fresh);
  askPenney('Can I spend $500 on Jan 25?',updating(fresh));
  assert.doesNotMatch(penneyPage(c),/700000|7,000|3,650/);
  askPenney('What was my income this month?',held);
  assert.doesNotMatch(penneyPage(held),/1,700|2,620/);
  assert.doesNotMatch(penneyPage({...fresh,key:'someone else'}),/income this month|2,620/);
});

test('an interrupted AI request stays local, keeps the requested date and ignores the old model reply',async()=>{
  clearPenney();
  const c=await household();
  c.state.analyst={snapshot:'before',chatEnabled:true};
  let resolve,calls=0;
  c.askAI=()=>new Promise(done=>{resolve=done;calls++;});
  askPenney('Could I buy a $500 laptop next month?',c);
  let current=c;
  const request=submitQuestion('The 12th',()=>current);
  current=updating(c);
  assert.match(penneyPage(current),/refresh finishes/);
  resolve({snapshot:'before',intent:'conversation',message:'Wrong snapshot'});
  await request;
  const page=penneyPage(c);
  assert.doesNotMatch(page,/Wrong snapshot|Let me check/);
  assert.match(page,/data-amount="50000" data-date="2027-02-12"/);
  assert.equal(calls,1);
  askPenney('How much did I earn this month?',current);
  clearPenney();
  assert.doesNotMatch(penneyPage(c),/earn this month|2,620/);
});
