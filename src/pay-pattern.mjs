import {cleanTransactions} from './matches.mjs';

const day = iso => Date.parse(iso + 'T00:00:00Z') / 86_400_000;
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const payroll = /\b(?:payroll|paycheck|salary|wages)\b/;
const returned = /\b(?:return(?:ed)?|reversal|reversed|refund|chargeback)\b/;
const reference = tx => tx.reversalOf || tx.refundedTransactionId;
const category = tx => normalize(tx.category?.detailed || tx.category?.primary || tx.category);
const maxAge = {weekly:10, biweekly:17, semimonthly:20, monthly:34};

// Check the whole sequence against a stable anchor. Comparing only the average
// interval would confuse a skipped payday or two monthly deposits with payroll.
function cadenceFor(dates) {
  const days = dates.map(day);
  const periodic = interval => days.every((n,i) => Math.abs(n - days[0] - i * interval) <= 1);
  if (periodic(7)) return 'weekly';
  const anchored = sequence => {
    const first = new Date(sequence[0] + 'T00:00:00Z');
    const anchor = Math.max(...sequence.map(date => Number(date.slice(8))));
    return sequence.every((date,i) => {
      const month = first.getUTCMonth() + i;
      const last = new Date(Date.UTC(first.getUTCFullYear(),month+1,0)).getUTCDate();
      const expected = Date.UTC(first.getUTCFullYear(),month,Math.min(last,anchor)) / 86_400_000;
      return Math.abs(day(date) - expected) <= 1;
    });
  };
  if (anchored(dates)) return 'monthly';
  const twiceMonthly = days.slice(1).every((n,i) => n-days[i] >= 12 && n-days[i] <= 18)
    && anchored(dates.filter((_,i) => i%2 === 0)) && anchored(dates.filter((_,i) => i%2 === 1));
  if (periodic(14)) return twiceMonthly ? null : 'biweekly';
  return twiceMonthly ? 'semimonthly' : null;
}

// This is a simulation hint only. Return no account, payer or transaction IDs.
export function detectPayPattern(transactions, accountId, today) {
  if (!accountId || !Array.isArray(transactions) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return null;
  const rows = cleanTransactions(transactions.filter(t => t?.accountId === accountId),today)
    .filter(t => !t.pending && day(today)-day(t.date) <= 120 && !t.transfer && !/^transfer\b/.test(category(t)));
  const deposits = rows.filter(t => t.amountCents < 0 && !reference(t) && normalize(t.merchant)
    && payroll.test(category(t) + ' ' + normalize(t.merchant))
    && !returned.test(category(t) + ' ' + normalize(t.merchant)));
  if (deposits.some(d => -d.amountCents > 1e11)) return null;
  if (deposits.length < 3 || new Set(deposits.map(t => normalize(t.merchant))).size !== 1) return null;
  const lastDate = deposits.at(-1).date;
  const cadence = cadenceFor(deposits.map(t => t.date));
  if (!cadence || day(today)-day(lastDate) > maxAge[cadence]) return null;

  // A clawback can appear as an ordinary debit from the payer, even without
  // a transaction reference. Withhold the suggestion if a return is plausible.
  const payer = normalize(deposits[0].merchant);
  if (rows.some(t => t.amountCents > 0 && deposits.some(d =>
    reference(t) === d.id || (t.date >= d.date && t.amountCents === -d.amountCents &&
      (normalize(t.merchant) === payer || returned.test(category(t) + ' ' + normalize(t.merchant))))))) return null;

  const values = deposits.map(t => -t.amountCents).sort((a,b) => a-b);
  const count = values.length, mid = Math.floor(count / 2);
  const amountCents = count%2 ? values[mid] : values[mid-1] + Math.round((values[mid]-values[mid-1])/2);
  return {amountCents,cadence,count,lastDate,lowCents:values[0],highCents:values.at(-1)};
}
