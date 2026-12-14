import test from 'node:test';
import assert from 'node:assert/strict';
import {buildAdvice} from '../src/advisory.mjs';
import {describe} from '../src/transactions.mjs';
import {paydayPage} from '../public/payday.mjs';
import {monthlyPayHistory} from '../public/pay-history.mjs';

const ui={
  esc:String,usd:n=>'$'+(n/100).toFixed(2),intro:String,note:String,err:'',
  when:(date,format)=>new Date(date).toLocaleDateString('en-US',{...format,timeZone:'UTC'}),
  action:(_,label)=>label,nav:key=>key,line:(k,v)=>k+' '+v+' '
};

async function example(){
  const now='2026-12-13T16:00:00Z',source='live',accountId='checking';
  const accounts=[{id:accountId,kind:'checking',observedAt:now,availableCents:320000}];
  const state={accounts,bills:[],planning:{confirmed:true,source,primaryAccountId:accountId,savingsAccountIds:[]},
    profile:{nextPayday:'2026-12-15',horizonDays:30,essentialsCents:30000,cushionCents:50000,goal:'balanced',timeZone:'UTC'},
    coach:{personal:{payType:'draw'}}};
  const credits=['08-31','09-15','09-30','10-15','10-30','11-15','11-30'].map(d=>[d,150000]);
  credits.push(['09-15',40000],['10-15',80000],['11-15',120000]);
  const rows=credits.map(([d,n],i)=>({id:'pay-'+i,accountId,date:'2026-'+d,
    amountCents:-n,merchant:'Acme payroll',category:'Income Wages',pending:false}));
  const bank=describe({rows,meta:{as_of:now,provider_updated_at:now,history_status:'HISTORICAL_UPDATE_COMPLETE'}},
    state,source,{checking:accountId,accountIds:new Set([accountId])},now);
  const plan=await buildAdvice({state,accounts,feed:bank,now});
  return {plan,bank,state,page:(changes={})=>paydayPage({...plan,...changes},bank,state,ui)};
}

test('Payday distinguishes next month’s total pay from one check and the spending allowance',async()=>{
  const {plan,bank,state,page}=await example();
  const estimate=monthlyPayHistory({plan,bank,state});
  assert.ok(estimate);
  const html=page();
  const card=html.match(/<section class="panel pd-month">([^]*?)<\/section>/)?.[1];
  assert.match(card,/January 2027 pay forecast/);
  assert.ok(html.indexOf('Confirm next payday')<html.indexOf('January 2027 pay forecast'));
  for(const label of ['Conservative','Typical','Optimistic'])
    assert.ok(card.includes('<dt>'+label+'</dt><dd>'+ui.usd(estimate[label.toLowerCase()])+'</dd>'));
  assert.match(card,/spending limit until it posts/);
  assert.match(card,/<details><summary>How Penney estimated pay/);
  assert.match(card,/\$12900\.00 in 10 payroll deposits on 7 dates/);
  assert.doesNotMatch(card,/pay-\d|Acme/);
  assert.ok(html.includes('Safe to spend through') && html.includes(ui.usd(plan.safeToSpendCents)));
  state.coach.personal.changingJobs=true;
  assert.match(page(),/pd-caution[^]*changing jobs/);
});

test('Payday hides monthly pay projections when the plan, pay or bank needs review',async()=>{
  const {bank,page}=await example();
  for(const patch of [{paycheckHold:'Review it'},{paydayReview:true},{previewOnly:true},{creditHoldReasons:['Review']}]){
    assert.doesNotMatch(page(patch),/pd-month/);
  }
  bank.payday.newIds=['pay-6'];
  assert.doesNotMatch(page(),/pd-month/);
  bank.payday.newIds=[];
  bank.historyStatus='INITIAL_UPDATE_COMPLETE';
  assert.doesNotMatch(page(),/pd-month/);
});
