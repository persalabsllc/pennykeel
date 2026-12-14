import { standingEligible } from './recurring.mjs';

// A bill is an occurrence. The amount and settlement flags belong to that occurrence alone.
const DAY_MS = 86400000;
export const BALANCE_MAX_AGE_MS = 15 * 60000;
const BILL_STATES = new Set(['open', 'scheduled', 'issued', 'submitted', 'paid']);
const PRIORITIES = new Set(['essential', 'normal']);
const GOALS = new Set(['stability', 'balanced', 'growth']);
export const emptyAllocation = () => ({ savingsCents: 0, investingCents: 0, funCents: 0, retainCents: 0 });
const money = n => Number.isSafeInteger(n) && n >= 0 && n <= 1e12;

function dayIndex(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN;
  const t = Date.parse(iso + 'T00:00:00Z');
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? t / DAY_MS : NaN;
}

function instant(text) {
  if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(text)) return NaN;
  return Date.parse(text);
}

function localDay(now, zone) {
  if (!Number.isFinite(now)) return NaN;
  try {
    const pieces = new Intl.DateTimeFormat('en-US', {
      timeZone: zone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(now);
    const fields = Object.fromEntries(pieces.map(p => [p.type, p.value]));
    return dayIndex(fields.year + '-' + fields.month + '-' + fields.day);
  } catch { return NaN; }
}

function isFresh(account, now) {
  const age = now - instant(account?.observedAt);
  return Number.isFinite(age) && age >= 0 && age <= BALANCE_MAX_AGE_MS;
}

function readyBill(b) {
  return b && typeof b.id === 'string' && b.id.length > 0 && b.id.length <= 128 &&
    money(b.amountCents) && Number.isFinite(dayIndex(b.dueDate)) && PRIORITIES.has(b.priority) &&
    BILL_STATES.has(b.status) && typeof b.reflected === 'boolean' && typeof b.verified === 'boolean';
}

function authorize(action, bill, state, nowISO) {
  const mandate = state.mandate;
  if (action.decision !== 'pay') return 'No payment proposed.';
  if (bill.provider !== 'sandbox') return 'Complete this payment with the biller. A payment connection is required.';
  if (mandate?.enabled !== true) return 'Enable a payment mandate to allow a sandbox payment.';
  if (mandate.billIds !== undefined && (!Array.isArray(mandate.billIds) || !mandate.billIds.includes(bill.id)) && !standingEligible(state,bill,nowISO)) return 'This bill is outside the payment mandate.';
  if (!money(mandate.limitCents) || bill.amountCents > mandate.limitCents) return 'This payment exceeds the authorized limit.';
  return '';
}

function classify(b, today, end) {
  const due = dayIndex(b.dueDate);
  const leadDays = Number.isInteger(b.leadDays) && b.leadDays >= 0 && b.leadDays <= 30 ? b.leadDays : 2;
  const started = b.status !== 'open';
  const settled = b.status === 'paid' && b.reflected;
  const inWindow = (due <= end || started) && !settled;
  let decision = 'hold', reason = '', candidate = false;
  if (settled) {
    decision = 'settled'; reason = 'The bill is paid and the debit is reflected in checking.';
  } else if (b.status === 'paid') {
    reason = 'The bill is paid. Keep the full amount until the debit appears in the available balance.';
  } else if (started) {
    reason = b.reflected ? 'A payment is in progress and checking reflects it. Wait for settlement.'
      : 'A payment is already in progress. Reserve the amount until checking reflects it.';
  } else if (b.reflected) {
    reason = 'Checking already shows a debit for this open bill. Reconcile the payment.';
  } else if (!inWindow) {
    reason = 'The bill falls after this planning period.';
  } else if (!b.verified || b.requiresReview) {
    reason = 'Verify the amount, due date and payment status before paying.';
  } else if (due - today > leadDays) {
    decision = 'reserve'; reason = 'Set aside the bill amount until its payment window opens.';
  } else if (b.amountCents === 0) {
    reason = 'There is no payment due on this occurrence.';
  } else {
    candidate = true; decision = 'reserve'; reason = 'Hold the amount until funding has been evaluated.';
  }
  const reserved = inWindow && !b.reflected ? b.amountCents : 0;
  return { bill: b, candidate, inWindow, reserved, started, action: {
    billId: b.id, amountCents: b.amountCents, decision, reason, executionEligible: false, executionReason: ''
  } };
}

// Both planning paths use the same payment priority. Rows contain only the
// protected window and outstanding payments, with reflected amounts removed.
// In a shortfall the entire urgent set must fit, regardless of display order.
export function fundedPaymentIds(rows, cashAfterEssentials) {
  const candidates = rows.filter(row => row.decision === 'pay');
  const total = rows.reduce((sum, row) => sum + row.reservedCents, 0);
  if (total <= cashAfterEssentials) return new Set(candidates.map(row => row.billId));
  const urgent = candidates.filter(row => row.priority === 'essential');
  if (!urgent.length) return new Set();
  const lastDue = urgent.reduce((date, row) => row.dueDate > date ? row.dueDate : date, '');
  const protectedCents = rows.reduce((sum, row) => {
    const canDefer = row.priority === 'normal' && row.dueDate > lastDue &&
      !row.inFlight && row.decision !== 'verify';
    return sum + (canDefer ? 0 : row.reservedCents);
  }, 0);
  return protectedCents <= cashAfterEssentials ? new Set(urgent.map(row => row.billId)) : new Set();
}

function suggestAllocation(cash, profile, mandate, savingsBalance) {
  const split = emptyAllocation();
  let remaining = cash;
  const goal = profile.goal;
  const horizon = profile.horizonDays;
  const essentialDaily = Math.ceil(profile.essentialsCents / horizon);
  // A period of cash expenses provides a household-specific target. Living costs
  // and the checking floor were already removed before calling this function.
  const savingsTarget = profile.cushionCents + profile.essentialsCents * (goal === 'stability' ? 3 : goal === 'growth' ? 1 : 2);
  const savingsGap = Math.max(0, savingsTarget - savingsBalance);
  if (mandate?.allowSavings !== false) {
    split.savingsCents = Math.min(remaining, savingsGap);
    remaining -= split.savingsCents;
  }
  if (mandate?.allowFun !== false) {
    const funDays = goal === 'stability' ? 1 : goal === 'growth' ? 2 : 3;
    split.funCents = Math.min(remaining, funDays * essentialDaily);
    remaining -= split.funCents;
  }
  if (mandate?.allowInvesting !== false && savingsBalance + split.savingsCents >= savingsTarget && goal !== 'stability') {
    const extraDays = goal === 'growth' ? 1 : 3;
    split.investingCents = Math.max(0, remaining - extraDays * essentialDaily);
    remaining -= split.investingCents;
  }
  split.retainCents = remaining;
  return split;
}

export function calculate(state = {}, nowISO = new Date().toISOString()) {
  const now = instant(nowISO);
  const p = state?.profile ?? {};
  const today = localDay(now, p.timeZone);
  const rows = Array.isArray(state?.bills) ? state.bills : null;
  const accounts = Array.isArray(state?.accounts) ? state.accounts : [];
  const sources = accounts.filter(a => a?.kind === 'checking');
  const source = sources.length === 1 ? sources[0] : null;
  const available = Number.isSafeInteger(source?.availableCents) && Math.abs(source.availableCents) <= 1e12
    ? source.availableCents : null;
  const earmarked = state?.funEarmarkedCents ?? 0;
  const result = { status: 'hold', summary: '', engine: 'policy', actions: [], allocation: emptyAllocation(),
    discretionaryCents: 0, shortfallCents: 0, committedCents: 0, availableCents: available,
    observedAt: source?.observedAt || null, checkedAt: nowISO,
    funEarmarkedCents: money(earmarked) ? earmarked : null, issues: [] };
  const issue = message => result.issues.push(message);
  if (!money(earmarked)) issue('Reconcile the existing fun-money earmark before allocating checking.');
  if (sources.length !== 1) issue('Connect one primary checking account.');
  if (source && (available === null || !isFresh(source, now))) issue('Refresh the available checking balance before making a payment decision.');
  if (!money(p.essentialsCents) || !money(p.cushionCents) || !Number.isInteger(p.horizonDays) ||
    p.horizonDays < 1 || p.horizonDays > 366 || !GOALS.has(p.goal)) issue('Complete spending needs, cushion, planning period and goal.');
  if (!Number.isFinite(today)) issue('Verify the planning clock and account time zone.');
  if (!rows || rows.length > 1000 || !rows.every(readyBill) || new Set(rows?.map(b => b?.id)).size !== rows?.length) {
    issue('Verify the bill list. Each payment needs one occurrence identifier, amount, due date and status.');
    result.summary = result.issues.join(' ');
    return result;
  }
  const end = today + (p.horizonDays || 0);
  const classified = rows.map(b => classify(b, today, end));
  if (classified.some(e => e.inWindow && e.bill.status === 'open' && e.bill.reflected)) {
    issue('Reconcile the open bill already reflected in checking.');
  }
  result.actions = classified.map(e => e.action);
  result.committedCents = classified.reduce((total, e) => total + e.reserved, 0);
  if (result.issues.length) {
    result.summary = result.issues.join(' ');
    return result;
  }
  const protectedCash = p.essentialsCents + p.cushionCents + earmarked;
  const afterReserves = available - protectedCash - result.committedCents;
  result.shortfallCents = Math.max(0, -afterReserves);
  const fundedIds = fundedPaymentIds(classified.map(({bill, candidate, started, reserved}) => ({
    billId: bill.id, dueDate: bill.dueDate, priority: bill.priority, inFlight: started, reservedCents: reserved,
    decision: candidate ? 'pay' : !bill.verified || bill.requiresReview ? 'verify' : 'wait'
  })), available - protectedCash);
  for (const e of classified) {
    if (e.candidate) {
      const funded = fundedIds.has(e.bill.id);
      e.action.decision = funded ? 'pay' : 'hold';
      e.action.reason = funded ? (afterReserves >= 0
        ? 'This verified bill is in its payment window. Cash covers other obligations, expenses and the cushion.'
        : 'This essential payment is funded after protecting active payments and competing essential bills.')
        : 'Paying now would use money needed for other commitments or the checking cushion.';
    }
    e.action.executionReason = authorize(e.action, e.bill, state, nowISO);
    e.action.executionEligible = e.action.decision === 'pay' && !e.action.executionReason;
  }
  if (result.shortfallCents > 0) {
    result.status = 'shortfall';
    result.summary = 'Cash falls short over the planning period. Protect essentials and defer lower-priority payments.';
    return result;
  }
  if (classified.some(e => e.inWindow && e.bill.amountCents > 0)) {
    const paying = fundedIds.size > 0;
    result.status = paying ? 'pay_bills' : 'reserve';
    result.summary = paying ? 'Pay the funded bills in their payment windows. Keep discretionary transfers on hold until settlement.'
      : 'Keep cash reserved while payments are outstanding or upcoming.';
    return result;
  }
  result.status = afterReserves > 0 ? 'surplus' : 'covered';
  result.discretionaryCents = afterReserves;
  const savings = accounts.filter(a => a?.kind === 'savings');
  const savingsKnown = savings.length > 0 && savings.every(a => money(a.availableCents) && isFresh(a, now));
  result.allocation = suggestAllocation(afterReserves, p, state.mandate, savingsKnown
    ? savings.reduce((sum, a) => sum + a.availableCents, 0) : 0);
  result.summary = afterReserves > 0
    ? 'Bills are settled for this period. Divide the verified surplus using the savings gap, spending needs and household goal.'
    : 'Bills are settled. Remaining checking funds cover essentials and the cushion.';
  return result;
}
