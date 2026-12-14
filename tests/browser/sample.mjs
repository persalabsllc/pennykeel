import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';

// Use the actual standalone entry point with an isolated database. Do not
// inherit credentials, application URLs or billing flags from the caller.
export async function sample(t, {
  viewport = {width:390, height:844}, timezoneId = 'UTC', beforeOpen
} = {}) {
  const server=spawn(process.execPath,['local/server.mjs'],{
    cwd:new URL('../../',import.meta.url),
    env:{HOST:'127.0.0.1', PORT:'0', PENNYKEEL_DB:':memory:'},
    stdio:['ignore','pipe','inherit']
  });
  let browser;
  const errors=[];
  t.after(async()=>{
    await browser?.close();
    if(server.exitCode===null && server.signalCode===null) {
      const exited=once(server,'exit');
      server.kill();
      await exited;
    }
    assert.deepEqual(errors,[],'Unexpected browser errors');
  });
  const output=createInterface({input:server.stdout});
  const [line]=await Promise.race([
    once(output,'line',{signal:AbortSignal.timeout(10000)}),
    once(server,'exit').then(()=>{throw Error('Standalone server failed to start');})
  ]);
  const origin=line.match(/http:\/\/127\.0\.0\.1:\d+$/)?.[0];
  assert.ok(origin,'Expected a loopback address from the local server');
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/chromium'});
  const context=await browser.newContext({viewport, timezoneId, isMobile:viewport.width<600, hasTouch:viewport.width<600, locale:'en-US'});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  context.on('weberror',event=>errors.push(event.error().message));
  await context.route('**/*',route=>{
    if(new URL(route.request().url()).origin===origin) return route.continue();
    errors.push('External request during sample session');
    return route.abort();
  });
  await beforeOpen?.(page);
  await page.goto(origin);
  await page.getByRole('button',{name:/Explore a sample household/}).click();
  await page.locator('.pk-cash').waitFor();
  return page;
}
