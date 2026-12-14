import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from './sample.mjs';

const workspace='**/api/state?include=workspace';
const tab=(page,name)=>page.getByRole('navigation').getByRole('button',{name,exact:true}).click();
const question=page=>page.getByRole('textbox',{name:'Ask Penney'});
const hasCash=page=>page.locator('.pk-money').filter({hasText:/^\$[\d,]+\.\d\d$/}).waitFor();

test('an expired open tab removes advice, keeps the draft and recovers a dropped bank reply with one saved read',async t=>{
  const requests=[];
  const page=await sample(t,{beforeOpen:async page=>{
    await page.clock.install();
    page.on('request',r=>requests.push(new URL(r.url()).pathname));
  }});
  const starting=await page.locator('.pk-money').innerText();
  const draft='What can I spend?';
  await question(page).fill(draft);
  const gate=Promise.withResolvers();
  t.after(()=>gate.resolve());
  await page.route('**/api/bank/update',async route=>{
    // The request reached the server, but its confirmation never arrived.
    await route.fetch();
    await gate.promise;
    await route.abort('failed');
  });
  const updating=page.waitForRequest('**/api/bank/update');
  await page.clock.fastForward(16*60*1000);
  await updating;
  assert.equal(await page.locator('.pk-money').innerText(),'Updating…');
  assert.equal(await question(page).inputValue(),draft);
  await question(page).press('Enter');
  const response=page.locator('.pn-turn .pn-answer').last();
  await response.waitFor();
  assert.doesNotMatch(await response.innerText(),/\$/);
  gate.resolve();
  await response.getByText('Safe for extras',{exact:true}).waitFor();
  assert.ok((await response.innerText()).includes(starting));
  assert.equal(requests.filter(p=>p==='/api/bank/update').length,1);
  assert.equal(requests.filter(p=>p==='/api/state').length,2);
  for(const path of ['bank/feed','pilot','plan','analyst/chat'])
    assert.ok(!requests.includes('/api/'+path),path);
});

test('a successful edit followed by a lost response never replays the edit or shows the old allowance',async t=>{
  const page=await sample(t);
  await tab(page,'Budget');
  await page.getByRole('button',{name:'Plan settings',exact:true}).click();
  await page.locator('#settings [name=cushion]').fill('6000');
  const gate=Promise.withResolvers();
  t.after(()=>gate.resolve());
  let reads=0,writes=0,refreshes=0;
  page.on('request',r=>{
    const path=new URL(r.url()).pathname;
    if(path==='/api/profile')writes++;
    if(['/api/bank/update','/api/run'].includes(path))refreshes++;
  });
  await page.route(workspace,async route=>{
    if(++reads===1)return route.abort('failed');
    await gate.promise;
    await route.continue();
  });
  await page.getByRole('button',{name:'Save settings'}).click();
  await page.locator('.bp-hold').waitFor();
  assert.equal(await page.locator('.bp-amount,.bp-extras,#settings').count(),0);
  gate.resolve();
  await page.locator('.bp-amount').waitFor();
  assert.equal(await page.locator('.bp-extras summary b').innerText(),'$0.00');
  assert.deepEqual({reads,writes,refreshes},{reads:2,writes:1,refreshes:0});
});

test('a second tab refreshes its plan after an edit and closes the household on sign out',async t=>{
  const page=await sample(t,{viewport:{width:1280,height:800}});
  const other=await page.context().newPage();
  other.setDefaultTimeout(10000);
  await other.goto(new URL('/#budget',page.url()).href);
  await other.locator('.bp-amount').waitFor();
  await page.bringToFront();
  await other.locator('[data-action=settings]').first().click();
  await other.locator('#settings [name=cushion]').fill('7000');
  const changed=page.waitForResponse(workspace);
  await other.getByRole('button',{name:'Save settings'}).click();
  await changed;
  await hasCash(page);
  assert.equal(await page.locator('.pk-money').innerText(),'$0.00');
  await tab(other,'More');
  await other.getByRole('button',{name:'Sign out'}).click();
  await page.locator('#auth').waitFor();
  assert.equal(await page.locator('.pk-money,.pn-turn,.bill-entry').count(),0);
});

test('Check now distinguishes unchanged activity from a later pending debit and preserves the search',async t=>{
  // All server operations still use the local fictional household. Model the
  // two independent production timestamps solely in the browser response.
  let stage=0;
  const page=await sample(t,{beforeOpen:async page=>{
    await page.route(workspace,async route=>{
      const response=await route.fetch();
      const data=await response.json();
      const p=data.decision, b=data.workspace.bank;
      b.source=p.source=data.planning.source='live';
      b.historyStatus='HISTORICAL_UPDATE_COMPLETE';
      p.transactionsSyncedAt=b.asOf=p.asOf;
      p.providerUpdatedAt=b.providerUpdatedAt=new Date(Date.parse(p.asOf)-24*3600000).toISOString();
      const debit={accountId:data.planning.primaryAccountId,merchant:'Fern Cafe',amountCents:3675,
        date:b.providerUpdatedAt.slice(0,10),id:'earlier',pending:false,category:'Dining'};
      b.transactions=[stage===0?debit:{...debit,date:b.payday.through,id:'recent',pending:true}];
      await route.fulfill({response,json:data});
    });
  }});
  await page.getByRole('button',{name:/Transactions may lag/}).click();
  await page.getByText(/Today’s transactions may still be missing/).waitFor();
  assert.equal(await page.locator('.tx-feed dd').count(),3);
  const filter=page.getByRole('button',{name:'Pending',exact:true});
  await filter.click();
  await page.getByText('No pending items in this feed').waitFor();
  const check=page.getByRole('button',{name:'Check now',exact:true});
  await check.click();
  await page.locator('#notice').filter({hasText:'No transaction changes'}).waitFor();
  assert.equal(await filter.getAttribute('aria-pressed'),'true');
  const search=page.getByRole('searchbox');
  await search.fill('fern');
  stage=1;
  await check.click();
  await page.locator('#notice').filter({hasText:'Transaction list changed'}).waitFor();
  assert.equal(await search.inputValue(),'fern');
  assert.equal(await filter.getAttribute('aria-pressed'),'true');
  assert.match(await page.locator('.tx-list summary').innerText(),/Fern Cafe[\s\S]*36\.75[\s\S]*Pending/);
});
