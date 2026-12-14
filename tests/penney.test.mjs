import test from 'node:test';
import assert from 'node:assert/strict';
import {answerPenney,askPenney,clearPenney,penneyPage,submitQuestion} from '../public/penney.mjs';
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
    assert.doesNotMatch(penneyPage(c),/\$44\.00|My briefing|Can I spend \$40/,String(change));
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

function winter() {
  const c=context();
  c.state.profile.nextPayday=c.plan.periodEnd='2026-12-15';
  c.plan.paycheck=null;
  c.plan.safeToSpendCents=0;
  c.plan.protectThrough='2026-12-31';
  c.plan.asOf=c.plan.observedAt=c.plan.transactionsSyncedAt=c.plan.providerUpdatedAt=
    c.bank.asOf=c.bank.providerUpdatedAt='2026-12-13T16:00:00Z';
  c.plan.forecast={nextPayday:c.plan.periodEnd,delayDays:3,openingCents:70000,cushionCents:50000,
    days:Array.from({length:90},(_,i)=>({date:new Date(Date.UTC(2026,11,13+i)).toISOString().slice(0,10),
      billsCents:[4,37].includes(i)?200000:0,essentialsCents:1000}))};
  return c;
}

test('a purchase correction preserves the price and date, then accepts a one-check estimate and follow-ups',()=>{
  const c=winter(),before=structuredClone(c);
  const ask=q=>askPenney(q,c);
  assert.match(ask('Can i afford to buy a new $800 paycheck in mid january?').text,/day in January/);
  const corrected=ask('I meant can i buy an $800 fishtank january 15th');
  assert.equal(corrected.projection.date,'2027-01-15');
  assert.equal(corrected.projection.amount,80000);
  assert.match(corrected.text,/fish tank.*Jan 15.*take home.*Dec 15/);
  assert.doesNotMatch(corrected.text,/one purchase amount|over your.*extras/);
  assert.match(ask('Can i spend $800 in january?').text,/Jan 15.*rough estimate/);
  const pay=ask('About $5400');
  assert.equal(pay.projection.testPay,540000);
  assert.equal(pay.projection.amount,80000);
  assert.match(pay.text,/Jan 15.*\$5,400.00 on Dec 15 only/);
  assert.equal(pay.parts[0][1],70000+540000-400000-50000-80000);
  const stress=ask('What if pay is late?');
  assert.match(stress.text,/Jan 15.*\$4,050.00 on Dec 18/);
  assert.equal(stress.projection.scenario,'stress');
  assert.equal(ask('What if it’s on time?').projection.scenario,'expected');
  assert.equal(ask('What about $500 instead?').projection.amount,50000);
  const math=ask('Show the math');
  assert.equal(math.parts.at(-1)[1],70000+540000-200000-34000-50000);
  assert.equal(ask('What if there are no deposits?').projection.scenario,'none');
  assert.deepEqual(c,before);
});

test('months, follow-up days, holding the estimate, and the end of a forecast use the household calendar',()=>{
  const c=winter();
  assert.match(askPenney('Can I spend $800 in January?',c).text,/Which day in January/);
  assert.equal(askPenney('the 15th',c).projection.date,'2027-01-15');
  assert.match(askPenney('Can I buy a fish tank for $800 on May 5?',c).text,/forecast runs through Mar/);
  assert.match(askPenney('Can I spend $800 on February 31?',c).text,/month and day/);
  c.plan.paycheckHold='Verify deposits first.';
  assert.match(answerPenney('Can I buy an $800 tank on January 15th?',c).text,/Verify deposits/);
  c.waiting=true;
  assert.doesNotMatch(askPenney('Can I afford an $800 tank on Jan 15th?',c).text,/\$/);
});

test('a saved check is counted once, a low before a purchase stays distinct, and unknowns get a clarification',()=>{
  const c=winter();
  const f=c.plan.forecast;
  f.openingCents=0;
  f.manualPay=true;
  c.plan.paycheck={source:'manual',date:f.nextPayday,incomeCents:700000,followingDate:'2026-12-30',
    stressIncomeCents:400000,stressDate:'2026-12-18'};
  const a=askPenney('Can I buy a tank for $800 Jan 15?',c);
  assert.match(a.text,/Jan 15.*earlier gap.*\$7,000.00.*Dec 15 only/);
  assert.equal(a.parts[0][1],170000);
  assert.match(askPenney('Can I spend $80 tomorrow?',c).text,/over your funded allowance/);
  assert.match(answerPenney('Can I spend $20 or $80 in January?',c).text,/single price/);
});

test('chat sharing is opt-in, excludes local questions, limits context, and falls back on failure',async()=>{
  const c=winter();
  c.state.analyst={snapshot:'snapshot'};
  const runs=[];
  const ask=q=>submitQuestion(q,()=>c);
  await ask('My private question');
  c.askAI=async(question,history)=>{
    runs.push({question,history});
    return {snapshot:'snapshot',intent:'purchase',message:'Let’s check that tank.'};
  };
  await submitQuestion('Any bills due?',()=>c,false);
  assert.equal(runs.length,0);
  const first=await ask('Thinking of a $500 tank on January 21st');
  assert.match(first.text,/\$500.00 tank.*Jan 21/);
  assert.doesNotMatch(first.text,/Let’s check that tank/);
  assert.deepEqual(runs[0].history,[]);
  await ask('What about $700 instead?');
  await ask('Actually $800 instead');
  await ask('January 15 instead');
  assert.deepEqual(runs[3].history,['What about $700 instead?','Actually $800 instead']);
  c.askAI=async()=>{throw Error('Network');};
  const fallback=await ask('Can I buy something for $300 Jan 10th?');
  assert.match(fallback.text,/Jan 10/);
  assert.equal(fallback.note,undefined);
  assert.doesNotMatch(penneyPage(c),/OpenAI|Local answer|unavailable/i);
  c.askAI=async()=>{throw Error('No calls allowed');};
  c.waiting=true;
  assert.match((await ask('Can I spend $100?')).text,/refresh/);
});

test('a canceled conversation discards a pending model response',async()=>{
  const c=winter();
  c.state.analyst={snapshot:'s'};
  let finish;
  c.askAI=()=>new Promise(resolve=>{finish=resolve;});
  const pending=submitQuestion('Hi there',()=>c);
  clearPenney();
  finish({snapshot:'s',intent:'conversation',message:'Private response'});
  await pending;
  assert.doesNotMatch(penneyPage(c),/Private response|Hi there/);
});

test('a paycheck change, skipped check and projected balance stay tied to the dated purchase',()=>{
  const c=winter();
  const ask=q=>askPenney(q,c);
  ask('Can I buy a fish tank for $800 on January 15?');
  const expected=ask('My pay is $5400');
  assert.match(expected.text,/fish tank.*Jan 15/);
  assert.equal(expected.projection.testPay,540000);
  const changed=ask('What if my paycheck is $4800 instead?');
  assert.equal(changed.projection.testPay,480000);
  assert.equal(changed.projection.amount,80000);
  assert.equal(changed.projection.date,'2027-01-15');
  const left=ask('What would I have left?');
  assert.match(left.text,/Jan 15/);
  assert.equal(left.parts.at(-1)[1],70000+480000-200000-34000-80000);
  for(const q of ['What if I miss my paycheck?','What if no paycheck?','What if it doesn’t come?']) {
    const skip=ask(q);
    assert.equal(skip.projection.scenario,'missed');
    assert.match(skip.text,/Jan 15.*no deposits/);
  }
  assert.equal(ask('What about on time?').projection.testPay,480000);
  assert.match(ask('Pay my rent $400').text,/can’t send/);
  assert.match(answerPenney('Can I spend $800 tomorrow?',c).text,/over your funded allowance/);
  assert.match(answerPenney('Can I spend $50 on Dec 13?',c).text,/over your funded allowance/);
});

test('the budget question distinguishes expected money from funded extras',()=>{
  const c=winter();
  c.plan.paycheck={source:'manual',date:c.plan.periodEnd,followingDate:'2026-12-30',
    incomeCents:300000,marginCents:32000,lowBalanceCents:25000,cushionCents:50000,lowDate:'2026-12-14'};
  const answer=answerPenney('How’s my budget?',c);
  assert.match(answer.text,/no room for extras.*\$3,000.00.*Dec 15.*\$320.00 above.*Dec 30.*Dec 14/);
  assert.equal(answer.parts[1][1],0);
  assert.equal(answerPenney('Can I swing an $800 tank on Jan 15?',c).projection.amount,80000);
});

test('an aquarium, approximate day and income total remain distinct through uncertainty and failed requests',async()=>{
  for(const mode of ['local','model','error','wrong intent']) {
    const c=winter();
    const before=structuredClone(c.plan);
    c.state.analyst={snapshot:'snap',chatEnabled:true};
    if(mode!=='local') c.askAI=async q=>{
      if(mode==='error')throw Object.assign(Error('timeout'),{status:503});
      return {intent:mode==='wrong intent'?'purchase_amount':q.includes('income')?'income_estimate':q.includes('aquarium')?'purchase':'purchase_date',
        message:'Ah, you mean the aquarium.',snapshot:'snap'};
    };
    const ask=q=>submitQuestion(q,()=>c);
    const start=await ask('Next month, will I be able to afford an $800 aquarium?');
    assert.match(start.text,/Which day in January.*\$800\.00 aquarium/);
    const when=await ask('I was thinking around the 15th');
    assert.equal(when.projection.date,'2027-01-15',mode);
    assert.equal(when.projection.amount,80000);
    assert.match(when.text,/take home/);
    assert.doesNotMatch(when.text,/without another deposit/i);
    assert.equal((await ask('January 15')).projection.date,'2027-01-15');
    const pay=await ask('By january 15th i should have an additional 6500 in income deposits');
    assert.deepEqual(pay.projection,{amount:80000,date:'2027-01-15',testPay:650000,testPayDate:'2027-01-15',scenario:'expected'});
    assert.match(pay.text,/\$800\.00 aquarium.*\$6,500\.00 in total deposits by Jan 15/);
    assert.doesNotMatch(pay.text,/\$6,500\.00 aquarium|Dec 15/);
    assert.equal(pay.editPay,undefined);
    assert.equal(pay.parts[1][1],70000+650000-200000-34000-80000);
    const html=penneyPage(c);
    assert.doesNotMatch(html,/OpenAI|Local answer|unavailable|Review pay estimate|Ah, you mean/);
    assert.match(html,/data-test-pay="650000" data-test-pay-date="2027-01-15"/);
    const math=await ask('What would I have left?');
    assert.equal(math.parts.at(-1)[1],pay.parts[1][1]);
    assert.equal(math.parts[1][1],650000);
    const price=await ask('What about $600 instead?');
    assert.equal(price.projection.amount,60000);
    assert.equal(price.projection.testPay,650000);
    assert.equal(price.projection.testPayDate,'2027-01-15');
    assert.equal((await ask('What if there are no deposits?')).projection.scenario,'none');
    assert.deepEqual(c.plan,before);
  }
});
test('income totals replace other forecasts, never overwrite prices or change today’s plan',()=>{
  const c=winter();
  const ask=q=>askPenney(q,c);
  c.plan.paycheck={source:'manual',date:'2026-12-15',followingDate:'2026-12-31',incomeCents:540000};
  const before=structuredClone(c.plan);
  ask('Can I get an $800 aquarium Jan 15?');
  const pay=ask('I’m expecting $3,000 in deposits by January 12th');
  assert.equal(pay.projection.testPayDate,'2027-01-12');
  assert.equal(pay.projection.date,'2027-01-15');
  assert.equal(pay.parts[1][1],70000+300000-200000-34000-80000);
  assert.match(pay.text,/wait on the \$800.00 aquarium.*\$3,000.00.*Jan 12.*Jan 31.*\$2,100.00 below/);
  assert.equal(ask('What if my income is $4,000 instead?').projection.testPayDate,'2027-01-12');
  assert.equal(ask('The aquarium costs $700').projection.amount,70000);
  for(const bad of ['I expect $4000 and $2000 in deposits by January 15','I should have 6500 income by February 31', 'I expect 6500 in deposits by April 1']){
    const answer=ask(bad);
    assert.equal(answer.context.amount,70000);
    assert.equal(answer.projection,undefined);
  }
  assert.deepEqual(c.plan,before);
});

function household() {
  const c=winter();
  Object.assign(c.plan,{savingsCents:0,shortfallCents:45000,availableCents:70000});
  return c;
}

test('next month is a household comparison even when the user is worried about gas',()=>{
  const c=household(), copy=structuredClone(c);
  const question='This time next month, will i be better off financially? Im tired of feeling too broke to get gas';
  for(const result of [answerPenney(question,c,{},'essentials'),askPenney(question,c)]) {
    assert.equal(result.view,'outlook');
    assert.match(result.text,/Kai.*gas.*Jan 13.*income estimate.*take-home/);
    assert.equal(result.context.outlook.through,'2027-01-13');
  }
  const answer=askPenney('I expect $6,500 by the 13th',c);
  assert.deepEqual(answer.projection,{amount:0,date:'2027-01-13',scenario:'expected',testPay:650000,testPayDate:'2027-01-13'});
  assert.match(answer.text,/\$4,180.00 higher.*\$2,120.00 below.*before that day’s deposit/);
  assert.deepEqual(askPenney('Show the math',c).parts.map(p=>p[1]),[70000,650000,-200000,-32000,488000]);
  assert.match(askPenney('What if pay is late?',c).text,/No pay lands by Jan 13/);
  assert.match(askPenney('What if there are no deposits?',c).text,/left out every future deposit/);
  assert.match(askPenney('I expect $5400 on December 15',c).text,/\$5,400.00 once on Dec 15/);
  assert.deepEqual(c,copy);
});

test('weekend uses only funded extras, keeps waiting through payday, and gives way to savings',()=>{
  const c=household();
  assert.match(askPenney('How much can I afford to spend this weekend?',c).text,/skip extras/);
  c.plan.safeToSpendCents=5200;
  assert.match(askPenney('What can I spend this weekend?',c).text,/\$52.00 or less/);
  assert.match(askPenney('How about $60?',c).text,/trim that by \$8.00/);
  assert.match(askPenney('Next weekend?',c).text,/recheck after payday/);
  askPenney('Can I spend $5?',c);
  assert.match(askPenney('How much do I save?',c).text,/no surplus/);
  assert.equal(askPenney('I want to start saving',c).view,'roadmap');
  c.plan.shortfallCents=0;c.plan.savingsCents=29000;
  assert.match(askPenney('How much should I put away?',c).text,/\$290.00/);
  assert.match(askPenney('How much do I save and what can I spend this weekend?',c).text,/\$52.00.*\$290.00/);
  const power=askPenney('How much can I spend this weekend and still cover electricity?',c);
  assert.match(power.text,/couldn’t identify.*electricity/);
  assert.doesNotMatch(power.text,/\$52.00/);
  c.waiting=true;
  assert.equal(askPenney('How much should I save?',c).view,'accounts');
  assert.equal(askPenney('What can I spend this weekend?',c).view,'accounts');
});

test('a goal after a forecast opens a reviewable draft, then Penney can check household obligations together',()=>{
  const c=household(), copy=structuredClone(c);
  askPenney('When can I stop living paycheck to paycheck?',c);
  const goal=askPenney('I want to take a $4000 vacation in 6 months.. make sure I have enough in savings to cover that',c);
  assert.equal(goal.goalDraft.targetCents,400000);
  assert.match(goal.text,/\$666.67 a month.*hold off/);
  assert.match(askPenney('What about $500 a month?',c).text,/\$166.67.*short/);
  assert.equal(askPenney('I have $500 saved',c).goalDraft.savedCents,50000);
  const urgent=askPenney('Keep my electricity on, make sure my cell phone doesn’t get cut off, keep the rent paid.',c);
  assert.equal(urgent.view,'bills');
  assert.match(urgent.text,/provider.*electricity and phone.*Apartment rent/i);
  assert.equal(urgent.items[0].id,'r1');
  assert.deepEqual(c,copy);
});

test('pay report checks payroll separately from a rent check and honors the latest feed',()=>{
  const c=household();
  c.bank.payday.through='2026-12-13';
  c.bank.payday.newIds=['one','two'];
  c.state.paydayReport={accountId:'checking',asOf:c.bank.asOf,through:c.bank.payday.through,
    status:'review',deposits:[{date:'2026-12-13'},{date:'2026-12-13'}],postedCents:320000,deltaCents:-10000};
  assert.match(askPenney('Did my paycheck hit?',c).text,/2 posted payroll deposits.*\$3,200.00.*\$100.00 below.*Confirm/);
  assert.equal(askPenney('Did my rent check post?',c).view,'bills');
  assert.equal(askPenney('Can I spend this weekend?',c).view,'payday');
  c.state.paydayReport.accountId='different';
  assert.doesNotMatch(askPenney('Did my paycheck hit?',c).text,/\$3,200/);
});
