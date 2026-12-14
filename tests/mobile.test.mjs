import test from 'node:test';
import assert from 'node:assert/strict';
import {dock,greeting,todayPage,morePage} from '../public/mobile.mjs';
import {bankAligned} from '../public/bank-refresh.mjs';

const now=new Date('2027-01-01T01:30:00Z');
const ui={nav:(key,label)=>label,action:(key,label)=>label,usd:c=>'$'+(c/100).toFixed(2),when:s=>s,
  esc:v=>String(v).replaceAll('<','&lt;').replaceAll('"','&quot;')};
const state={profile:{timeZone:'America/New_York'},coach:{personal:{nickname:'<Kai>'}},
  analyst:{mode:'remember'},planning:{source:'sample',primaryAccountId:'c',confirmed:true}};
const plan={source:'sample',status:'ready',observedAt:now.toISOString(),asOf:now.toISOString(),
  transactionsSyncedAt:now.toISOString(),availableCents:123456,periodEnd:'2027-01-05',safeToSpendCents:0,
  paycheck:{incomeCents:340000,date:'2027-01-05',billsCents:310000,followingDate:'2027-01-20'}};
const bank={source:'sample',connected:true,asOf:plan.transactionsSyncedAt,payday:{accountId:'c'}};
const billRows=[{bill:{label:'<Rent>',id:'"hidden',dueDate:'2027-01-03',amountCents:80000},
  status:{key:'open',group:'upcoming',label:'Open'}}];
const today=patch=>todayPage({now,state,plan,bank,billRows,ready:true,waiting:false,canBrief:true,...patch},ui);

test('Today greets in the household time zone, separates upcoming pay from spending and escapes user text',()=>{
  assert.deepEqual(greeting(now,state.profile),{day:'Thursday, December 31',title:'Good evening'});
  const html=today();
  assert.match(html,/Good evening, &lt;Kai>/);
  assert.match(html,/\$0\.00.*[\s\S]*about \$3400\.00 on 2027-01-05, with \$3100\.00 in bills through 2027-01-20/);
  assert.doesNotMatch(html,/<Rent>|<Kai>|data-id=""hidden/);
  assert.match(html,/&lt;Rent>/);
});
test('a bank hold hides spending, estimated income, bill details and the AI action',()=>{
  const html=today({waiting:true,ready:false,canBrief:false});
  assert.match(html,/On hold/);
  assert.match(html,/Check your connection/);
  assert.doesNotMatch(html,/\$|Rent|data-action="analyst"/);
});
test('an automatic refresh keeps the saved date visible without quoting pay or implying disconnection',()=>{
  const patch={waiting:true,refreshing:true,ready:false,canBrief:false,
    state:{...state,profile:{...state.profile,nextPayday:'2027-01-06'}}};
  const html=today(patch);
  assert.match(html,/Updating…/);
  assert.match(html,/Saved payday · 2027-01-06/);
  assert.doesNotMatch(html,/Check your connection|On hold|2027-01-05|\$|Rent|data-action="analyst"/);
  for(const changes of [{connected:false},{retryPending:true},{payday:{accountId:'other'}}])
    assert.match(today({...patch,bank:{...bank,...changes}}),/Check your connection/);
});
test('cross-account, expired or inconsistent feeds do not support a current decision',()=>{
  const current=(p=plan,b=bank)=>bankAligned(p,b,state.planning);
  assert.equal(current(),true);
  assert.equal(current(plan,{...bank,payday:{accountId:'other'}}),false);
  assert.equal(current(plan,{...bank,asOf:'2027-01-01T01:34:00Z'}),false);
  assert.equal(current({...plan,asOf:'2027-01-01T01:45:00Z'}),false);
  assert.equal(current({...plan,previewOnly:true}),false);
  assert.equal(current(plan,null),false);
});
test('five primary destinations keep the secondary tools reachable',()=>{
  const views={plan:'Today',bills:'Bills',penney:'Penney',budget:'Budget',more:'More'};
  const nav=dock('privacy',views);
  assert.equal(nav.match(/<button/g).length,5);
  assert.match(nav,/data-view="more" aria-current="page"/);
  const more=morePage(state,ui);
  for(const key of ['activity','forecast','spending','details','autopay','privacy','credit','accounts','pilot','payday','outlook','roadmap'])
    assert.ok(more.includes('data-view="'+key+'"'),key);
  assert.match(more,/Allow when I ask/);
});
test('Today flags an unmatched payday only on current account evidence',()=>{
  const paydayReport={status:'check',asOf:bank.asOf,accountId:'c'};
  assert.match(today({state:{...state,paydayReport}}),/No new payroll match yet/);
  paydayReport.accountId='old';
  assert.doesNotMatch(today({state:{...state,paydayReport}}),/No new payroll match yet/);
});
