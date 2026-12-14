import test from 'node:test';
import assert from 'node:assert/strict';
import {dock,greeting,todayPage,morePage,dueNow,dueSheet} from '../public/mobile.mjs';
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

test('Today leads with all bills due, groups only open items and checks their reserves',()=>{
  const through='2026-12-31';
  const rows=['<Rent>','Internet','Water'].map((label,i)=>({bill:{id:'b'+i,label,dueDate:through,amountCents:[115000,6800,200][i]},
    status:{key:i===2?'matched':'open',group:i===2?'paid':'upcoming'}}));
  const list=dueNow([...billRows,...rows],through);
  assert.equal(list.length,2);
  const sheet=dueSheet(list,ui);
  assert.match(sheet,/&lt;Rent>/);
  assert.match(sheet,/Internet/);
  assert.doesNotMatch(sheet,/Water|<Rent>/);
  const data={bank:{...bank,payday:{...bank.payday,through}},billRows:rows,
    plan:{...plan,actions:list.map(({bill})=>({billId:bill.id,decision:'pay',reservedCents:bill.amountCents}))}};
  const html=today(data);
  assert.ok(html.indexOf('Review both bills')<html.indexOf('Safe to spend'));
  assert.match(html,/2 bills are due today\. Your plan has \$1218\.00 set aside/);
  assert.doesNotMatch(today({...data,plan:{...data.plan,shortfallCents:1}}),/set aside/);
  assert.doesNotMatch(today({...data,waiting:true,ready:false}),/1218|Internet|Review both bills/);
});
test('verified paycheck news is linked to the correct account, date and current observation',()=>{
  const through='2026-12-31';
  const report={asOf:bank.asOf,accountId:'c',status:'confirmed',through,
    deposits:[{date:through,amountCents:230000},{date:through,amountCents:87500}],postedCents:317500,comparable:true,deltaCents:-2500};
  const render=edits=>today({bank:{...bank,payday:{...bank.payday,through}},
    state:{...state,paydayReport:{...report,...edits}},billRows:[]});
  assert.match(render({}),/Payroll of \$3175\.00 posted today. That’s \$25\.00 less than expected/);
  assert.doesNotMatch(render({comparable:false}),/less than expected/);
  for (const change of [{accountId:'other'},{asOf:'old'},{through:'2026-12-30'},{status:'changed'}])
    assert.doesNotMatch(render(change),/3175/);
});
