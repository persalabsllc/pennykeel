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
