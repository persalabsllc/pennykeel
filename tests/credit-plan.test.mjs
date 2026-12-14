import test from 'node:test';
import assert from 'node:assert/strict';
import {creditDay,creditSummary,billKey,payoffRoom,cardTargets} from '../public/credit-plan.mjs';
import {targetResult} from '../public/credit-view.mjs';

const now=Date.parse('2026-12-14T01:00:00Z');
const date='2026-12-13';
const score={value:682,model:'fico9',bureau:'equifax',date};
const claim=(id,patch={})=>({id,label:id+' Agency',bureau:'equifax',reported:'yes',kind:'third',
  status:'verified',written:true,date,verifiedAt:new Date(now).toISOString(),
  balanceCents:24500,originalCents:24500,payoffCents:15000,...patch});
const plan=(collections,model='fico9',context={},monthlyCents=5000)=>creditSummary({
  collections,scores:[{...score,model}],monthlyCents},date,{now,checking:'primary',...context});

test('comparison and trend use only the latest known model and bureau on household dates',()=>{
  assert.equal(creditDay({profile:{timeZone:'America/New_York'}},now),date);
  const scores=[{...score,bureau:'experian',value:795,date:'2026-12-12'},
    {...score,model:'fico10',value:620,date:'2026-12-11'},score,{...score,value:690,date:'2026-12-07'}];
  const result=creditSummary({scores},date);
  assert.equal(result.scoreLabel,'FICO 9 · Equifax');
  assert.equal(result.delta,-8);
  assert.equal(result.history.length,2);
  for(const key of ['model','bureau']) {
    const unknown=creditSummary({scores:scores.map(s=>({...s,[key]:'other'}))},date);
    assert.equal(unknown.delta,null);
    assert.equal(unknown.history.length,1);
  }
  assert.equal(creditSummary({},date).score,null);
});

test('FICO uses the amount originally placed for collection, independent of discounts and remaining balances',()=>{
  const under=claim('small',{originalCents:9999,balanceCents:9999,payoffCents:100});
  const full=claim('full',{originalCents:10000,balanceCents:8500,payoffCents:5000});
  for(const model of ['fico8','fico9','fico10']){
    const s=plan([under,full],model);
    assert.deepEqual(s.ranked.map(c=>c.id),['full','small']);
    assert.equal(s.ranked[0].tier,model==='fico8'?1:0);
    assert.equal(s.ranked[1].tier,2);
    assert.match(s.ranked[1].reason,/originally under/);
    assert.equal(plan([claim('unknown',{originalCents:null})],model).ranked[0].tier,1);
  }
  assert.equal(plan([full],'other').ranked[0].tier,1);
});

test('medical reporting anomalies need review and VantageScore treats medical differently from other collections',()=>{
  const medical=claim('medical',{kind:'medical',originalCents:50000});
  const check=claim('error',{kind:'medical',originalCents:49999});
  for(const model of ['vantage3','vantage4','fico9']){
    const s=plan([medical,check,claim('agency')],model);
    assert.equal(s.review[0].id,'error');
    assert.equal(s.ranked.find(r=>r.id==='medical').tier,model==='fico9'?0:2);
    assert.equal(s.ranked.find(r=>r.id==='agency').tier,0);
  }
});

test('eligibility and potential impact precede price with deterministic ordering independent of input order',()=>{
  const items=[claim('Zebra'),claim('Adams'),claim('First',{kind:'first',payoffCents:1200}),
    claim('Absent',{reported:'no',payoffCents:10}),claim('Cheapest',{payoffCents:11000}),
    claim('Unknown',{reported:'unknown',payoffCents:250})];
  for(const entries of [items,items.toReversed()]){
    const s=plan(entries);
    assert.deepEqual(s.ranked.map(r=>r.id),['Cheapest','Adams','Zebra','Unknown','First','Absent']);
    assert.deepEqual(s.ranked.map(r=>r.tier),[0,0,0,1,1,2]);
  }
});

test('different report, disputed, unwritten, future and expired terms stay outside the payoff total',()=>{
  const rows=[claim('report',{bureau:'experian'}),claim('disputed',{status:'disputed'}),
    claim('unwritten',{written:false}),claim('unverified',{status:'review'}),
    claim('future',{verifiedAt:'2026-12-14T02:00:01Z'}),claim('old',{date:'2026-11-12'}),
    claim('expired',{verifiedAt:new Date(now-30*86400000-1).toISOString()}),
    claim('sent',{status:'sent'}),claim('resolved',{status:'resolved'}),claim('current')];
  const s=plan(rows);
  assert.deepEqual(s.review.map(r=>r.id),['report','disputed','unwritten','unverified','future','old','expired']);
  assert.equal(s.sent[0].id,'sent');
  assert.equal(s.resolved[0].id,'resolved');
  assert.equal(s.total,15000);
  assert.equal(s.months,3);
});

test('possible duplicate bills and positive checking debits hold the matching collection for review',()=>{
  const row=claim('Bay');
  const tx={date,merchant:'PAYMENT BAY-AGENCY',accountId:'primary',amountCents:500};
  const check=patch=>plan([row],'fico9',{bank:{transactions:[{...tx,...patch}]}});
  assert.equal(check({}).review[0].badge,'Possible payment');
  assert.equal(check({pending:true,date:'2026-10-01'}).review.length,1);
  for(const change of [{date:'2026-10-01'},{accountId:'other'},{amountCents:-50},{transfer:true}]){
    assert.equal(check(change).ranked.length,1);
  }
  const b={id:'bill',label:'Bay agency',bankAccountId:'other'};
  assert.equal(plan([row],'fico9',{bills:[b]}).ranked.length,1);
  const other={...b,bankAccountId:'primary'};
  const exact={id:'linked',creditAccountId:billKey(row.id),label:'Renamed'};
  assert.equal(plan([row],'fico9',{bills:[other,exact]}).review[0].billId,'linked');
  assert.equal(plan([row],'fico9',{bills:[other]}).review[0].billId,'bill');
});

test('a monthly scenario rolls forward cents toward complete payoffs and can be paused',()=>{
  const items=[claim('a',{payoffCents:7501}),claim('b',{payoffCents:12500}),claim('c',{payoffCents:15000})];
  const s=plan(items,'fico9',{},10000);
  assert.deepEqual(s.ranked.map(c=>[c.months,c.cumulative]),[[1,7501],[3,20001],[4,35001]]);
  assert.equal(s.months,4);
  assert.equal(plan(items,'fico9',{},0).months,null);
  assert.equal(plan([]).months,null);
  assert.equal(items[0].months,undefined);
});

test('payoff capacity excludes already protected goals and ignores predicted deposits',()=>{
  const p={status:'ready',monthlyFunRemainingCents:2150,savingsCents:12000,investingCents:850,
    availableCents:90000,expectedCents:500000,goalFunding:{gapCents:0,protectedCents:7500}};
  assert.equal(payoffRoom(p),7500);
  for(const changes of [{status:'hold'},{shortfallCents:1},{goalFunding:{gapCents:1}},
      {savingsCents:7400},{monthlyFunRemainingCents:undefined}]){
    assert.equal(payoffRoom({...p,...changes}),0);
  }
});

test('combined utilization is weighted by limits and excludes collections. Targets preserve whole cents',()=>{
  const cards=[{label:'Large',balanceCents:0,limitCents:30000},{label:'Small',balanceCents:11000,limitCents:10001}];
  const s=creditSummary({cards,collections:[claim('third')]},date,{now});
  assert.equal(s.utilization,27.5);
  assert.equal(s.cards[0].percent,110);
  assert.equal(s.balance,11000);
  assert.deepEqual(cardTargets(cards,30),{combined:0,each:8000,rows:[{label:'Small',amount:8000}]});
  assert.equal(cardTargets(cards,0).each,11000);
  assert.equal(cardTargets(cards,100).each,999);
  for(const target of [-1,101,2.1,NaN])assert.equal(cardTargets(cards,target),null);
  assert.match(targetResult(cards,'25',{esc:String,usd:String}),/1000.*total/);
  assert.equal(creditSummary({},date).utilization,null);
});
