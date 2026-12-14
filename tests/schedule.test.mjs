import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { runScheduled } from '../src/schedule.mjs';

const migration = ['0003_schedule.sql','0007_read_planning.sql'].map(n=>readFileSync(new URL('../migrations/'+n,import.meta.url),'utf8')).join('\n');
const hour = 3600000;

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON; CREATE TABLE households(member_id TEXT PRIMARY KEY,revision INTEGER,snapshot TEXT);');
  const connection = (enabled, connected) => JSON.stringify({ planning: {source:'sample', confirmed:enabled}, connection:{enabled:connected} });
  const insert = sql.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)');
  const update = sql.prepare('UPDATE households SET snapshot=? WHERE member_id=?');
  const add = (id, enabled = true, connected = true) => insert.run(id, connection(enabled, connected));
  const change = (id, enabled = true, connected = true) => update.run(connection(enabled, connected), id);
  const DB = {
    prepare(query) {
      const stmt = sql.prepare(query);
      return { bind(...args) { return {
        async all() { return { results: stmt.all(...args) }; },
        async run() { return { meta: { changes: stmt.run(...args).changes } }; }
      }; } };
    }
  };
  return { migrate: () => sql.exec(migration), add, change, sql, env: { DB } };
}

test('only households with confirmed access and a current connection run', async () => {
  const f = fixture();
  f.add('existing'); f.add('no-grant', false); f.migrate();
  f.add('new'); f.add('disconnected', true, false); f.change('no-grant', true, true);
  f.change('new', false);
  const called = [];
  let now = hour;
  const opts = { expireDemos:async()=>{}, refreshCredit:async()=>{},clock: () => now, runTenant: async (env, id, run) => {
    assert.equal(env, f.env);
    assert.equal(run.automatic, true);
    assert.equal(run.nowISO, undefined); // Execution always rechecks the current clock.
    called.push(id); return {};
  } };
  assert.deepEqual(await runScheduled(f.env, opts), { selected: 2, completed: 2, skipped: 0, failed: 0 });
  assert.deepEqual(called.sort(), ['existing', 'no-grant']);
  assert.equal((await runScheduled(f.env, opts)).selected, 0);
  now += 6 * hour;
  assert.equal((await runScheduled(f.env, opts)).completed, 2);
  f.sql.close();
});

test('overlapping ticks claim a household once and do not lose a new consent', async () => {
  const f = fixture(); f.migrate(); f.add('tenant');
  let enter;
  const started = new Promise(resolve => { enter = resolve; });
  let exit;
  const finish = new Promise(resolve => { exit = resolve; });
  let calls = 0;
  const opts = { expireDemos:async()=>{}, refreshCredit:async()=>{},clock: () => hour, runTenant: async () => {
    calls++; enter(); await finish; return {};
  } };
  const first = runScheduled(f.env, opts);
  await started;
  assert.equal((await runScheduled(f.env, opts)).selected, 0);
  f.change('tenant', false); f.change('tenant', true);
  exit();
  assert.equal((await first).completed, 1);
  assert.equal((await runScheduled(f.env, opts)).completed, 1);
  assert.equal(calls, 2);
  f.sql.close();
});

test('a failed account backs off without blocking other households; stale leases recover', async () => {
  const f = fixture(); f.migrate(); f.add('a'); f.add('b'); f.add('c');
  f.sql.prepare('UPDATE agent_schedule SET lease_id=?,next_due_ms=? WHERE member_id=?')
    .run('abandoned', hour - 1, 'c');
  let now = hour;
  const opts = { expireDemos:async()=>{}, refreshCredit:async()=>{},clock: () => now, runTenant: async (_, id) => {
    if (id === 'a') throw Error('provider unavailable');
    return {};
  } };
  assert.deepEqual(await runScheduled(f.env, opts), { selected: 3, completed: 2, skipped: 0, failed: 1 });
  now += 4 * 60000;
  assert.equal((await runScheduled(f.env, opts)).selected, 0);
  now += 60000;
  assert.equal((await runScheduled(f.env, opts)).failed, 1);
  f.change('a', true, false);
  now += 3600000;
  assert.equal((await runScheduled(f.env, opts)).selected, 0);
  f.sql.close();
});

test('backlog progresses through bounded indexed batches', async () => {
  const f = fixture(); f.migrate();
  for (let i = 0; i < 23; i++) f.add('tenant-' + i);
  const seen = new Set();
  const opts = { expireDemos:async()=>{}, refreshCredit:async()=>{},clock: () => hour, runTenant: async (_, id) => {
    assert.ok(!seen.has(id)); seen.add(id); return {};
  } };
  assert.equal((await runScheduled(f.env, opts)).completed, 8);
  assert.equal((await runScheduled(f.env, opts)).completed, 8);
  assert.equal((await runScheduled(f.env, opts)).completed, 7);
  assert.equal((await runScheduled(f.env, opts)).completed, 0);
  f.sql.close();
});

test('a real scheduled review can recommend payments and never debit household balances', async () => {
  const { openDatabase } = await import('../local/database.mjs');
  const { blankHousehold } = await import('../src/store.mjs');
  const db = openDatabase(':memory:');
  try {
    const when = new Date().toISOString();
    const dueDate = when.slice(0, 10);
    const old = new Date(Date.now() - 48 * hour).toISOString();
    const base = { amountCents: 20000, dueDate, verified: true, status: 'open', reflected: false,
      provider: 'sandbox', priority: 'essential' };
    const state = {
      ...blankHousehold(),
      planning:{source:'sample',primaryAccountId:'source',savingsAccountIds:[],confirmed:true},
      profile: {timeZone:'UTC',nextPayday:dueDate, name: 'Test household', essentialsCents: 50000, cushionCents: 25000, horizonDays: 20, goal: 'stability' },
      connection: { enabled: true, scenario: 'steady', provider: 'sandbox', consentedAt: old },
      accounts: [{ id: 'source', label: 'Simulated checking', kind: 'checking', availableCents: 250000, observedAt: old }],
      // Even malformed authority that contains an out-of-policy bill does not bypass final enforcement.
      mandate: { enabled: true, limitCents: 30000, billIds: ['one', 'portal', 'over', 'issued'], allowSavings: true, allowInvesting: true, allowFun: true },
      bills: [
        { ...base, id: 'one', label: 'Selected eligible bill' },
        { ...base, id: 'portal', label: 'Manual portal', provider: 'portal' },
        { ...base, id: 'over', label: 'Exceeds cap', amountCents: 35000 },
        { ...base, id: 'not-allowed', label: 'Unselected payee' },
        { ...base, id: 'issued', label: 'Already issued', status: 'issued' }
      ]
    };
    await db.prepare('INSERT INTO members(id,email,password_hash,password_salt,created_at) VALUES(?,?,?,?,?)')
      .bind('sample', 'sample@example.invalid', 'unused', 'unused', 0).run();
    await db.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)').bind('sample',JSON.stringify(state)).run();
    const env = { DB: db };
    const getState = async () => JSON.parse(await db.prepare('SELECT snapshot FROM households WHERE member_id=?')
      .bind('sample').first('snapshot'));
    assert.equal((await runScheduled(env)).completed, 1);
    let result = await getState();
    assert.equal(result.receipts.length,0);
    assert.equal(result.accounts[0].availableCents, 250000);
    assert.ok(result.accounts[0].observedAt > old);
    assert.equal(result.decision,null);
    // Bring the *schedule* forward; do not alter the customer ledger or balances.
    await db.prepare('UPDATE agent_schedule SET next_due_ms=0 WHERE member_id=?').bind('sample').run();
    assert.equal((await runScheduled(env)).completed, 1);
    result = await getState();
    assert.equal(result.accounts[0].availableCents, 250000);
    assert.equal(result.receipts.length, 0);
  } finally { db.close(); }
});
