import test from 'node:test';
import assert from 'node:assert/strict';
import {activityPage,activityIndex,filterActivity,groupedActivity} from '../public/activity.mjs';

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
