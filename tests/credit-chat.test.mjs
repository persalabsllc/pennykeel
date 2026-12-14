import assert from 'node:assert/strict';
import test from 'node:test';
import {answerPenney,askPenney,clearPenney,penneyPage,submitQuestion} from '../public/penney.mjs';

const priority='Which collection should I pay off first?';
function household(source='live'){
  const now=new Date().toISOString(),today=now.slice(0,10);
  const plan={source,status:'ready',asOf:now,observedAt:now,transactionsSyncedAt:now,providerUpdatedAt:now,
    availableCents:120000,safeToSpendCents:1200,periodEnd:today,forecast:{days:[{date:today}]}};
  const bank={source,asOf:now,providerUpdatedAt:now,connected:true,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'checking',through:today,newIds:[]},transactions:[]};
  const score={date:today,bureau:'equifax',model:'fico9',value:652};
  const collection={id:'elm',date:today,verifiedAt:now,label:'Elm Recovery',kind:'third',reported:'yes',status:'verified',
    written:true,balanceCents:20000,originalCents:20000,payoffCents:15000};
  const state={planning:{source,confirmed:true,primaryAccountId:'checking'},profile:{timeZone:'UTC'},
    ledger:{version:1,scores:[score,{...score,bureau:'experian',value:500},{...score,date:'2023-02-01',value:645}],
      cards:[{label:'Blue card',balanceCents:2000,limitCents:10000},{label:'Red card',balanceCents:8000,limitCents:30000}],
      monthlyCents:10000,collections:[
        {...collection,id:'tiny',label:'Lake Collections',originalCents:9000,balanceCents:9000,payoffCents:4000},
        {...collection,id:'pine',label:'Pine Agency',status:'disputed',payoffCents:500},collection]}};
  return {key:'member',ready:true,source,plan,state,bank,bills:[]};
}

test('Penney explains saved scores and combined utilization without pricing a score as a purchase',()=>{
  const c=household(),before=structuredClone(c);
  const score=answerPenney('Can I improve my credit score to 700?',c,{amount:5000},'purchase');
  assert.equal(score.view,'credit');
  assert.match(score.text,/652.*FICO 9.*Equifax.*up 7 points/);
  assert.match(score.note,/can’t predict/);
  assert.ok(!score.projection && !score.parts);
  const cards=answerPenney('What is my credit utilization?',c);
  assert.match(cards.text,/25%.*\$100\.00.*\$400\.00/);
  assert.deepEqual(c,before);
  c.state.ledger.cards=[];
  c.state.ledger.scores=[];
  assert.match(answerPenney('What’s my score?',c).text,/Add a dated score/);
  assert.match(answerPenney('What is my card utilization?',c).text,/Add a card/);
  assert.match(answerPenney('How can I improve my credit?',household('sample')).text,/Practice only/);
});

test('Penney uses the same verification, model and duplicate-payment checks as Collections',()=>{
  const c=household();
  const first=answerPenney(priority,c);
  assert.equal(first.view,'collections');
  assert.match(first.text,/Elm Recovery.*\$150\.00.*FICO 9.*\$100\.00.*month 2/);
  assert.match(first.note,/reserves no cash/);
  const tight={...c.plan,monthlyFunRemainingCents:2000,savingsCents:4000,investingCents:0};
  assert.match(answerPenney(priority,{...c,plan:tight}).text,/\$90\.00 above what today’s plan can spare/);
  assert.match(answerPenney('Why Elm Recovery?',c).text,/Elm Recovery.*FICO 9/);
  assert.match(answerPenney('What about Lake Collections?',c).text,/Lake Collections ranks #2.*under \$100/);
  assert.match(answerPenney('How long?',c,first.context).text,/ranked payoffs total \$190\.00.*2 months/);
  assert.match(answerPenney('Should I pay the Pine Agency collection first?',c).text,/outside the payoff order.*dispute/);
  c.bank.transactions=[{merchant:'Elm Recovery',accountId:'checking',date:c.bank.payday.through,amountCents:15000}];
  assert.match(answerPenney(priority,c).text,/Lake Collections/);
  c.bills=[{label:'Lake Collections'}];
  assert.match(answerPenney(priority,c).text,/No collection is ready/);
  c.bills=[];c.bank.transactions=[];
  for(const hold of [{waiting:true},{plan:{...c.plan,shortfallCents:50}},{plan:{...c.plan,goalFunding:{gapCents:1}}},{ready:false},{bank:{...c.bank,payday:{accountId:'other'}}}]){
    const message=answerPenney(priority,{...c,...hold});
    assert.doesNotMatch(message.text,/Elm|Lake|\$/);
  }
});

test('credit questions, nicknames and follow-ups stay out of optional AI and its history',async()=>{
  clearPenney();
  const c=household(),shared=[];
  c.state.analyst={snapshot:'snapshot',chatEnabled:true};
  c.askAI=async(question,history)=>{
    shared.push([question,history]);
    return {snapshot:'snapshot',intent:'budget'};
  };
  const ask=q=>submitQuestion(q,()=>c);
  await ask('Can I spend $10?');
  await ask('What about Elm Recovery?');
  await ask('How is my credit score?');
  await ask('What about 700?');
  await ask(priority);
  await ask('Why?');
  assert.match(penneyPage(c),/Elm Recovery.*ranks first/);
  c.state.ledger.version++;
  assert.doesNotMatch(penneyPage(c),/Elm Recovery|652/);
  await ask('Did my Blue card bill clear?');
  await ask('What can I spend?');
  assert.deepEqual(shared,[['Can I spend $10?',[]],['What can I spend?',[]]]);
});

test('bill and payment questions keep their protections when credit terms appear',()=>{
  clearPenney();
  const c=household();
  c.bills=[{id:'card',label:'Credit card',dueDate:c.bank.payday.through,amountCents:1200,
    bankAccountId:'checking',bankSource:'live',status:'open'}];
  askPenney(priority,c);
  assert.equal(askPenney('When is my credit card bill due?',c).items[0].id,'card');
  assert.match(askPenney('Send a payment to Elm Recovery collections',c).text,/can’t send/);
});
