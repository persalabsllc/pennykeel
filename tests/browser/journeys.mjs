import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from './sample.mjs';

const tab=(page,name)=>page.getByRole('navigation').getByRole('button',{name,exact:true}).click();
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});

async function fitsScreen(page) {
  const width=await page.locator('html').evaluate(el=>el.scrollWidth-el.clientWidth);
  assert.equal(width,0,'Page overflows on mobile at '+new URL(page.url()).hash);
}

async function ask(page,question) {
  const input=page.getByRole('textbox',{name:'Ask Penney'});
  await input.fill(question);
  await input.press('Enter');
  const answer=page.locator('.pn-turn').filter({hasText:question}).last().locator('.pn-answer');
  await answer.waitFor();
  return answer;
}

async function observeHousing(page,id,kind) {
  await page.getByText('Try a bank update').click();
  await page.getByRole('button',{name:'Show a sample event'}).click();
  const form=page.locator('#sample-event');
  await form.getByLabel('Sample bill').selectOption(id);
  await form.getByLabel('Bank event').selectOption(kind);
  await form.getByRole('button',{name:'Add sample event'}).click();
  await form.waitFor({state:'hidden'});
}

test('Today, Penney and Budget agree on mobile through a pending debit, posting, return and reload',async t=>{
  const page=await sample(t);
  const cash=page.locator('.pk-money');
  const startingExtras=await cash.innerText();
  assert.match(startingExtras,/^\$[\d,]+\.\d{2}$/);
  await fitsScreen(page);
  const answer=await ask(page,'What can I spend?');
  const amount=hasText=>answer.locator('.pn-data > div').filter({hasText}).locator('b').innerText();
  assert.equal(await amount('Safe for extras'),startingExtras);
  assert.equal(await amount('Available checking'),'$4,820.00');
  await fitsScreen(page);
  await answer.getByRole('button',{name:'View budget'}).click();
  const extras=page.locator('.bp-extras summary b');
  const balance=page.locator('.bp-amount');
  const debits=page.locator('.bp-payments summary b');
  assert.equal(await balance.innerText(),'$4,820.00');
  assert.equal(await extras.innerText(),startingExtras);
  // The protected dates can include a second month of housing and internet.
  const reserve=Number((await debits.innerText()).replace(/[$,]/g,''));
  assert.ok([1218,2436].includes(reserve));
  await fitsScreen(page);

  await tab(page,'Bills');
  const id=await page.locator('.bill-entry').filter({hasText:'Housing'}).first().getAttribute('data-id');
  const housing=page.locator('.bill-entry[data-id="'+id+'"] .bill-state');
  assert.equal(await housing.innerText(),'Open');
  await fitsScreen(page);
  for(const [kind,label,deducted] of [
    ['pending','Pending at bank',1150],['post','Posted at bank',1150],['return','Returned',0]
  ]) {
    await observeHousing(page,id,kind);
    assert.equal(await housing.innerText(),label);
    await tab(page,'Budget');
    // A pending debit reflected in checking reduces the reserve exactly once.
    // A return restores both the money and the obligation, never extra cash.
    assert.equal(await balance.innerText(),money.format(4820-deducted),kind);
    assert.equal(await debits.innerText(),money.format(reserve-deducted),kind);
    assert.equal(await extras.innerText(),startingExtras,kind);
    await tab(page,'Today');
    assert.equal(await cash.innerText(),startingExtras,kind);
    const result=await ask(page,'Did Housing clear?');
    const match=result.locator('button[data-id="'+id+'"] small');
    assert.ok((await match.innerText()).startsWith(label),kind);
    await tab(page,'Bills');
  }
  await page.reload();
  assert.equal(await housing.innerText(),'Returned');
  await tab(page,'Today');
  assert.equal(await cash.innerText(),startingExtras);
  await tab(page,'More');
  await page.getByRole('button',{name:'Sign out'}).click();
  await page.locator('#auth').waitFor();
  await page.reload();
  await page.locator('#auth').waitFor();
  assert.equal(await page.locator('.pk-money, .pn-turn, .bill-entry').count(),0);
  const state=await page.request.get(new URL('/api/state',page.url()).href);
  assert.equal(state.status(),401);
});
