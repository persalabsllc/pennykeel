import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../local/database.mjs';
import { handleCredit, refreshCreditMonitors, reconcileCreditSnapshot, creditPlanContext } from '../src/credit.mjs';

const day = 86_400_000;
const consent = { mode: 'demo', consent: true, alertsEnabled: true };

async function setup(t) {
  const env = { DB: openDatabase(':memory:') };
  t.after(() => env.DB.close());
  for (const id of ['alice', 'ben']) {
    await env.DB.prepare('INSERT INTO members VALUES (?, ?, ?, ?, ?)')
      .bind(id, id + '@example.test', 'salt', 'hash', 0).run();
  }
  const invoke = async (memberId, action, body) => {
    const options = body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    };
    const response = await handleCredit(new Request('https://local.test/api/credit/' + action, options), env, memberId);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    return response.json();
  };
  return { env, invoke };
}

test('credit enrollment requires affirmative fictional consent, isolates members and supports revocation', async (t) => {
  const { env, invoke } = await setup(t);
  const off = await invoke('alice', 'status');
  assert.equal(off.connected, false);
  await assert.rejects(invoke('alice', 'enroll', { ...consent, consent: false }), { code: 400 });
  await assert.rejects(invoke('alice', 'enroll', { ...consent, mode: 'live' }), { code: 400 });
  await assert.rejects(invoke('alice', 'refresh', {}), { code: 409 });

  const initial = await invoke('alice', 'enroll', consent);
  assert.equal(initial.mode, 'demo');
  assert.equal(initial.liveAvailable, false);
  assert.equal(initial.accounts.length, 3);
  assert.match(initial.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(initial.alerts, []);
  const flags = initial.flags;
  assert.deepEqual(flags.map(f => [f.type, f.status, f.amountCents]), [['collection', 'needs_verification', null]]);
  assert.deepEqual(await invoke('alice', 'enroll', consent), initial);
  assert.deepEqual(await invoke('ben', 'status'), off);
  await assert.rejects(invoke('ben', 'verify', { accountId: flags[0].accountId, disputed: true }), { code: 409 });

  await invoke('alice', 'demo-update', {});
  const afterRevocation = await invoke('alice', 'disconnect', {});
  assert.deepEqual(afterRevocation, off);
  assert.equal(await env.DB.prepare('SELECT COUNT(*) FROM credit_monitors').first('COUNT(*)'), 0);
  assert.deepEqual(await invoke('alice', 'disconnect', {}), off);
  assert.deepEqual((await invoke('alice', 'enroll', consent)).alerts, []);
});

test('changes to account standing create opt-in alerts once and past-due balances never become an amount due', async t => {
  const { invoke } = await setup(t);
  await invoke('alice', 'enroll', consent);
  const report = await invoke('alice', 'demo-update', {});
  assert.deepEqual(report.alerts.map(a => a.kind).sort(), ['new_collection', 'past_due']);
  const changes = new Map(report.flags.map(f => [f.accountId, f]));
  assert.equal(changes.get('sample-education').amountCents, null);
  assert.equal(changes.get('sample-education').status, 'reported_past_due');
  assert.equal(changes.get('sample-new-collection').amountCents, null);
  for (const action of ['refresh', 'demo-update']) {
    assert.deepEqual((await invoke('alice', action, {})).alerts, report.alerts);
  }

  await invoke('ben', 'enroll', consent);
  await invoke('ben', 'alerts', { enabled: false });
  const quiet = await invoke('ben', 'demo-update', {});
  assert.deepEqual(quiet.alerts, []);
  assert.equal(quiet.flags.length, report.flags.length);
  await invoke('ben', 'alerts', { enabled: true });
  assert.deepEqual((await invoke('ben', 'refresh', {})).alerts, []);
});

test('collections require current positive payoff and collector verification, and a dispute suppresses the amount', async t => {
  const { env, invoke } = await setup(t);
  const initial = await invoke('alice', 'enroll', consent);
  const accountId = initial.flags[0].accountId;
  const verified = { accountId, verifiedCreditor: true, verifiedBalanceCents: 16_000, disputed: false };
  for (const patch of [{ verifiedCreditor: false }, { verifiedBalanceCents: -1 }, { disputed: null }]) {
    await assert.rejects(invoke('alice', 'verify', { ...verified, ...patch }), { code: 400 });
  }
  await assert.rejects(invoke('alice', 'verify', { ...verified, accountId: 'sample-card' }), { code: 404 });
  const approved = await invoke('alice', 'verify', verified);
  assert.equal(approved.flags[0].status, 'verified');
  assert.equal(approved.flags[0].amountCents, 16_000);
  const expired = await creditPlanContext(env, 'alice', new Date(Date.now() + 31 * day).toISOString());
  assert.equal(expired.flags[0].status, 'needs_verification');
  assert.equal(expired.flags[0].amountCents, null);
  assert.equal((await invoke('alice', 'verify', { accountId, disputed: true })).flags[0].status, 'disputed');
  const refreshed = await invoke('alice', 'demo-update', {});
  const disputed = refreshed.flags.find(f => f.accountId === accountId);
  assert.deepEqual([disputed.status, disputed.amountCents], ['disputed', null]);
  assert.deepEqual((await creditPlanContext(env, 'ben')).flags, []);
});

test('scheduled refresh obtains a later fictional report and can run without a bank connection', async t => {
  const { env, invoke } = await setup(t);
  await invoke('alice', 'enroll', consent);
  await invoke('ben', 'enroll', consent);
  await invoke('ben', 'disconnect', {});
  const nextMonth = new Date(Date.now() + 31 * day).toISOString();
  assert.deepEqual(await refreshCreditMonitors(env, nextMonth), { refreshed: 1, failed: 0 });
  const report = await invoke('alice', 'status');
  assert.deepEqual(report.alerts.map(a => a.kind).sort(), ['new_collection', 'past_due']);
  assert.deepEqual(await refreshCreditMonitors(env, nextMonth), { refreshed: 0, failed: 0 });
  assert.equal((await invoke('ben', 'status')).connected, false);
});

test('provider projection binds tenant and enrollment, strips raw fields, and ignores duplicates and stale versions', () => {
  const binding = { memberId: 'alice', enrollmentId: 'alice-1' };
  const now = '2026-12-12T18:00:00.000Z';
  const clean = { reportId: null, reportTime: null, asOf: null, accounts: [], checks: {}, alerts: [] };
  const line = {
    id: 'first', label: 'Example collection', type: 'collection', status: 'collection',
    reportedOn: '2026-12-10', balanceCents: 20_000, rawAccountNumber: 'redacted-fixture',
  };
  const incoming = {
    ...binding, id: 'report-1', asOf: '2026-12-10', issuedAt: '2026-12-10T01:00:00Z',
    accounts: [line], rawReport: 'redacted-fixture',
  };
  const apply = (p, report) => reconcileCreditSnapshot(p, report, binding, true, now);
  for (const patch of [
    { memberId: 'ben' }, { enrollmentId: 'old-enrollment' }, { accounts: [line, line] },
    { issuedAt: '2027-01-01T00:00:00Z' }, { asOf: '2026-12-13' },
  ]) assert.throws(() => apply(clean, { ...incoming, ...patch }), { code: 502 });
  const first = apply(clean, incoming);
  assert.ok(!JSON.stringify(first).includes('redacted-fixture'));
  first.checks.first = { status: 'verified', amountCents: 20_000, reportedBalance: 20_000, at: now };
  assert.strictEqual(apply(first, incoming), first);
  assert.strictEqual(apply(first, { ...incoming, id: 'late-delivery', asOf: '2026-12-08', issuedAt: '2026-12-08T01:00:00Z', accounts: [{ ...line, reportedOn: '2026-12-08' }] }), first);
  const second = apply(first, {
    ...incoming, id: 'report-2', issuedAt: '2026-12-11T00:00:00Z', accounts: [{ ...line, balanceCents: 18_000 }],
  });
  assert.deepEqual(second.checks, {});
  assert.deepEqual(second.alerts, []);
});

test('concurrent report updates keep a single alert history and let the losing request retry', async t => {
  const { invoke } = await setup(t);
  await invoke('alice', 'enroll', consent);
  const attempts = await Promise.allSettled([
    invoke('alice', 'demo-update', {}), invoke('alice', 'demo-update', {}),
  ]);
  assert.ok(attempts.some(x => x.status === 'fulfilled'));
  for (const attempt of attempts) {
    if (attempt.status === 'rejected') assert.equal(attempt.reason.code, 409);
  }
  assert.equal((await invoke('alice', 'refresh', {})).alerts.length, 2);
});

test('a customer-marked payment pauses collection suggestions through report lag and requires explicit reopening', async t => {
  const { invoke } = await setup(t);
  const start = await invoke('alice', 'enroll', consent);
  const accountId = start.flags[0].accountId;
  const verify = { accountId, verifiedCreditor: true, verifiedBalanceCents: 18_000, disputed: false };
  await assert.rejects(invoke('alice', 'payment-sent', { accountId }), { code: 409 });
  const verified = (await invoke('alice', 'verify', verify)).flags[0];
  assert.match(verified.verifiedAt, /^.{10}T/);
  await assert.rejects(invoke('alice', 'payment-sent', { accountId, sentAmountCents: -1 }), { code: 400 });
  const sent = (await invoke('alice', 'payment-sent', { accountId, sentAmountCents: 5_000 })).flags[0];
  assert.equal(sent.sentAmountCents, 5_000);
  assert.match(sent.sentAt, /^.{10}T/);
  assert.equal(sent.status, 'payment_sent');
  assert.equal(sent.amountCents, null);
  assert.equal((await invoke('alice', 'payment-sent', { accountId })).flags[0].status, 'payment_sent');
  const updated = await invoke('alice', 'demo-update', {});
  const stillSent = updated.flags.find(f => f.accountId === accountId);
  assert.deepEqual([stillSent.status, stillSent.sentAt, stillSent.sentAmountCents], ['payment_sent', sent.sentAt, 5_000]);
  const afterDispute = (await invoke('alice', 'verify', { accountId, disputed: true })).flags.find(f => f.accountId === accountId);
  assert.equal(afterDispute.disputed, true);
  assert.equal(afterDispute.sentAmountCents, 5_000);
  await assert.rejects(invoke('alice', 'verify', verify), { code: 409 });
  const reopened = await invoke('alice', 'verify', { ...verify, paymentDidNotSettle: true });
  assert.equal(reopened.flags.find(f => f.accountId === accountId).status, 'verified');
});

test('legacy sent markers without amounts do not borrow the reported balance for cash planning', async t => {
  const { invoke, env } = await setup(t);
  const { flags } = await invoke('alice', 'enroll', consent);
  const accountId = flags[0].accountId;
  const stored = await env.DB.prepare('SELECT projection FROM credit_monitors WHERE member_id=?').bind('alice').first();
  const projection = JSON.parse(stored.projection);
  projection.checks[accountId] = { status: 'payment_sent', at: '2026-12-12T00:00:00.000Z' };
  await env.DB.prepare('UPDATE credit_monitors SET projection=? WHERE member_id=?')
    .bind(JSON.stringify(projection), 'alice').run();
  const context = await creditPlanContext(env, 'alice');
  assert.deepEqual(
    [context.flags[0].status, context.flags[0].sentAmountCents, context.flags[0].amountCents, context.flags[0].sentAt],
    ['payment_sent', null, null, projection.checks[accountId].at],
  );
});

test('removal of a trade line alone does not release an in-flight cash reservation', async t => {
  const { invoke, env } = await setup(t);
  const { flags } = await invoke('alice', 'enroll', consent);
  const accountId = flags[0].accountId;
  await invoke('alice', 'verify', { accountId, verifiedCreditor: true, verifiedBalanceCents: 18_000, disputed: false });
  await invoke('alice', 'payment-sent', { accountId, sentAmountCents: 12_000 });
  const row = await env.DB.prepare('SELECT * FROM credit_monitors WHERE member_id=?').bind('alice').first();
  const binding = { memberId: 'alice', enrollmentId: row.enrollment_id };
  const now = new Date().toISOString();
  const next = { ...binding, id: 'collection-removed', asOf: now.slice(0, 10), issuedAt: now, accounts: [] };
  const projected = reconcileCreditSnapshot(JSON.parse(row.projection), next, binding, true, now);
  await env.DB.prepare('UPDATE credit_monitors SET projection=? WHERE member_id=?')
    .bind(JSON.stringify(projected), 'alice').run();
  const account = (await creditPlanContext(env, 'alice')).flags[0];
  assert.deepEqual([account.label, account.status, account.sentAmountCents], [flags[0].label, 'payment_sent', 12_000]);
});
