import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from '../local/database.mjs';
import {createVercelHandler} from '../hosting/vercel-api.mjs';

const site = 'https://pennykeel.example';
const hash = value => createHash('sha256').update(value).digest('hex');

function request(route, {method = 'GET', body, headers = {}} = {}) {
  const url = new URL('/api/handler', site);
  url.searchParams.set('__pennykeel_route', route);
  return new Request(url, {method, headers, body});
}

test('Vercel function supports the rewritten route, durable login, cookie and public-origin checks', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'pennykeel-vercel-'));
  t.after(() => rm(folder, {recursive: true, force: true}));
  const path = join(folder, 'test.sqlite');
  const database = () => openDatabase(path);
  const handle = createVercelHandler({database, settings: {}});
  const form = {email: 'adapter@example.test', password: 'Adapter-passphrase-21'};
  const headers = {origin: site, 'content-type': 'application/json',
    'cf-connecting-ip': '192.0.2.42', 'x-vercel-forwarded-for': '198.51.100.8'};
  const submit = (route, data = {}, extra = {}) => handle(request(route, {
    method: 'POST', body: JSON.stringify(data), headers: {...headers, ...extra}
  }));
  const signup = await submit('auth/signup', form);
  assert.equal(signup.status, 200);
  assert.match(signup.headers.get('set-cookie'), /HttpOnly; Secure; SameSite=Strict/);
  const cookie = signup.headers.get('set-cookie').split(';')[0];
  const session = await handle(new Request(site + '/api/session', {headers: {cookie}}));
  const {user}=await session.json();
  assert.equal(user.email,form.email);
  assert.equal((await submit('connect', {scenario: 'steady', consent: true}, {cookie})).status, 200);
  assert.equal((await submit('profile', {}, {cookie, origin: 'https://elsewhere.example'})).status, 403);
  const feed = await handle(new Request(site + '/api/handler?__pennykeel_route=bank%2Ffeed&source=sample', {headers: {cookie}}));
  const bank=await feed.json();
  assert.ok(bank.candidates.length);
  const response=await handle(new Request(site+'/api/handler?__pennykeel_route=state&include=workspace',
    {headers:{cookie,'X-PennyKeel-Member':user.id}}));
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const {workspace,decision}=await response.json();
  assert.deepEqual(workspace.bank,bank);
  assert.equal(decision.transactionsSyncedAt,bank.asOf);
  assert.equal(workspace.pilot.sample,true);
  const db = database();
  try {
    const windows = async value => (await db.prepare('SELECT COUNT(*) AS n FROM request_windows WHERE scope=?').bind(hash('auth/ip/' + value)).first()).n;
    assert.equal(await windows('198.51.100.8'), 1);
    assert.equal(await windows('192.0.2.42'), 0);
  } finally {
    db.close();
  }
});

test('Vercel scheduler requires its bearer on the direct and rewritten paths', async () => {
  const settings = {CRON_SECRET: 'testing-secret'};
  let opened = 0;
  const handle = createVercelHandler({settings, database: () => {
    opened++;
    return openDatabase(':memory:');
  }});
  assert.equal((await handle(request('cron/refresh'))).status, 401);
  assert.equal((await handle(new Request(site + '/api/cron/refresh', {headers: {authorization: 'Bearer wrong'}}))).status, 401);
  assert.equal((await handle(request('cron/refresh', {method: 'POST'}))).status, 405);
  assert.equal(opened, 0);
  const response = await handle(request('cron/refresh', {headers: {authorization: 'Bearer testing-secret'}}));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).selected, 0);
  assert.equal(opened, 1);
  assert.equal((await createVercelHandler({settings: {}})(request('cron/refresh'))).status, 401);
});

test('Vercel rejects oversized requests before querying storage and withholds provider details on failure', async () => {
  let opens = 0;
  const handle = createVercelHandler({database: () => { opens++; throw Error('provider diagnostic and confidential value'); }});
  const body = 'x'.repeat(96 * 1024 + 1);
  const denied = await handle(request('auth/signup', {method: 'POST', body}));
  assert.equal(denied.status, 413);
  assert.equal(opens, 0);
  const badRoute = await handle(new Request(site + '/api/handler?__pennykeel_route=../query'));
  assert.equal(badRoute.status, 404);
  const unavailable = await handle(request('session'));
  assert.equal(unavailable.status, 503);
  assert.equal(opens, 1);
  assert.doesNotMatch(await unavailable.text(), /confidential|provider diagnostic/);
});
