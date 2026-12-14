import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from './sample.mjs';

const click=(root,name)=>root.getByRole('button',{name,exact:true}).click();
const dialog=page=>page.getByRole('dialog');
const input=(page,name)=>dialog(page).locator('[name="'+name+'"]');
const valid=page=>dialog(page).locator('form').evaluate(form=>form.checkValidity());

async function save(page) {
  assert.equal(await valid(page),true);
  assert.equal(await dialog(page).evaluate(d=>d.scrollWidth-d.clientWidth),0,'Editor overflows on mobile');
  await dialog(page).locator('[type="submit"]').click();
  await dialog(page).waitFor({state:'hidden'});
}

test('manual score trends and updated card balances persist on mobile and clearing requires confirmation',async t=>{
  const page=await sample(t,{viewport:{width:320,height:740}});
  const cash=await page.locator('.pk-money').innerText();
  await click(page,'Credit');
  const dashboard=page.locator('.cr-hero');
  for(const value of ['681','688']) {
    await click(page,'Add score');
    await input(page,'value').fill(value);
    if(value==='681') {
      const date=input(page,'date');
      const prior=new Date(Date.parse(await date.inputValue())-30*86400000);
      await date.fill(prior.toISOString().slice(0,10));
    }
    await input(page,'model').selectOption('fico9');
    await input(page,'bureau').selectOption('equifax');
    await save(page);
  }
  assert.match(await dashboard.innerText(),/\+7 points/);
  await page.locator('summary').filter({hasText:'Score history'}).click();
  await page.locator('.cr-row').filter({hasText:'681'}).getByRole('button').click();
  await input(page,'value').fill('682');
  await save(page);
  await click(page,'Add card');
  await input(page,'label').fill('Blue card');
  await input(page,'balance').fill('263.00');
  await input(page,'limit').fill('1000');
  await save(page);
  assert.equal(await page.locator('.cr-meter').count(),1);
  await page.getByText('Blue card · 26.3%').waitFor();
  await click(page,'Edit Blue card');
  await input(page,'balance').fill('0');
  await save(page);

  await page.reload();
  assert.match(await dashboard.innerText(),/688[\s\S]*\+6 points[\s\S]*FICO 9 · Equifax/);
  await page.getByText('Blue card · 0%').waitFor();
  await page.getByText('Data & sources').click();
  await click(page,'Clear tracker');
  await click(dialog(page),'Cancel');
  await page.reload();
  await page.getByText('Blue card · 0%').waitFor();
  assert.match(await dashboard.innerText(),/\+6 points/);
  await page.getByText('Data & sources').click();
  await click(page,'Clear tracker');
  await save(page);
  await page.reload();
  await page.getByText('Track your progress').waitFor();
  assert.equal(await page.locator('.cr-meter,.cr-graph,.cr-row').count(),0);
  await click(page,'Today');
  assert.equal(await page.locator('.pk-money').innerText(),cash);
});

test('only confirmed full payoffs enter the order, and a dispute or resolution removes the item',async t=>{
  const page=await sample(t);
  const cash=await page.locator('.pk-money').innerText();
  await click(page,'Credit');
  await click(page,'Open collections');
  await click(page,'Add collection');
  await input(page,'label').fill('Willow recovery');
  await input(page,'balance').fill('280');
  await save(page);
  const order=page.locator('.cr-order article');
  const hero=page.locator('.cr-hero');
  assert.equal(await order.count(),0);
  await click(page,'Review Willow recovery');
  await input(page,'status').selectOption('verified');
  await input(page,'kind').selectOption('third');
  await input(page,'reported').selectOption('yes');
  await input(page,'original').fill('250');
  await input(page,'payoff').fill('150.01');
  await input(page,'confirmed').check();
  assert.equal(await valid(page),false,'Missing written terms');
  await input(page,'written').check();
  await save(page);
  await click(page,'Set pace');
  await input(page,'monthly').fill('50');
  await save(page);
  await page.reload();
  assert.match(await order.innerText(),/Willow recovery[\s\S]*\$150\.01[\s\S]*Month 4/);
  await click(page,'Review Willow recovery');
  await input(page,'status').selectOption('disputed');
  await save(page);
  assert.equal(await order.count(),0);
  await page.getByText('Disputed',{exact:true}).waitFor();
  await click(page,'Review Willow recovery');
  await input(page,'status').selectOption('resolved');
  await input(page,'confirmed').check();
  assert.equal(await valid(page),false,'Prior dispute requires a recheck');
  await input(page,'rechecked').check();
  await save(page);
  await page.reload();
  assert.match(await hero.innerText(),/\$0\.00[\s\S]*1 resolved/);
  assert.equal(await order.count(),0);
  await click(page,'Today');
  assert.equal(await page.locator('.pk-money').innerText(),cash);
});
