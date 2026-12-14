import test from 'node:test';
import assert from 'node:assert/strict';
import {activityPage,activityIndex,filterActivity,groupedActivity,wireActivity} from '../public/activity.mjs';
import {transactionTiming} from '../public/bank-refresh.mjs';

const ui = {
  intro:(title,controls)=>title+controls, section:(name,html)=>name+html, note:x=>x,
  nav:k=>'go-'+k, action:k=>'act-'+k, source:'sample',
  esc:s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),
  accountName:id=>id==='a'?'Checking':'Savings',
  when:day=>day, usd:n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(n/100)
};
const rows = [
  {date:'2026-12-12',merchant:'Café <script>',accountId:'a',category:'FOOD_AND_DRINK_RESTAURANT',amountCents:899,pending:true},
  {date:'2026-12-13',merchant:'Salary',accountId:'a',category:'Income',amountCents:-135099,pending:false},
  {date:'2026-12-13',merchant:'Account sweep',accountId:'b',category:'Transfer in',amountCents:-2500,pending:false,transfer:true}
];
test('local activity search combines bank labels, categories, merchants, amount and status',()=>{
  const index = activityIndex(rows,ui);
  const find=(mode,s)=>filterActivity(index,mode,s).map(item=>item.merchant);
  assert.deepEqual(find('all','cafe dining'),['Café <script>']);
  assert.deepEqual(find('pending','8.99 Checking'),['Café <script>']);
  assert.deepEqual(find('posted','cafe'),[]);
  assert.deepEqual(find('pending','salary'),[]);
  assert.deepEqual(find('posted','$1,350.99'),['Salary']);
  assert.deepEqual(find('posted','1350.99'),['Salary']);
  assert.deepEqual(find('posted','transfer savings'),['Account sweep']);
  assert.deepEqual(find('all','12-13'),['Salary','Account sweep']);
  assert.equal(rows[0].date,'2026-12-12');
});

test('activity groups dates newest first, shows status and debit direction and escapes bank text',()=>{
  const html = groupedActivity(activityIndex(rows,ui),ui.esc);
  assert.equal((html.match(/<h2>/g)||[]).length,2);
  assert.ok(html.indexOf('2026-12-13') < html.indexOf('2026-12-12'));
  assert.match(html,/\+\$1,350\.99/);
  assert.match(html,/−\$8\.99/);
  assert.match(html,/Pending/);
  assert.match(html,/Checking · Posted/);
  assert.match(html,/Transfer in/);
  assert.doesNotMatch(html,/<script>/);
  assert.match(html,/Café &lt;script&gt;/);
});

test('missing feeds and incomplete activity do not invent a spending history or mix sources',()=>{
  const feed={source:'sample',connected:false,transactions:rows,spending:{months:[
    {month:'2026-12',transactionCount:0,spendingCents:0,incomeCents:0}
  ]}};
  const html=activityPage(feed,'',ui);
  assert.match(html,/Showing saved activity/);
  assert.match(html,/No posted activity/);
  assert.doesNotMatch(html,/\$0\.00/);
  assert.match(html,/act-event/);
  assert.match(html,/go-spending/);
  assert.match(activityPage(feed,'',{...ui,source:null}),/Choose your accounts/);
  assert.match(activityPage(feed,'',{...ui,source:'live'}),/Activity unavailable/);
  assert.match(activityPage(null,'Retry',ui),/Retry/);
});

const liveUI={...ui,source:'live',timeZone:'America/New_York',
  when:(date,options)=>date.length===10 ? date : new Date(date).toLocaleDateString('en-US',options)};
const liveFeed={source:'live',connected:true,historyStatus:'HISTORICAL_UPDATE_COMPLETE',transactions:rows,
  payday:{through:'2026-03-10'},providerUpdatedAt:'2026-03-10T03:30:00Z',asOf:'2026-03-10T14:17:00Z'};

test('a new PennyKeel check does not advance the Plaid update or the latest transaction',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(liveFeed.asOf)});
  const bank={...liveFeed,transactions:rows.map((row,i)=>({...row,date:['2026-03-05','2026-03-07','2026-03-06'][i]}))};
  assert.deepEqual(transactionTiming(bank,liveUI.timeZone),{previousDay:true,latestDate:'2026-03-07'});
  const html=activityPage(bank,'',liveUI);
  assert.match(html,/Latest transaction<\/dt><dd>2026-03-07/);
  assert.match(html,/Plaid feed updated<\/dt><dd>Mar 9[^<]*11:30\sPM/);
  assert.match(html,/PennyKeel checked<\/dt><dd>Mar 10[^<]*10:17\sAM/);
  assert.match(html,/Today’s transactions may still be missing\. Your balance can update first/);
  const refreshed=activityPage({...bank,asOf:'2026-03-10T14:22:00Z'},'',liveUI);
  assert.equal(refreshed,html.replace('10:17 AM','10:22 AM'));
  const sameDay=activityPage({...bank,providerUpdatedAt:'2026-03-10T04:00:00Z'},'',liveUI);
  assert.doesNotMatch(sameDay,/Today’s transactions may still be missing/);
  assert.match(sameDay,/Latest transaction<\/dt><dd>2026-03-07/);
  assert.equal(transactionTiming(bank,'UTC').previousDay,false);
});

test('missing, stale and interrupted feed data stay distinct from a successful check',t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(liveFeed.asOf)});
  const bank={...liveFeed,providerUpdatedAt:null,transactions:[]};
  const html=activityPage(bank,'',liveUI);
  assert.deepEqual(transactionTiming(bank),{previousDay:false,latestDate:null});
  assert.match(html,/Plaid feed updated<\/dt><dd>Unavailable/);
  assert.match(html,/Latest transaction<\/dt><dd>None received/);
  assert.match(html,/hasn’t provided a transaction update time/);
  assert.match(activityPage({...bank,providerUpdatedAt:'2026-03-08T12:00:00Z'},'',liveUI),/over two days ago/);
  assert.match(activityPage({...bank,historyStatus:'waiting'},'',liveUI),/still providing history/);
  assert.match(activityPage({...bank,connected:false},'',liveUI),/Showing saved activity/);
  assert.doesNotMatch(activityPage({...bank,source:'sample',historyStatus:'fictional'},'',ui),/Plaid/);
});

test('an empty pending list describes this feed and distinguishes an empty search',()=>{
  const search={value:'',focus:()=>{}}, count={}, reset={};
  const pending={dataset:{txFilter:'pending'},setAttribute:()=>{}};
  const el={input:search,'[data-tx-count]':count,'[data-tx-reset]':reset,'[data-tx-history]':{},'[data-tx-more]':{}};
  const root={querySelector:key=>el[key],querySelectorAll:()=>[pending]};
  wireActivity({querySelector:()=>root},{transactions:rows.filter(row=>!row.pending)},ui);
  assert.equal(count.textContent,'2 transactions');
  pending.onclick();
  assert.equal(count.textContent,'No pending items in this feed');
  search.value='supplies';
  search.oninput();
  assert.equal(count.textContent,'No matching transactions');
  reset.onclick();
  assert.equal(count.textContent,'2 transactions');
});
