// Plaid's amount convention is positive for money leaving an account.
const DAY = 86_400_000;
const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const categoryOf = tx => normalize(tx.category);
const datePart = value => String(value ?? '').slice(0, 10);
const dayNumber = date => Date.parse(date + 'T00:00:00Z') / DAY;
const monthIndex = date => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const timeOrder = (left, right) => left.date.localeCompare(right.date) || left.id.localeCompare(right.id);

function validDay(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const timestamp = dayNumber(day) * DAY;
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().startsWith(day);
}

function calendarDay(index, day) {
  const year = Math.floor(index / 12);
  const month = index % 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, last))).toISOString().slice(0, 10);
}

// Canonical rows must already be scoped to a single household and currency.
export function cleanTransactions(transactions = [], nowISO = new Date().toISOString()) {
  const today = datePart(nowISO);
  if (!validDay(today)) return [];
  const unique = new Map();
  const superseded = new Set();
  for (const tx of transactions) {
    if (!tx || typeof tx.id !== 'string' || !tx.id || typeof tx.merchant !== 'string' ||
        typeof tx.accountId !== 'string' || !tx.accountId || !validDay(tx.date) || tx.date > today ||
        !Number.isSafeInteger(tx.amountCents) || tx.amountCents === 0 || typeof tx.pending !== 'boolean') continue;
    unique.set(tx.id, tx);
    if (!tx.pending && tx.pendingTransactionId) superseded.add(tx.pendingTransactionId);
  }
  return [...unique.values()].filter(tx => !superseded.has(tx.id)).sort(timeOrder);
}

const transfer = tx => tx.transfer === true || /^transfer (in|out)( |$)/.test(categoryOf(tx));
const isReturn = tx => /\b(return(?:ed)?|refund(?:ed)?|reversal|reversed|charge ?back)\b/.test(categoryOf(tx) + ' ' + normalize(tx.merchant));
const reference = tx => tx.reversalOf || tx.refundedTransactionId || null;

function creditMerchant(tx) {
  const name = normalize(tx.merchant);
  if (!isReturn(tx)) return name;
  return name.replace(/^(?:ach |card )?(?:payment )?(?:return(?:ed)?|refund(?:ed)?|reversal|reversed|charge ?back)(?: payment| debit)? +/, '')
    .replace(/ +(?:payment )?(?:return(?:ed)?|refund(?:ed)?|reversal|reversed|charge ?back)$/, '');
}


function samePayee(tx, bill) {
  if (bill.bankAccountId && tx.accountId !== bill.bankAccountId) return false;
  const name = normalize(tx.merchant);
  return !!name && [bill.bankMerchant, bill.label].some(alias => normalize(alias) === name);
}

function rowFor(bill) {
  return {billId: bill.id, label: bill.label, expectedCents: bill.amountCents, postedCents: 0,
    pendingCents: 0, remainingCents: bill.amountCents, status: 'open', creditorConfirmed: false,
    matches: [], reviewIds: [], assignedIds: []};
}

function review(rows, tx) {
  for (const row of rows) {
    if (!row.reviewIds.includes(tx.id)) row.reviewIds.push(tx.id);
  }
}

function finishRow(row) {
  const posted = row.matches.filter(tx => !tx.pending);
  const returned = posted.some(tx => tx.amountCents < 0);
  row.postedCents = Math.max(0, posted.reduce((sum, tx) => sum + tx.amountCents, 0));
  row.pendingCents = row.matches.filter(tx => tx.pending && tx.amountCents > 0)
    .reduce((sum, tx) => sum + tx.amountCents, 0);
  row.remainingCents = Math.max(0, row.expectedCents - row.postedCents);
  if (row.reviewIds.length || row.staleAssignment) row.status = 'review';
  else if (row.remainingCents === 0 && row.expectedCents > 0) row.status = 'matched';
  else if (returned) row.status = 'returned';
  else if (row.postedCents) row.status = 'partial';
  else if (row.pendingCents) row.status = 'pending';
  return row;
}

export function matchBills(bills, transactions, overrides = {}, nowISO = new Date().toISOString()) {
  const data = cleanTransactions(transactions, nowISO).filter(tx => !transfer(tx));
  const rows = bills.map(rowFor);
  const byBill = new Map(rows.map(row => [row.billId, row]));
  const byDebit = new Map();
  const byId = new Map(data.map(tx => [tx.id, tx]));
  const override = id => overrides instanceof Map ? overrides.get(id) :
    Object.hasOwn(overrides || {}, id) ? overrides[id] : undefined;

  // A choice resolves ambiguity among eligible rows. It cannot override a
  // later change of payee, account or date. Keep stale links undoable.
  for (const tx of data) {
    const assigned = byBill.get(override(tx.id));
    if (assigned) assigned.assignedIds.push(tx.id);
  }
  for (const tx of data.filter(tx => tx.amountCents > 0)) {
    const assigned = override(tx.id);
    const possible = bills.filter(bill => {
      if (!Number.isSafeInteger(bill.amountCents) || bill.amountCents <= 0 || !validDay(bill.dueDate)) return false;
      if (bill.bankAccountId && tx.accountId !== bill.bankAccountId) return false;
      if (assigned !== undefined && assigned !== bill.id) return false;
      const gap = dayNumber(tx.date) - dayNumber(bill.dueDate);
      return samePayee(tx, bill) && gap >= -10 && gap <= 15;
    }).map(bill => byBill.get(bill.id));
    if (possible.length !== 1 || (assigned === undefined && tx.amountCents > possible[0].expectedCents)) {
      review(possible, tx);
      continue;
    }
    const row = possible[0];
    row.matches.push(tx);
    byDebit.set(tx.id, row);
  }

  for (const tx of data.filter(tx => tx.amountCents < 0 && !tx.pending)) {
    const original = reference(tx);
    const assigned = override(tx.id);
    const creditAmount = -tx.amountCents;
    const eligible = [...byDebit.keys()].filter(id => {
      const debit = byId.get(id);
      if (debit.pending || debit.accountId !== tx.accountId || debit.date > tx.date) return false;
      if (original) return id === original;
      if (assigned !== undefined && byDebit.get(id).billId !== assigned) return false;
      return normalize(debit.merchant) === creditMerchant(tx) && dayNumber(tx.date) - dayNumber(debit.date) <= 60;
    });
    const candidateRows = [...new Set(eligible.map(id => byDebit.get(id)))];
    if (!candidateRows.length) continue;
    const knownReturn = original || isReturn(tx) || assigned !== undefined;
    const exact = eligible.filter(id => byId.get(id).amountCents === creditAmount);
    const attributable = original || assigned !== undefined ? candidateRows : [...new Set(exact.map(id => byDebit.get(id)))];
    if (knownReturn && attributable.length === 1 && (original || assigned !== undefined || exact.length === 1)) {
      const row = attributable[0];
      const debited = row.matches.filter(t => !t.pending).reduce((sum, t) => sum + t.amountCents, 0);
      if (debited >= creditAmount) row.matches.push(tx);
      else review([row], tx);
    } else {
      review(candidateRows, tx);
    }
  }

  // Multiple debits might be independent purchases or a duplicate payment. Keep the full bill
  // reserved until they are reviewed, unless a user explicitly assigned the overlapping payments.
  for (const row of rows) {
    const debits = row.matches.filter(tx => tx.amountCents > 0 && !tx.pending);
    const posted = row.matches.filter(tx => !tx.pending).reduce((sum, tx) => sum + tx.amountCents, 0);
    if (posted > row.expectedCents && debits.length > 1) {
      for (const tx of debits.filter(tx => override(tx.id) !== row.billId)) {
        review([row], tx);
        row.matches = row.matches.filter(other => other.id !== tx.id);
      }
    }
    if (row.assignedIds.some(id => !row.matches.some(tx => tx.id === id))) row.staleAssignment = true;
    finishRow(row);
    // A potentially returned or misattributed debit needs verification before freeing cash.
    if (row.status === 'review') row.remainingCents = row.expectedCents;
  }
  return rows;
}

const BILL_CATEGORIES = /^(rent|utilities|loan|insurance|subscription|memberships|mortgage|telecom|bank fees|bills|credit card payment)( |$)/;
const SHOPPING = /\b(food|restaurants?|grocer(?:y|ies)?|merchandise|shopping|gas station|fuel|retail|entertainment|travel|transportation)\b/;
function subscriptionSignal(tx) {
  const category = categoryOf(tx);
  if (/^(rent|utilities|loan|insurance|mortgage|telecom|bank fees|credit card|income|transfer|food|groceries|shopping|general merchandise|transportation)\b/.test(category)) return false;
  // Recurrence alone is insufficient. Favor direct category signals and unambiguous service names.
  return /\b(subscriptions?|memberships?|streaming|gyms?|fitness centers?)\b/.test(category) ||
    /^(netflix|spotify|hulu|disney plus|youtube premium|apple music|planet fitness)( com| premium)?$|\b(subscription|membership|gym)$/.test(normalize(tx.merchant));
}

function median(values) {
  const ordered = [...values].sort((a,b) => a-b);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 ? ordered[middle] : Math.round((ordered[middle - 1] + ordered[middle]) / 2);
}

export function recurringCandidates(transactions, nowISO) {
  return recurringActivity(transactions, nowISO, false).candidates;
}

// The spending view includes possible subscriptions in categories excluded from bill suggestions.
export function monthlyPatterns(transactions, nowISO) {
  return recurringActivity(transactions, nowISO).patterns;
}

export function recurringActivity(transactions, nowISO = new Date().toISOString(), includePatterns = true) {
  const today = datePart(nowISO);
  const groups = new Map();
  const refunded = new Set();
  const latestRefund = new Map();
  const groupKey = (tx, merchant) => 'recur:' + encodeURIComponent(tx.accountId) + ':' + encodeURIComponent(merchant);
  for (const tx of cleanTransactions(transactions, nowISO)) {
    if (transfer(tx) || tx.pending) continue;
    // Preserve existing bill suggestions while withholding refunded charges from subscription estimates.
    if (includePatterns && tx.amountCents < 0) {
      if (reference(tx)) refunded.add(reference(tx));
      if (isReturn(tx)) latestRefund.set(groupKey(tx, creditMerchant(tx)), tx.date);
    }
    const merchant = normalize(tx.merchant);
    if (!merchant) continue;
    const id = groupKey(tx, merchant);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(tx);
  }
  const candidates = [], patterns = [];
  for (const [id, observations] of groups) {
    const last = observations.at(-1);
    if (dayNumber(today) - dayNumber(last.date) > 45) continue;
    const byMonth = new Map();
    for (const tx of observations) {
      const month = monthIndex(tx.date);
      if (!byMonth.has(month)) byMonth.set(month, []);
      byMonth.get(month).push(tx);
    }
    const streak = [];
    for (let month = monthIndex(last.date); byMonth.get(month)?.length === 1; month--) {
      const tx = byMonth.get(month)[0];
      if (tx.amountCents <= 0 || isReturn(tx)) break;
      streak.push(tx);
    }
    if (streak.length < 3) continue;
    const sample = streak.slice(0, 6);
    const anchor = median(sample.map(tx => Number(tx.date.slice(8))));
    const amount = median(sample.map(tx => tx.amountCents));
    const category = categoryOf(last);
    const subscription = includePatterns && sample.every(tx =>
      subscriptionSignal(tx) && Math.abs(tx.amountCents - amount) <= Math.max(1, amount * 0.05));
    const candidate = BILL_CATEGORIES.test(category) || !SHOPPING.test(category);
    if (!subscription && !candidate) continue;
    const maxVariation = BILL_CATEGORIES.test(category) ? 0.35 : 0.05;
    if (sample.some(tx => Math.abs(dayNumber(tx.date) - dayNumber(calendarDay(monthIndex(tx.date), anchor))) > 4 ||
        Math.abs(tx.amountCents - amount) > Math.max(1, amount * maxVariation))) continue;
    const entry = {id, merchant: last.merchant, accountId: last.accountId, amountCents: amount,
      lastDate: last.date, predictedDate: calendarDay(monthIndex(last.date) + 1, anchor), frequency: 'monthly', count: streak.length};
    if (candidate) candidates.push(entry);
    if (!includePatterns || latestRefund.get(id) >= streak.at(-1).date || streak.some(tx => refunded.has(tx.id))) continue;
    patterns.push({...entry, kind: subscription ? 'subscription' : 'other', lastAmountCents: last.amountCents,
      transactionIds: streak.map(tx => tx.id).reverse()});
  }
  const order = (a,b) => a.predictedDate.localeCompare(b.predictedDate) || a.id.localeCompare(b.id);
  return {candidates:candidates.sort(order), patterns:patterns.sort(order)};
}

// Share credit attribution between Spending and the discretionary budget.
// A generic credit, ambiguous merchant/amount pair or over-refund never
// restores a spending allowance. Explicit references remain account-scoped.
export function postedSpending(transactions, nowISO) {
  const data = cleanTransactions(transactions, nowISO).filter(tx => !transfer(tx) && !tx.pending);
  // The feed has dates, not times. Match a same-day refund even when the
  // bank's ID for the credit sorts before the corresponding debit.
  data.sort((a,b) => a.date.localeCompare(b.date) || Number(a.amountCents < 0) - Number(b.amountCents < 0));
  const buyers=new Map(), candidates=new Map(), refunds=new Map();
  for(const tx of data) {
    const merchant=tx.amountCents>0 ? normalize(tx.merchant) : creditMerchant(tx);
    const key=JSON.stringify([tx.accountId,merchant,Math.abs(tx.amountCents)]);
    if(tx.amountCents>0) {
      const entry={tx,remaining:tx.amountCents};
      buyers.set(tx.id,entry);
      candidates.set(key,candidates.has(key)?null:entry);
    } else if(reference(tx) || isReturn(tx)) {
      const original=reference(tx)?buyers.get(reference(tx)):merchant && candidates.get(key);
      if(!original || original.tx.accountId!==tx.accountId || original.remaining < -tx.amountCents) continue;
      original.remaining+=tx.amountCents;
      refunds.set(tx.id,original.tx);
    }
  }
  return {data,refunds};
}

export function spendSummary(transactions, nowISO = new Date().toISOString()) {
  const today = datePart(nowISO);
  const {data,refunds}=postedSpending(transactions,nowISO);
  if (!validDay(today)) throw new RangeError('Invalid date for cash-flow summary.');
  const index = monthIndex(today);
  const months = [-2, -1, 0].map(delta => ({month: calendarDay(index + delta, 1).slice(0, 7),
    spendingCents: 0, incomeCents: 0, byCategory: Object.create(null),
    categoryIds: Object.create(null), transactionCount: 0}));
  // The drill-down must explain the exact total, including refunds received in
  // a different month. Reference existing feed rows, never copy bank details.
  function record(month, bucket, tx) {
    month.spendingCents += tx.amountCents;
    month.byCategory[bucket] = (month.byCategory[bucket] || 0) + tx.amountCents;
    (month.categoryIds[bucket] ??= []).push(tx.id);
  }
  for (const tx of data) {
    const month = months.find(m => tx.date.startsWith(m.month));
    if (month) month.transactionCount++;
    if (tx.amountCents > 0) {
      const bucket = tx.category || 'Uncategorized';
      if (month) record(month, bucket, tx);
    } else if (reference(tx) || isReturn(tx)) {
      const original=refunds.get(tx.id);
      if (original && month) record(month, original.category || 'Uncategorized', tx);
    } else if (month && /^(income|payroll|salary|wages)( |$)/.test(categoryOf(tx))) {
      month.incomeCents -= tx.amountCents;
    }
  }
  const [previous, current] = months.slice(-2);
  return {months, through: today, currentMonth: current.month, previousMonth: previous.month,
    changeCents: current.spendingCents - previous.spendingCents,
    coverageNote: 'Observed posted activity only. The current month is month to date. Transfers and pending activity are excluded. Recognized refunds reduce spending in the month received. Income includes identified income deposits only.'};
}
