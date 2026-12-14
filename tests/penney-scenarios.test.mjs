import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {spendSummary} from '../src/matches.mjs';
import {answerPenney,askPenney,clearPenney,submitQuestion} from '../public/penney.mjs';

// Fixed dates spanning year-end. Use the real planning path so chat must
// agree with the funded limits even when the allocation policy changes.
async function household(checking=210000,withPay=true) {
  const now='2026-12-14T12:00:00Z', source='sample', nextPayday='2026-12-22';
  const accounts=[{id:'cash',kind:'checking',availableCents:checking,observedAt:now},
    {id:'save',kind:'savings',availableCents:65000,observedAt:now}];
  const bill=(id,label,dueDate,amountCents,paid=false)=>({id,label,dueDate,amountCents,verified:true,
    priority:'essential',status:paid?'paid':'open',reflected:paid,bankAccountId:'cash',bankSource:source});
  const bills=[bill('rent','Apartment rent','2026-12-01',130000,true),
    bill('phone','Mobile phone','2026-12-16',6500),bill('power','Electricity','2026-12-20',8500),
    bill('ins','Car insurance','2026-12-27',11000),bill('rent2','Apartment rent','2027-01-01',130000)];
  const income={date:nextPayday,followingDate:'2027-01-05',baseCents:180000,commissionCents:0,otherCents:0};
  const state={accounts,bills,planning:{source,primaryAccountId:'cash',savingsAccountIds:['save'],confirmed:true},
    profile:{timeZone:'UTC',horizonDays:14,nextPayday,cushionCents:50000,essentialsCents:28000,goal:'balanced'},
    coach:{income:withPay?income:undefined,essentials:{groceriesCents:16800,gasCents:7000,otherCents:4200}},
    goals:{items:[]}};
  const tx=(id,category,merchant,date,amountCents,pending=false)=>({id,accountId:'cash',category,merchant,date,amountCents,pending});
  const transactions=[
    tx('oct','Groceries','Local Market','2026-10-13',4000),tx('nov','Groceries','Local Market','2026-11-13',9700),
    tx('nov2','Dining','Cafe','2026-11-26',5200),tx('r','Rent','Apartment rent','2026-12-01',130000),
    tx('g','Groceries','Local Market','2026-12-08',7100),tx('d','Dining','Cafe','2026-12-10',2500),
    tx('f','Fuel','Fuel station','2026-12-11',3500),tx('m','Medical','Walk-in clinic','2026-12-12',6000),
    tx('p','Groceries','Local Market','2026-12-13',2000,true),tx('sal','Payroll','Office','2026-12-08',-175000)];
  const bank={connected:true,asOf:now,source,payday:{accountId:'cash',through:'2026-12-14',newIds:[],
    sources:[{deposits:[{date:'2026-12-08',amountCents:175000}]}]},
    matches:[{billId:'rent',status:'matched',postedCents:130000,remainingCents:0,matches:[transactions[3]]}],
    transactions,spending:spendSummary(transactions,now)};
  const plan=await buildAdvice({state,accounts,feed:bank,credit:null,now});
  return {state,plan,bank,bills,source,ready:true,key:'test'};
}

const c=await household();
const lowFunds=await household(83000), noPay=await household(210000,false);
const usd=n=>'$'+(n/100).toFixed(2);
const limit=c.plan.safeToSpendCents;
const has=n=>a=>a.parts?.some(([,v])=>v===n);
const bills=ids=>a=>a.items?.map(i=>i.id).join(',')===ids;
function check(prompt,verify,ctx=c) {
  test(prompt,async()=>{
    clearPenney();
    const before=structuredClone(ctx);
    const questions=prompt.split('|');
    const local=questions.map(q=>askPenney(q,ctx));
    const answer=local.at(-1);
    if(typeof verify==='function')assert.ok(verify(answer),JSON.stringify(answer));
    else for(const value of verify)assert.ok(answer.text.includes(value),answer.text+' expected '+value);
    assert.deepEqual(structuredClone(ctx),before);

    // Exercise the typed path too. A provider outage or a plausible but
    // incorrect classification must not change any calculation or handoff.
    for(const mode of ['unavailable','misclassified']){
      clearPenney();
      const shared=structuredClone(ctx);
      shared.state.analyst={snapshot:'scenario'};
      let calls=0;
      shared.askAI=async()=>{
        calls++;
        if(mode==='unavailable')throw Object.assign(Error('offline'),{status:503});
        return {snapshot:'scenario',intent:'payday',message:'',
          analysis:{scenario:'expected',related:'none',horizon:'payday',concern:'none',mood:'neutral'}};
      };
      for(const [i,q] of questions.entries()){
        const actual=await submitQuestion(q,()=>shared);
        assert.deepEqual(actual,local[i],mode+' · '+q);
      }
      assert.equal(calls,questions.length);
      assert.deepEqual(shared.plan,before.plan);
    }
  });
}

// Everyday spending
check('How much can I spend today?',[usd(limit),'Dec 22']);
check('Can I afford a $40 dinner tonight?',[usd(limit-4000)]);
check('Can I spend $150?',[usd(15000-limit)+' over']);
check('How much can I spend this week?',[usd(limit)]);
check('What can I spend this weekend?',[usd(limit)]);
check('What do I have left for extras this month?',[usd(c.plan.monthlyFunRemainingCents),usd(limit)]);
check('Can I spend $40 or $80?',['one purchase amount']);
check('Can I spend $40?',['no room'],lowFunds);

// Dated purchases
check('Can I buy a $900 laptop January 2?',['$960.00','Jan 5']);
check('Can I afford a $900 phone on Jan 2?',['$960.00','Jan 5']);
check('Can I buy a $900 phone on Jan 2?',['$960.00','Jan 5']);
check('Can I spend $900 on a laptop in January?|The second',['Jan 2','$900.00']);
check('Could I buy a $900 laptop in two weeks?',['Dec 28','$900.00']);
check('Can I spend $80 on Friday?',['Dec 18']);
check('Can I buy a $90 table on February 31?',['month and day']);
check('Can I buy a $900 laptop on Jan 2?|About $1,800',['$1,800.00','Jan 2','$900.00'],noPay);

// Corrections
check('Can I spend $80?|What about $120 instead?',[usd(12000-limit)+' over']);
check('Can I spend $80?|Actually $120',[usd(12000-limit)+' over']);
check('Can I spend $80?|And another $20?',[usd(limit-10000)]);
check('Can I spend $80?|What if I add a $10 tip?',[usd(limit-9000)]);
check('Can I buy a $900 laptop on Jan 2?|Sorry I meant Jan 7',['Jan 7','$900.00']);
check('Can I buy a $900 laptop on Jan 2?|Actually $1,200',['Jan 2','$1,200.00']);
check('Can I spend $80?|Show the math|What if pay is late?',['$80.00','$1,330.00']);
check('Can I buy a $900 laptop on Jan 2?|Show the math',has(102000));

// Pay and stress
check('When will I get paid?',['$1,800.00','Dec 22']);
check('When was my last paycheck?',['$1,750.00','Dec 8']);
check('Did my paycheck post?',['$1,750.00','Dec 8']);
check('Can I spend $80?|What if pay is late?',['$1,350.00','$1,330.00']);
check('Can I spend $80?|What if I miss my paycheck?',['-$20.00','$520.00 below']);
check('Can I spend $80?|What if there are no deposits?',['-$20.00','$520.00 below']);
check('My next paycheck is $900|What if pay is late?',['$675.00','$735.00']);
check('What if my paycheck is $500 less?',['$1,300.00']);

// Bills
check('What should I protect first?',['Mobile phone','Dec 16','$65.00']);
check('Is my electricity bill covered?',['Electricity','$85.00']);
check('What bills are due before payday?',bills('phone,power'));
check('Did my December rent clear?',bills('rent'));
check('When is my phone bill due?',bills('phone'));
check('Can I afford to pay my rent?',a=>a.items?.some(i=>i.id==='rent2'));
check('Can you pay my rent?',['can’t send']);
check('Is there anything pending?',a=>a.view==='activity' && a.text.includes('$20.00'));

// Posted expenses
check('How much did I spend on groceries this month?',['December','$71.00']);
check('How much did I spend on groceries this month?|What about last month?',['November','$97.00']);
check('How much did I spend on groceries in November?',['November','$97.00']);
check('How much did I spend on gas and groceries?',['$106.00','$71.00','$35.00']);
check('How much did I spend on health this month?',['$60.00']);
check('How much did I spend this month?',['December','$1,491.00']);
check('How much did I spend at Local Market this month?',a=>a.view==='activity');
check('Did I spend more on groceries than last month?',['$26.00 less','$71.00','$97.00']);

// Planning and goals
check('Will I be better off next month?',['Jan 14','$400.00 lower']);
check('What will my checking balance be at the end of this month?',has(326000));
check('Am I going to overdraft?',['overdraft','$1,750.00']);
check('How much should I save?',[usd(c.plan.savingsCents)]);
check('I am worried about buying groceries before payday',['$108.00','Dec 22']);
check('Will I have enough for gas and groceries until payday?',['$108.00','$45.00','Dec 22']);
check('Save $2,400 for a vacation in six months|I have $300 saved|What if I save $200 a month?',['$150.00 a month short']);
check('I want to save $2,400 for a vacation in six months|Actually make that $3,000',['Jun 14','$500.00 a month']);

test('no-pay language cannot accidentally count the saved check, even with a conflicting classification',async()=>{
  for(const text of ['there are no deposits','I get no income','I don’t get paid','my paycheck doesn’t come',
      'my paycheck never arrives','my paycheck doesn’t arrive','my paycheck never hits','payday doesn’t happen',
      'I miss my paycheck','I skip a paycheck','my paycheck is zero','my direct deposit doesn’t come through',
      'my paycheck falls through','I get paid $0','there is no pay','there is no paycheck']){
    const q='What if '+text+'?';
    const prior=answerPenney('Can I spend $80?',c).context;
    for(const intent of ['','payday','purchase','late','income_estimate']){
      const a=answerPenney(q,c,prior,intent,{scenario:'expected'});
      assert.match(a.text,/no deposits.*-\$20.00.*\$520.00 below/,q+' '+intent);
    }
    const start=answerPenney('Can I buy a $900 laptop on Jan 2?',c);
    const dated=answerPenney(q,c,start.context,'payday');
    assert.equal(dated.projection.amount,90000,q);
    assert.equal(dated.projection.date,'2027-01-02',q);
    assert.match(dated.text,/no deposits/,q);
  }
});

test('the same trial check and date cannot yield opposite overdraft answers through different routes',async()=>{
  const trial=await household(120000);
  const prior=answerPenney('My next paycheck is $900',trial).context;
  const directly=answerPenney('What if pay is late?',trial,prior);
  const viaOutlook=answerPenney('Where will I be on Jan 5?',trial,prior);
  const late=answerPenney('What if pay is late?',trial,viaOutlook.context);
  assert.match(directly.text,/\$675.00.*-\$165.00 .*Jan 5/);
  assert.equal(late.parts.at(-1)[1],-16500);
});

test('recorded pay is identified on a hold without using it, sharing it or exposing another account',async()=>{
  for(const change of [x=>x.waiting=true,x=>x.plan.paycheckHold='Check for a deposit first.',
      x=>x.bank.payday.newIds=['new'],x=>x.plan.previewOnly=true]){
    const ctx=structuredClone(c);
    change(ctx);
    ctx.askAI=async()=>assert.fail('Sharing on hold');
    const get=()=>ctx;
    const record=await submitQuestion('How much is my next paycheck?',get);
    assert.match(record.text,/saved.*\$1,800.00.*Dec 22.*doesn’t confirm/);
    assert.ok(!record.parts && !record.projection && !record.editPay);
    assert.doesNotMatch((await submitQuestion('Can I spend $10?',get)).text,/\$/);
    ctx.state.planning.primaryAccountId='another';
    assert.doesNotMatch((await submitQuestion('How much is my next paycheck?',get)).text,/\$/);
  }
});

test('a goal asks for actual pay frequency and counts paydays before the deadline',()=>{
  const q='How much can I put aside each payday for a $4000 vacation in 6 months?';
  const start=answerPenney(q,c);
  assert.equal(start.goalDraft.targetCents,400000);
  assert.match(start.text,/How often are you paid/);
  const rate=answerPenney('I get paid every other week',c,start.context);
  assert.match(rate.text,/\$307.70 per paycheck.*13 expected/);
  assert.match(answerPenney('I have $500 saved',c,rate.context).text,/\$269.24 per paycheck/);
  assert.match(answerPenney('12 paychecks',c,start.context).text,/\$333.34 per paycheck/);
  assert.match(answerPenney('twice a month',c,start.context).text,/How many paychecks/);
});

test('protected goal cash is excluded once in discretionary tests only',()=>{
  const ctx=structuredClone(c);
  ctx.plan.goalFunding={protectedCents:20000,rows:[]};
  const before=structuredClone(ctx);
  const direct=answerPenney('Can I spend $80?',ctx);
  const none=answerPenney('What if there are no deposits?',ctx,direct.context);
  assert.match(none.text,/-\$220.00/);
  assert.match(answerPenney('Will I overdraft?',ctx,none.context).text,/-\$220.00/);
  assert.match(answerPenney('What if pay is late?',ctx,direct.context).text,/\$1,130.00/);
  const dated=answerPenney('Can I buy a $900 phone on Jan 2?',ctx);
  assert.match(dated.text,/\$760.00/);
  for(const [a,close] of [[none,-22000],[dated,82000]]){
    const math=answerPenney('Show the math',ctx,a.context);
    assert.equal(math.parts.at(-1)[1],close);
    assert.equal(math.parts.slice(0,-1).reduce((total,[,n])=>total+n,0),close);
    assert.match(math.note,/\$200.00 protected/);
  }
  assert.match(answerPenney('Will I overdraft?',ctx).text,/\$1,750.00/);
  assert.deepEqual(ctx,before);
});

test('named expense months stay separate from the forward purchase calendar',()=>{
  const november=answerPenney('How much did I spend on groceries in November?',c,{},'purchase');
  assert.match(november.text,/November.*\n\$97.00/);
  assert.match(answerPenney('How about October?',c,november.context).text,/October.*\n\$40.00/);
  assert.equal(answerPenney('How much did I spend in October 2025?',c).view,'activity');
  assert.match(answerPenney('How much can I spend on groceries this month?',c).text,/budget/);
  assert.equal(answerPenney('What are my upcoming expenses?',c).view,'bills');
  assert.ok(bills('rent2')(answerPenney('What bills are due next month?',c)));
});

test('a conflicting provider suggestion cannot replace a deterministic price, scenario or bill window',async()=>{
  const ctx=structuredClone(c);
  ctx.state.analyst={snapshot:'sample'};
  ctx.askAI=async()=>({snapshot:'sample',intent:'priorities',analysis:{concern:'phone'}});
  const ask=q=>submitQuestion(q,()=>ctx);
  assert.equal((await ask('Can I afford a $900 phone on Jan 2?')).projection.amount,90000);
  assert.equal((await ask('Actually $800')).projection.amount,80000);
  assert.equal((await ask('What if no income?')).projection.scenario,'none');
  assert.ok(bills('phone,power')(await ask('What bills are due before payday?')));
  clearPenney();
});

test('corrections retain trials and shortfalls without changing the saved estimate',()=>{
  const prior=answerPenney('My next paycheck is $900',c).context;
  const revised=answerPenney('Actually $700',c,prior);
  assert.equal(revised.context.testPay,70000);
  assert.match(answerPenney('What if pay is late?',c,revised.context).text,/\$525.00/);
  const purchase=answerPenney('Can I buy a $900 laptop on Jan 2?',c);
  const adjustment=answerPenney('What if I get paid $300 less?',c,purchase.context);
  assert.equal(adjustment.projection.testPay,150000);
  assert.equal(adjustment.projection.amount,90000);
  assert.equal(c.plan.paycheck.incomeCents,180000);
  assert.equal(answerPenney('What if my paycheck is $500 less?',noPay).context?.testPay,undefined);
});
