import test from 'node:test';
import assert from 'node:assert/strict';
import {sample} from './sample.mjs';

const click=(root,name)=>root.getByRole('button',{name,exact:true}).click();
const waitData=async page=>(await page.waitForResponse('**/api/state?include=workspace')).json();
const tab=(page,name)=>click(page.getByRole('navigation'),name);

test('Credit, Penney and Bills agree on full payoffs, with no cash reserved for the scenario',async t=>{
  const page=await sample(t);
  const cash=await page.locator('.pk-money').innerText();
  await click(page,'Credit');
  await click(page,'Load example');
  const loading=waitData(page);
  await click(page.locator('dialog'),'Load example');
  const before=await loading;
  await page.locator('.cr-hero .cr-graph').waitFor();
  assert.match(await page.locator('.cr-hero').innerText(),/661\s+\+13 points/);
  assert.match(await page.locator('.cr-page').innerText(),/37\.8%\s+\$1,890\.00 of \$5,000\.00/);
  await page.getByText('Try a utilization target').click();
  await page.getByLabel('Target utilization (%)').fill('30');
  const targets=page.locator('#cr-reductions');
  assert.match(await targets.innerText(),/combined rate.*\$390\.00[\s\S]*each card.*\$680\.00[\s\S]*Travel card/);
  await page.getByLabel('Target utilization (%)').fill('90');
  assert.match(await targets.innerText(),/already at or below/);
  await click(page,'View payoff plan');
  const hero=page.locator('.cr-hero');
  const order=page.locator('.cr-order');
  assert.match(await hero.innerText(),/\$578\.00\s+\$150\.00 \/ month\s+4 months to cover 3 payoffs/);
  assert.deepEqual(await order.locator('h3').allTextContents(),['Elm Services','Harbor Collections','Cedar Recovery']);
  assert.deepEqual(await order.locator('.cr-cost small').allTextContents(),['Month 2','Month 4','Month 4']);
  assert.match(await order.innerText(),/under \$100/);
  assert.match(await page.locator('details[open]').first().innerText(),/Pine Agency/);
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:844});
    assert.equal(await page.locator('html').evaluate(el=>el.scrollWidth-el.clientWidth),0);
  }
  await page.setViewportSize({width:390,height:844});
  await click(page,'Edit pace');
  await page.locator('#credit-entry [name=monthly]').fill('200');
  const changing=waitData(page);
  await click(page,'Save monthly amount');
  const changed=await changing;
  for(const key of ['safeToSpendCents','availableCents','billsReservedCents','creditPaymentsReservedCents'])
    assert.equal(changed.decision[key],before.decision[key]);
  await hero.getByText(/3 months to cover/).waitFor();
  await click(page,'Which collection should I pay off first?');
  const answer=page.locator('.pn-turn .pn-answer').last();
  assert.match(await answer.innerText(),/Elm Services ranks first.*\$190\.00.*month 1/);
  await tab(page,'Today');
  assert.equal(await page.locator('.pk-money').innerText(),cash);
  await click(page,'Credit');
  await click(page,'View payoff plan');
  await page.reload();
  await hero.getByText(/3 months to cover/).waitFor();
  await click(page,'Plan in Bills');
  const form=page.locator('#bill');
  assert.equal(await form.locator('[name=amount]').inputValue(),'190.00');
  assert.ok(!await form.locator('[name=amount]').isEditable());
  assert.ok(await form.locator('[name=status]').isDisabled());
  await form.locator('[name=dueDate]').fill(before.ledger.scores[0].date);
  assert.equal(await form.evaluate(form=>form.checkValidity()),false);
  await form.locator('[name=verified]').check();
  const saving=waitData(page);
  await click(form,'Add to my bills');
  const saved=await saving;
  await form.waitFor({state:'hidden'});
  const added=saved.bills.filter(b=>b.creditAccountId?.startsWith('ledger-'));
  assert.equal(added.length,1);
  assert.equal(added[0].status,'open');
  assert.equal(saved.decision.billsReservedCents-before.decision.billsReservedCents,19000);
  assert.equal(saved.decision.availableCents,before.decision.availableCents);
  assert.equal(saved.decision.creditPaymentsReservedCents,before.decision.creditPaymentsReservedCents);
  assert.doesNotMatch(await order.innerText(),/Elm Services/);
  assert.match(await page.locator('details[open]').first().innerText(),/Elm Services\s+Check Bills/);
  assert.match(await hero.innerText(),/\$388\.00/);
  await click(page,'Check bill');
  assert.equal(await form.locator('[name=label]').inputValue(),'Elm Services');
});

test('a collection dispute in a second tab supersedes an open payoff draft',async t=>{
  const page=await sample(t);
  await click(page,'Credit');
  await click(page,'Load example');
  await click(page.locator('dialog'),'Load example');
  await click(page,'View payoff plan');
  await click(page,'Plan in Bills');
  const bill=page.locator('#bill');
  const other=await page.context().newPage();
  other.setDefaultTimeout(10000);
  await other.goto(new URL('/#collections',page.url()).href);
  await click(other,'Review Elm Services');
  const edit=other.locator('#credit-entry');
  await bill.locator('[name=dueDate]').fill(await edit.locator('[name=date]').inputValue());
  await bill.locator('[name=verified]').check();
  await edit.locator('[name=status]').selectOption('disputed');
  const changed=waitData(other);
  await click(edit,'Save changes');
  await changed;
  await edit.waitFor({state:'hidden'});
  await page.bringToFront();
  // A tab may dismiss a stale dialog on a workspace broadcast. If the
  // draft survives, submitting it must never create the bill.
  if(await bill.isVisible()){
    const rejected=page.waitForResponse('**/api/bills');
    await click(bill,'Add to my bills');
    assert.equal((await rejected).status(),409);
  }
  const refresh=waitData(page);
  await page.reload();
  const state=await refresh;
  assert.ok(!state.bills.some(b=>b.creditAccountId?.startsWith('ledger-')));
  assert.match(await page.locator('details[open]').first().innerText(),/Elm Services\s+Disputed/);
  assert.doesNotMatch(await page.locator('.cr-order').innerText(),/Elm Services/);
});
