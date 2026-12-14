import {processPracticeSchedules} from './autopay.mjs';
import {refreshCreditMonitors} from './credit.mjs';
import {expireAbandonedDemos} from './store.mjs';

const BATCH_SIZE = 8;
const CONCURRENCY = 2;
const MINUTE = 60_000;
const LEASE_MS = 10 * MINUTE;
const REGULAR_INTERVAL = 6 * 60 * MINUTE;

async function processHousehold(db, row, execute, env, clock) {
  const now = clock();
  const leaseId = crypto.randomUUID();
  // An expired lease is recoverable. A second tick cannot acquire a current lease.
  const claimed = await db.prepare(
    'UPDATE agent_schedule SET lease_id = ?, next_due_ms = ? WHERE member_id = ? AND next_due_ms <= ?'
  ).bind(leaseId, now + LEASE_MS, row.member_id, now).run();
  if (!claimed.meta.changes) return 'skipped';

  let outcome;
  try {
    const completed = await execute(env, row.member_id, { automatic: true });
    outcome = completed == null ? 'skipped' : 'completed';
  } catch {
    // No financial inputs or customer identifiers are included in cron logs.
    outcome = 'failed';
  }
  const failures = outcome === 'failed' ? Math.min(row.failures + 1, 8) : 0;
  const delay = failures ? Math.min(REGULAR_INTERVAL, 5 * MINUTE * 2 ** (failures - 1)) : REGULAR_INTERVAL;
  // Revocation deletes the row. A new grant gets a new lease, so neither an old result nor a late retry
  // can delay the next grant's decision.
  await db.prepare(
    'UPDATE agent_schedule SET next_due_ms = ?, failures = ?, lease_id = NULL WHERE member_id = ? AND lease_id = ?'
  ).bind(clock() + delay, failures, row.member_id, leaseId).run();
  return outcome;
}

/**
 * Called by the Worker cron handler and standalone pilot server. The shared executor rechecks
 * read consent and recomputes a cash-flow plan from the latest available data.
 * Trigger this function on a short interval; eligible individual households are revisited every six hours.
 */
export async function runScheduled(env, options = {}) {
  const clock = options.clock ?? Date.now;
  const db = env.DB;
  let pilotFailure=false;
  if(env.PENNYKEEL_LIVE_MEMBER_ID||env.PENNYKEEL_LIVE_KEY) {
    try {
      const {privateTick}=await import('./pilot.mjs');
      await privateTick(env,new Date(clock()).toISOString(),options.runTenant??(await import('./api.mjs')).runForTenant);
    } catch { pilotFailure=true; }
  }
  let cleanupFailure=false;
  try { await (options.expireDemos ?? expireAbandonedDemos)(env,clock()); }
  catch { cleanupFailure=true; }
  await (options.refreshCredit ?? refreshCreditMonitors)(env,new Date(clock()).toISOString());
  const { results } = await db.prepare(
    `SELECT s.member_id, s.failures FROM agent_schedule s JOIN households h ON h.member_id=s.member_id
     WHERE s.next_due_ms <= ?
     ORDER BY CASE WHEN json_extract(h.snapshot,'$.reviewUntil') >= ? THEN 0 ELSE 1 END,
              s.next_due_ms, s.member_id LIMIT ?`
  ).bind(clock(), new Date(clock()-86400000).toISOString().slice(0,10), BATCH_SIZE).all();
  // The practice ledger has its own due dates and never drives a bank review.
  await processPracticeSchedules(env,new Date(clock()).toISOString()).catch(()=>{});
  const counters = { selected: results.length, completed: 0, skipped: 0, failed: 0 };
  if(pilotFailure) counters.failed++;
  if(cleanupFailure) counters.failed++;
  if (!results.length) return counters;
  const execute = options.runTenant ?? (await import('./api.mjs')).runForTenant;
  for (let i = 0; i < results.length; i += CONCURRENCY) {
    const outcomes = await Promise.all(results.slice(i, i + CONCURRENCY)
      .map(row => processHousehold(db, row, execute, env, clock)));
    for (const outcome of outcomes) counters[outcome]++;
  }
  return counters;
}
