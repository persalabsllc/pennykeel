import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {holdForUpdate} from '../public/bank-refresh.mjs';
import {answerPenney,askPenney,clearPenney,penneyPage,submitQuestion} from '../public/penney.mjs';

const question='How many months will it take until i can have $10,000 saved?';
const rate='What if I save $500 a month?';

async function household(){
  const now='2026-12-14T01:00:00Z',source='sample';
  const accounts=[
    {id:'checking',kind:'checking',availableCents:612345,observedAt:now},
    {id:'reserve',kind:'savings',availableCents:227500,observedAt:now},
    {id:'unselected',kind:'savings',availableCents:1167800,observedAt:now}
  ];
  const state={accounts,bills:[],
    planning:{source,primaryAccountId:'checking',savingsAccountIds:['reserve'],confirmed:true},
    profile:{timeZone:'America/New_York',nextPayday:'2026-12-15',horizonDays:30,
      goal:'stability',cushionCents:50000,essentialsCents:40000},
    goals:{items:[{id:'trip',label:'Vacation',targetCents:400000,savedCents:77500,dueDate:'2027-06-13'}]}};
  const bank={source,connected:true,asOf:now,matches:[],transactions:[],
    payday:{accountId:'checking',through:'2026-12-13',newIds:[],sources:[]}};
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  assert.equal(plan.status,'ready');
  return {key:'savings-time-test',source,state,plan,bank,bills:state.bills,ready:true};
}

// Inspect what is rendered, including scenario rows which may be outside the
// reply paragraph. Ignore currency grouping, trailing zeroes and markup.
const rendered=c=>penneyPage(c).replace(/<[^>]*>/g,' ').replaceAll(',','')
  .replace(/\.00\b/g,'').replace(/\s+/g,' ');
// Check the latest reply separately. A prior scenario can contain the same
// month count even if the follow-up was routed to the wrong question.
const response=a=>[a.text,a.note,...(a.parts??[]).flat()].join(' ');
const months=n=>new RegExp('\\b'+n+'\\s+months?\\b','i');

test('a bank refresh still allows a hypothetical savings timeline without sharing or using old balances',async()=>{
  for(const preview of [false,true]){
    const c=await household();
    if(preview)c.plan=holdForUpdate(c.plan,true);
    else c.waiting=true;
    const before=structuredClone(c);
    let calls=0;
    const typed={...c,askAI:async()=>{calls++;}};
    const answer=await submitQuestion(question,()=>typed);
    const page=rendered(typed);
    for(const [dollars,count] of [[250,40],[500,20],[1000,10]]){
      assert.match(page,new RegExp('\\$'+dollars+'\\b'));
      assert.match(page,months(count));
    }
    assert.match(page,/\$0\b|from zero/i);
    assert.doesNotMatch(page,/\$(?:6123|2275|775|1500|11678)\b/);
    assert.equal(answer.goalDraft,undefined);
    assert.equal(calls,0);
    assert.deepEqual(c,before);
  }
});

test('held follow-ups distinguish the target, the amount already saved and the monthly rate',async()=>{
  const c=await household();
  c.plan=holdForUpdate(c.plan,true);
  const before=structuredClone(c);
  askPenney(question,c);
  askPenney('I already have $1,000 saved',c);
  const result=askPenney(rate,c);
  assert.match(response(result),months(18));
  assert.equal(result.goalDraft,undefined);
  assert.deepEqual(c,before);
});

test('current progress counts only selected savings net of amounts earmarked for other goals',async()=>{
  const c=await household(),before=structuredClone(c);
  const start=askPenney(question,c);
  assert.equal(start.goalDraft,undefined);
  // $2,275 selected less $775 earmarked leaves $1,500 toward the target.
  assert.match(rendered(c),/\$(?:1500|8500)\b/);
  assert.match(response(askPenney(rate,c)),months(17));
  // Round up the final partial month.
  assert.match(response(askPenney('What if I save $700 a month?',c)),months(13));
  assert.deepEqual(c,before);
});

test('a savings discussion cannot authorize transfers or override spending checks',async()=>{
  for(const held of [false,true]){
    const c=await household();
    if(held)c.waiting=true;
    const before=structuredClone(c);
    const prior=askPenney(question,c).context;
    const transfer=answerPenney('Transfer $500 a month to savings',c,prior);
    assert.match(transfer.text,/can’t|cannot|can\x27t|unable/i);
    assert.equal(transfer.goalDraft,undefined);
    const purchase='Can I spend $40 today?';
    const result=askPenney(purchase,c);
    assert.deepEqual(result,answerPenney(purchase,c));
    if(held)assert.doesNotMatch(result.text,/\$/);
    assert.deepEqual(c,before);
  }
});

test('amounts have distinct roles, round up to a whole contribution and never count a partial month early',async()=>{
  const c=await household();
  c.waiting=true;
  for(const q of ['How long to save $10k, if I have $1,000 already saved and can save $700/month?',
    'How long to save $10,000 if I already have $1000 saved and I save $700 a month?']){
    const answer=answerPenney(q,c);
    assert.match(answer.text,months(13));
    assert.deepEqual(answer.parts.at(-1),['Final deposit',60000]);
  }
  const t=answerPenney('How long until I have $10k saved?',c);
  assert.equal(t.context.timeline.target,1000000);
  for(const q of ['1000','$1,000','I have $1,000','I already have $1,000 saved']){
    const update=answerPenney(q,c,t.context);
    assert.equal(update.context.timeline.start,100000,q);
    assert.match(answerPenney('What about 12 months?',c,update.context).text,/\$750\b/);
    assert.match(answerPenney('$500 a month',c,update.context).text,months(18));
  }
  assert.match(answerPenney('I have nothing saved',c,t.context).text,/Starting with \$0/);
  assert.match(answerPenney('I have $10,000',c,t.context).text,/already reached/);
  assert.match(answerPenney('What about 12 months?',c,t.context).text,/\$833\.34\b/);
  assert.match(answerPenney('What if I save $0 per month?',c,t.context).text,/no finish date/);
  for(const q of ['I get paid $700 monthly','I save $100 weekly','What if I save $50 or $100 a month?',
    'My mortgage is $1,500 per month','I can save -$300 per month','I save 15% each month','What if I save $1,20 per month?']){
    const result=answerPenney(q,c,t.context);
    assert.ok(!result.context?.timeline,q);
    assert.doesNotMatch(result.text,/\$/);
  }
});

test('a refresh recomputes a local timeline, discards stale numbers and respects account scope and clear',async()=>{
  const fresh=await household();
  const old={...fresh,waiting:true,plan:holdForUpdate(fresh.plan,true)};
  fresh.askAI=async()=>assert.fail('Savings math must stay local');
  askPenney(question,old);
  assert.match(rendered(old),months(20));
  assert.doesNotMatch(rendered(old),/Guidance paused|refresh checking first/i);
  assert.match(rendered(fresh),/\$1500\b/);
  assert.match(rendered(fresh),months(17));
  assert.match((await submitQuestion(rate,()=>fresh)).text,months(17));
  assert.doesNotMatch(rendered(old),/\$1500|\$8500/);
  assert.match(rendered(old),months(20));
  assert.doesNotMatch(rendered({...old,key:'different'}),/20 months|\$500\b/);
  askPenney(question,old);
  const other={...fresh,state:{...fresh.state,planning:{...fresh.state.planning,primaryAccountId:'different'}}};
  assert.doesNotMatch(rendered(other),months(20));
  askPenney(question,old);
  clearPenney();
  assert.doesNotMatch(rendered(fresh),months(17));
});

test('a waiting spending question gets an updated local answer only on a fresh matching snapshot',async()=>{
  clearPenney();
  const c=await household();
  const held={...c,waiting:true,plan:holdForUpdate(c.plan,true)};
  const q='What can I spend?';
  const answer=await submitQuestion(q,()=>held);
  assert.doesNotMatch(answer.text,/\$/);
  assert.match(rendered(held),/refresh/);
  c.askAI=async()=>assert.fail('Do not resend delayed questions');
  assert.match(rendered(c),/What can I spend\?/);
  assert.doesNotMatch(rendered(c),/refresh finishes/);
  assert.match(rendered(c),/\$6123\.45/);
  assert.doesNotMatch(rendered(held),/\$6123\.45/);
  askPenney(q,held);
  clearPenney();
  assert.doesNotMatch(rendered(c),/refresh finishes|\$6123\.45/);
});
