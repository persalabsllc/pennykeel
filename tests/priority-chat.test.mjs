import test from 'node:test';
import assert from 'node:assert/strict';
import {priorityAnswer} from '../public/priority-chat.mjs';

function setup(){
  const source='live',asOf='2027-01-03T14:00:00Z';
  const bills=['Gym membership','Apartment rent','Eastside Power','Cellular plan'].map((label,i)=>({
    id:String(i),label,dueDate:'2027-01-0'+(3+i),amountCents:10000+i,status:'open',
    bankSource:source,bankAccountId:'a',verified:true,priority:i===1?'essential':'normal'
  }));
  const planning={source,primaryAccountId:'a',confirmed:true};
  const bank={source,connected:true,asOf,providerUpdatedAt:asOf,historyStatus:'HISTORICAL_UPDATE_COMPLETE',
    payday:{accountId:'a',newIds:[]},matches:[]};
  const plan={asOf,source,status:'ready',transactionsSyncedAt:asOf,observedAt:asOf,providerUpdatedAt:asOf,
    availableCents:150000,shortfallCents:0,protectThrough:'2027-01-31',forecast:{days:[{date:'2027-01-03'}]},
    actions:bills.map(b=>({billId:b.id,decision:'wait',reservedCents:b.amountCents}))};
  return {state:{planning},bills,bank,source,plan};
}

test('prioritize rent, electric and cell before extras without changing bills',()=>{
  const c=setup(), copy=structuredClone(c);
  const result=priorityAnswer('Make sure my rent, electric and cell phone are covered.',c);
  assert.deepEqual(result.items.map(i=>i.id),['1','2','3']);
  assert.match(result.text,/Apartment rent.*Jan 4.*\$100\.01.*haven’t sent/);
  assert.equal(priorityAnswer('What should I protect first?',c).items[0].id,'1');
  assert.equal(priorityAnswer('Can I keep it on?',c,{concern:'phone'}).items[0].id,'3');
  assert.deepEqual(c,copy);
});
test('a cutoff concern explains the limits of bank observations and identifies missing bills',()=>{
  const c=setup();
  c.bills.push({...c.bills[0],id:'5',label:'Water bill',bankAccountId:'b'});
  c.bills.push({...c.bills[0],id:'6',label:'Water bill',bankSource:'sample'});
  const result=priorityAnswer('Will my electricity or water get shut off?',c);
  assert.deepEqual(result.items.map(i=>i.id),['2']);
  assert.match(result.text,/deadline.*couldn’t identify a current bill for water/);
  c.bills[2].dueDate='2026-12-29';
  c.bank.matches=[{billId:'2',status:'matched',postedCents:10002}];
  assert.equal(priorityAnswer('Keep my electricity on',c).items.length,0);
});
test('returns, partial matches and unverified bills stay visible even with a positive balance',()=>{
  const c=setup();
  for(const status of ['returned','reversed','pending','partial','review','matched']) {
    c.bank.matches=[{billId:'3',status}];
    const r=priorityAnswer('Is the phone bill covered?',c);
    assert.equal(r.items[0].status.key,status);
    assert.doesNotMatch(r.text,/allows for|fully paid/);
    if(status==='matched')assert.match(r.text,/Only the biller/);
  }
  c.bank.matches=[];
  c.bills[3].verified=false;
  c.plan.shortfallCents=25000;
  assert.match(priorityAnswer('Is my phone bill covered?',c).text,/Verify.*\$250\.00 short.*cushion/);
});
test('an account change, stale bank data or payday hold prevents bill advice',()=>{
  for(const change of [c=>c.state.planning.primaryAccountId='b',c=>c.bank.connected=false,c=>c.waiting=true,
    c=>c.plan.observedAt='2027-01-03T13:00:00Z',c=>c.bank.payday.newIds=['pending'],c=>c.plan.status='hold']){
    const c=setup(); change(c);
    const r=priorityAnswer('Protect my rent',c);
    assert.deepEqual(r.items,[]);
    assert.doesNotMatch(r.text,/Apartment|\$/);
  }
});
