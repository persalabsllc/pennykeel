import test from 'node:test';
import assert from 'node:assert/strict';
import {postedPayHistory,payRange} from '../public/pay-history.mjs';
import {alertCandidates} from '../src/alert-rules.mjs';
import {describe} from '../src/transactions.mjs';
import {buildAdvice} from '../src/advisory.mjs';
import {answerPenney,askPenney,clearPenney,submitQuestion,penneyPage} from '../public/penney.mjs';

const outlook='Will I be better off next month?';
const history='Can you look at my recent payroll deposits and estimate my income for next month?';
const now='2026-12-13T17:00:00.000Z', source='live';
const deposit=(date,cents,merchant='Atlas Payroll',extra={})=>({
  id:date+'-'+merchant,accountId:'checking',date,amountCents:-cents,merchant,
  category:'Income Wages',pending:false,transfer:false,...extra
});
// Payment dates shift around weekends. A separate commission can post alongside a draw.
const payRows=[
  deposit('2026-08-16',165000),
  deposit('2026-09-01',167500),deposit('2026-09-15',145000),
  deposit('2026-09-15',53000,'Atlas Commission'),deposit('2026-09-29',138000),
  deposit('2026-10-14',163000),deposit('2026-10-30',171000),
  deposit('2026-11-13',165500),deposit('2026-11-13',163800,'Atlas Commission'),
  deposit('2026-11-25',169500),deposit('2026-12-01',147000)
];
async function household({payType='draw',changingJobs=false,rows=payRows,cash=25000,income=null}={}) {
  const nextPayday='2026-12-15';
  const accounts=[{id:'checking',kind:'checking',availableCents:cash,observedAt:now},
    {id:'reserve',kind:'savings',availableCents:10000,observedAt:now}];
  const bills=[{id:'rent',label:'Rent',dueDate:'2027-01-01',amountCents:115000,bankSource:source,
    bankAccountId:'checking',priority:'essential',status:'open',reflected:false,verified:true}];
  const state={planning:{source,confirmed:true,primaryAccountId:'checking',savingsAccountIds:['reserve']},
    profile:{nextPayday,timeZone:'America/New_York',horizonDays:30,essentialsCents:45000,cushionCents:50000,goal:'balanced'},
    accounts,bills,coach:{personal:{payType,changingJobs},income},goals:{items:[]}};
  const bank=describe({rows,meta:{as_of:now,provider_updated_at:now,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
    state,source,{checking:'checking',accountIds:new Set(['checking','reserve'])},now);
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  assert.equal(plan.status,'ready');
  return {key:'fictional-household',source,plan,bank,state,bills,ready:true};
}

function shown(answer) {
  return [answer.text,answer.note,...(answer.parts||[]).map(([label])=>label)].join(' ');
}
function scenarios(answer) {
  const output=shown(answer);
  for(const label of ['Conservative','Typical','Optimistic'])assert.match(output,new RegExp('\\b'+label+'\\b','i'));
  assert.ok(answer.parts?.filter(([,n])=>Number.isSafeInteger(n)).length>=3 ||
    (output.match(/\$[\d,.]+/g)||[]).length>=3,output);
}

test('history-based payroll questions distinguish January income from a Jan 13 outlook across pay arrangements',async()=>{
  const changed=payRows.map(row=>row.date<'2026-10-01'?{...row,merchant:'Old Mill Payroll'}:row);
  for(const options of [{payType:'draw'},{payType:'variable'},{changingJobs:true,rows:changed},
    {payType:'multiple',rows:[...payRows,deposit('2026-10-08',45000,'Oak Payroll'),deposit('2026-11-08',47500,'Oak Payroll')]}]){
    const c=await household(options),before=structuredClone(c);
    const comparison=answerPenney(outlook,c);
    scenarios(comparison);
    assert.match(shown(comparison),/Jan(?:uary)? 13\b/i);
    const projection=answerPenney(history,c,comparison.context);
    scenarios(projection);
    assert.match(shown(projection),/\bJan(?:uary)?\b/i);
    assert.doesNotMatch(shown(projection),/\bJan(?:uary)? 13\b/i);
    assert.equal(c.plan.safeToSpendCents,0);
    assert.equal(c.plan.availableCents,25000);
    const spend=answerPenney('What can I spend today?',c,projection.context);
    assert.equal(spend.view,'budget');
    assert.deepEqual(spend.parts.map(([,n])=>n),[25000,0]);
    assert.deepEqual(structuredClone(c),before);
  }
});

test('three message conversation works locally, offline and with a conflicting AI answer without sharing bank history',async()=>{
  for(const mode of ['local','offline','conflict']){
    clearPenney();
    const c=await household();
    const sent=[];
    if(mode!=='local'){
      c.state.analyst={snapshot:'qa',planChatEnabled:false};
      c.askAI=async(...args)=>{
        sent.push(args);
        if(mode==='offline')throw Object.assign(new Error('offline'),{status:503});
        return {snapshot:'qa',intent:'conversation',message:'Hi there!'};
      };
    }
    const ask=q=>submitQuestion(q,()=>c);
    scenarios(await ask(outlook));
    await ask('Can you look at');
    scenarios(await ask(history));
    const html=penneyPage(c);
    assert.match(html,/Conservative/i);
    assert.match(html,/Optimistic/i);
    if(mode!=='local')assert.ok(sent.length);
    for(const [q,earlier,...extra] of sent){
      assert.ok([outlook,'Can you look at',history].includes(q));
      assert.deepEqual(extra,[]);
      assert.ok(earlier.every(x=>[outlook,'Can you look at'].includes(x)));
    }
    assert.doesNotMatch(JSON.stringify(sent),/Atlas|115000|2026-12|checking/);
  }
});

test('transfers, stale payroll and savings deposits do not change either estimate or fund spending',async()=>{
  const clean=await household(), contaminated=await household({rows:[...payRows,
    deposit('2026-08-01',9977100),deposit('2026-10-09',7555500,'Atlas Payroll',{transfer:true}),
    deposit('2026-11-12',8877800,'Atlas Payroll',{accountId:'reserve'})]});
  assert.equal(contaminated.bank.payday.sources.flatMap(s=>s.deposits).length,payRows.length);
  for(const q of [outlook,history]){
    const expected=answerPenney(q,clean);
    scenarios(expected);
    const result=answerPenney(q,contaminated);
    assert.deepEqual(result.parts,expected.parts);
    assert.equal(result.text,expected.text);
  }
  const empty=await household({rows:[],cash:400000});
  const funded=await household({cash:400000});
  assert.ok(empty.plan.safeToSpendCents>0);
  assert.equal(funded.plan.safeToSpendCents,empty.plan.safeToSpendCents);
  assert.equal(funded.plan.savingsCents,empty.plan.savingsCents);
});

test('the 120 days in a payroll question describe past deposit history',async()=>{
  const c=await household();
  // The 90 complete monthly windows have quartiles of $3,340, $3,655 and $5,003
  // when the two split paydays are counted as $1,980 and $3,293.
  for(const q of [history,'Use my last 120 days of payroll to forecast my income for next month',
    'Can you use my pay from the last 120 days to forecast my income next month?']){
    const answer=answerPenney(q,c);
    scenarios(answer);
    const values=(answer.parts||[]).map(([,value])=>value);
    const dollars=shown(answer).replaceAll(',','');
    for(const n of [334000,365500,500300])assert.ok(values.includes(n)||dollars.includes('$'+n/100),shown(answer));
  }
});

test('assumptions explain the selected range and one explicit trial replaces all projected receipts',async()=>{
  const c=await household();
  const projected=answerPenney(outlook,c);
  const selected=answerPenney('What if it is conservative?',c,projected.context);
  const detail=answerPenney('What are you assuming?',c,selected.context);
  assert.match(shown(detail),/\b11\b/);
  assert.match(shown(detail),/\$16,483(?:\.00)?/);
  // $250 on hand + conservative pay - rent - 32 days of essentials.
  assert.deepEqual(detail.parts.map(([,n])=>n),[25000,334000,-115000,-48000,196000]);
  const trial=answerPenney('I expect $6,500 by January 13',c,detail.context);
  const math=answerPenney('Show the math',c,trial.context);
  assert.deepEqual(math.parts.map(([,n])=>n),[25000,650000,-115000,-48000,512000]);
  assert.equal(c.plan.safeToSpendCents,0);
  assert.equal(c.state.coach.income,null);
});

test('stale or mismatched bank data and a pending match block the historical forecast',async()=>{
  const c=await household();
  const rows=[...payRows,deposit('2026-12-13',270000,'Atlas Payroll',{pending:true})];
  const pending=await household({rows,
    income:{date:'2026-12-15',followingDate:'2026-12-30',baseCents:270000,commissionCents:0,otherCents:0}});
  assert.ok(pending.plan.paycheckHold);
  const noSavedCheck=await household({rows});
  for(const q of [outlook,history])assert.doesNotMatch(shown(answerPenney(q,noSavedCheck)),/optimistic|conservative/i);
  for(const blocked of [pending,{...c,waiting:true},{...c,plan:{...c.plan,observedAt:'2026-12-13T16:00:00Z'}},
    {...c,bank:{...c.bank,payday:{...c.bank.payday,accountId:'other'}}}]){
    for(const q of [outlook,history]){
      const answer=answerPenney(q,blocked);
      assert.doesNotMatch(shown(answer),/conservative|optimistic/i);
      assert.ok(!answer.parts && !answer.projection);
    }
  }
});

test('history discussion never authorizes payments or overwrites a dated purchase, explicit income or no-pay scenario',async()=>{
  clearPenney();
  const c=await household(),before=structuredClone(c);
  const ask=q=>askPenney(q,c);
  ask(outlook);
  const none=ask('What if there are no deposits?');
  assert.doesNotMatch(shown(none),/optimistic|conservative/i);
  assert.equal(none.context.outlook.mode,'none');
  ask(history);
  assert.equal(ask('Can you pay my rent?').view,'bills');
  ask('Can I afford to spend $500 on a fish tank next month?');
  const dated=ask('18th');
  assert.equal(dated.context.date,'2027-01-18');
  assert.equal(dated.context.amount,50000);
  const total=ask('By January 15th I should have an additional 6500 in income deposits');
  assert.equal(total.projection.amount,50000);
  assert.equal(total.projection.testPay,650000);
  assert.equal(total.projection.testPayDate,'2027-01-15');
  assert.deepEqual(structuredClone(c),before);
});

test('past total, payday size, calendar month and exact-day estimates use different windows',async()=>{
  const c=await household();
  const actual=answerPenney('How much did I make over the last 120 days?',c);
  assert.match(actual.text,/\$16,483.00 across 11 posted payroll deposits/);
  const single=answerPenney('What is my typical paycheck?',c);
  assert.equal(single.parts[1][1],167500);
  assert.match(single.text,/9 pay dates/);
  for(const q of ['How much money will I make next month?', 'What income can I expect in January based on the last 120 days?',
    'Can you estimate what I will make next month based on my last 120 days?', 'What pay can I expect next month?',
    'Pay forecast','Show my conservative, typical and optimistic forecasts based on the last 120 days of payroll.']){
    const month=answerPenney(q,c);
    assert.equal(month.parts?.[1][1],365500,q);
    assert.match(month.text,/January/);
    assert.match(answerPenney('What are you basing that on?',c,month.context).text,/percentiles/);
  }
  for(const [days,median] of [[30,365500],[60,801300],[90,1315800]]){
    const period=answerPenney('Use my last 120 days of pay to estimate the next '+days+' days',c);
    assert.equal(period.parts[1][1],median);
    assert.match(answerPenney('Show the math',c,period.context).text,new RegExp(days+'-day'));
  }
});

test('historical outlook excludes a manual check, and a what-if total replaces the range',async()=>{
  const income={date:'2026-12-15',followingDate:'2026-12-30',baseCents:270000,commissionCents:0,otherCents:0};
  const c=await household({income});
  const a=answerPenney('Will I be better off next month based on my last 120 days of payroll?',c);
  assert.match(a.note,/\$2,700.00 Dec 15/);
  assert.deepEqual(a.parts.map(([,n])=>n),[196000,227500,362300]);
  const low=answerPenney('What if pay is conservative?',c,a.context);
  assert.equal(low.context.outlook.history,'conservative');
  const trial=answerPenney('What if I get $6500 by January 13?',c,low.context);
  assert.equal(trial.context.outlook.estimate.cents,650000);
  assert.equal(answerPenney('Show the math',c,trial.context).parts.at(-1)[1],512000);
  assert.equal(c.plan.paycheck.incomeCents,270000);
  assert.equal(c.plan.safeToSpendCents,0);
});

test('pending payroll cannot release cash, recommend payments or create a false spending alert',async()=>{
  for(const merchant of ['Atlas PAYROLL0910','Atlas Pay Check','Atlas COMMISSION0131','Atlas Direct Deposit']){
    const rows=[...payRows,deposit('2026-12-13',400000,merchant,{pending:true,category:'Income'}),
      deposit('2026-12-12',-1555,'Cafe',{category:'Food and Drink Restaurants'})];
    const c=await household({rows,cash:410000});
    assert.match(c.plan.paycheckHold,/pending/);
    for(const key of ['safeToSpendCents','monthlyFunRemainingCents','savingsCents','investingCents','debtCents'])assert.equal(c.plan[key],0);
    assert.ok(!c.plan.actions.some(a=>a.decision==='pay'));
    assert.equal(alertCandidates({...c,feed:c.bank,now}).filter(a=>['spending','saving','shortfall'].includes(a.kind)).length,0);
  }
});

test('boundary, reversals, repeated references and missing coverage are handled without guessing',async()=>{
  const early=deposit('2026-08-15',1000000);
  const returned=deposit('2026-10-07',1000000);
  const reversal=deposit('2026-10-11',-1000000,'Returned payroll',{reversalOf:returned.id});
  const rows=[early,returned,reversal,...payRows.map(t=>({...t,merchant:'Example PAYROLL1125',category:'Income'}))];
  const c=await household({rows});
  c.bank.payday.sources.push(structuredClone(c.bank.payday.sources[0]));
  const h=postedPayHistory(c);
  assert.equal(h.start,'2026-08-16');
  assert.equal(h.days,120);
  assert.equal(h.totalCents,1648300);
  assert.equal(h.depositCount,11);
  assert.equal(h.dayCount,9);
  assert.equal(payRange(h).typical,365500);
  assert.equal(payRange(postedPayHistory(await household({rows:payRows.slice(-2)}))),null);
  assert.equal(payRange(postedPayHistory(await household({rows:payRows.slice(0,1)}))),null);
  const stale=payRange(postedPayHistory(await household({rows:payRows.slice(0,5)})));
  assert.equal(stale.conservative,0);
  assert.match(stale.warning,/35 days/);
});

test('a posted replacement clears its pending hold and enters only once as available cash',async()=>{
  const pending=deposit('2026-11-30',200000,'Atlas Payroll',{pending:true,id:'authorization'});
  const posted=deposit('2026-12-01',200000,'Atlas Payroll',{pendingTransactionId:'authorization',id:'settlement'});
  const c=await household({cash:410000,rows:[...payRows,pending,posted]});
  const once=await household({cash:410000,rows:[...payRows,posted]});
  assert.ok(!c.plan.paycheckHold);
  assert.equal(postedPayHistory(c).totalCents,1848300);
  assert.equal(c.plan.availableCents,410000);
  assert.ok(c.plan.safeToSpendCents>0);
  assert.equal(c.plan.safeToSpendCents,once.plan.safeToSpendCents);
  assert.deepEqual(answerPenney(outlook,c).parts,answerPenney(outlook,once).parts);
});

test('missing dated pay uses a purchase-day range with goals protected and no assumed approval',async()=>{
  clearPenney();
  const c=await household();
  c.plan.goalFunding={protectedCents:20000};
  const ask=q=>askPenney(q,c);
  ask('Can I afford to spend $500 on a fish tank next month?');
  const purchase=ask('18th');
  scenarios(purchase);
  assert.match(purchase.text,/\$500\.00 fish tank/);
  assert.match(purchase.text,/Jan 18/);
  assert.match(purchase.note,/after bills/);
  const low=ask('What about conservative?');
  assert.equal(low.context.historyPurchase,'conservative');
  const math=ask('Show the math');
  assert.deepEqual(math.parts.map(([,n])=>n),[25000,336000,-20000,-115000,-55500,-50000,120500]);
  assert.equal(math.parts.at(-1)[1],low.parts[0][1]);
  const explicit=ask('By January 15th I should have an additional 6500 in income deposits');
  assert.equal(explicit.projection.amount,50000);
  assert.equal(explicit.projection.testPay,650000);
  assert.equal(c.plan.safeToSpendCents,0);
});
