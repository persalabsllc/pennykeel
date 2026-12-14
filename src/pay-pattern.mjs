import {cleanTransactions} from './matches.mjs';

const day = iso => Date.parse(iso + 'T00:00:00Z') / 86_400_000;
const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const payroll = /\b(?:payroll|pay ?checks?|salary|wages?)(?=\b|\d)/;
const returned = /\b(?:return(?:ed)?|reversal|reversed|refund|chargeback)\b/;
const reference = tx => tx.reversalOf || tx.refundedTransactionId;
const category = tx => normalize(tx.category?.detailed || tx.category?.primary || tx.category);
const maxAge = {weekly:10, biweekly:17, semimonthly:20, monthly:34};

function postedRows(transactions,accountId,today) {
  if (!accountId || !Array.isArray(transactions) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return [];
  return cleanTransactions(transactions.filter(t => t?.accountId === accountId),today)
    .filter(t => !t.pending && day(today)-day(t.date) <= 120);
}

function amountStats(deposits) {
  const values = deposits.map(t => Math.abs(t.amountCents)).sort((a,b) => a-b);
  const mid = Math.floor(values.length/2);
  const medianCents = values.length%2 ? values[mid] : values[mid-1] + Math.round((values[mid]-values[mid-1])/2);
  return {medianCents,lowCents:values[0],highCents:values.at(-1)};
}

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
export function detectPayPattern(transactions, accountId, today, through) {
  const posted = postedRows(transactions,accountId,today);
  const rows = posted.filter(t => !t.transfer && !/^transfer\b/.test(category(t)));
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

  // The strict single-description check and the employer review must agree
  // on every check. A forecast may still include a confirmed payday today.
  const {sources,hasReversal} = summarizePaydays(posted,today,{includeToday:true});
  const source = sources[0];
  if (hasReversal || sources.length !== 1 || source.cadence !== cadence ||
      source.deposits.length !== deposits.length ||
      deposits.some((d,i) => source.deposits.at(-1-i).id !== d.id)) return null;
  const {medianCents,lowCents,highCents} = source;
  const pattern={amountCents:medianCents,cadence,count:deposits.length,lastDate,lowCents,highCents};
  // Only dates enter the public forecast. The original deposits stay in the
  // bank feed. Do not try to infer two monthly anchors from a single date.
  if (through) {
    pattern.nextDate=source.nextDate;
    pattern.payDates=projectPaydates(source,through);
  }
  return pattern;
}

// The authenticated payday screen can show evidence for more than one payer.
// It never promotes these more permissive groups into a funded cash plan.
const otherCredit = /\b(?:transfer|xfer|p2p|venmo|zelle|cash app|cash deposit|loan|reimbursement|rebate|interest|dividends?|rewards?|(?:payroll|pay ?checks?|salary|wages?|cash) advance)\b/;
const bankLabel = /^(?:ach|deposit|credit|income|direct|ppd|unknown|employer|adp|paychex|gusto|paylocity|paycom|workday)$/;
function payerName(merchant) {
  // A bank may append a trace number, posting date and employee's name after
  // PAYROLL. Keep only the employer prefix. A bare processor is ambiguous.
  const label = merchant.normalize('NFKC').replace(/[_\s]+/g,' ').trim()
    .replace(/^(?:(?:ach(?: credit)?|ppd|direct deposit|dir dep|reversal|return)\s+)+/i,'')
    .split(/\b(?:payroll|pay[ -]?checks?|salary|wages?|commissions?|bonus|direct deposit|dir dep|ppd|trace|ref(?:erence)?|reversal|return)(?:\b|(?=\d))|#|\b\w*\d{5}/i,1)[0]
    .replace(/[^\p{L}\p{N} &'.-]+/gu,' ').replace(/[ .-]+$/,'').trim();
  const key = normalize(label);
  return !/\p{L}/u.test(key) || bankLabel.test(key) ? '' : label;
}

function monthDate(lane,offset) {
  const [year,month] = lane.at(-1).split('-').map(Number);
  const index=month-1+offset;
  const last = new Date(Date.UTC(year,index+1,0)).getUTCDate();
  const monthEnd = lane.every(date => new Date((day(date)+1)*86_400_000).getUTCDate() === 1);
  const anchor = monthEnd ? last : Math.max(...lane.map(d => Number(d.slice(8))));
  return new Date(Date.UTC(year,index,Math.min(anchor,last))).toISOString().slice(0,10);
}

function estimateDate(dates,cadence) {
  const latest = dates.at(-1);
  if (cadence === 'weekly' || cadence === 'biweekly') {
    const interval = cadence === 'weekly' ? 7 : 14;
    const estimates = dates.map((d,i) => day(d) + (dates.length-i)*interval).sort((a,b) => a-b);
    return new Date(estimates[Math.floor(estimates.length/2)]*86_400_000).toISOString().slice(0,10);
  }
  // For twice-monthly pay, advance the alternating half of the schedule by a
  // calendar month, preserving month-end through February and leap years.
  const lane = cadence === 'monthly' ? dates : dates.filter((_,i) => i%2 === dates.length%2);
  const next = monthDate(lane,1);
  return next > latest ? next : null;
}

function projectPaydates({deposits,cadence,nextDate},through) {
  const dates=deposits.map(d=>d.date).reverse();
  const interval=cadence==='weekly'?7:cadence==='biweekly'?14:0;
  const lanes=cadence==='semimonthly' ? [0,1].map(phase=>
    dates.filter((_,i)=>i%2===(dates.length+phase)%2)) : [dates];
  const projected=[];
  for(let i=0; i<=day(through)-day(nextDate); i++){
    const date=interval ? new Date((day(nextDate)+i*interval)*86_400_000).toISOString().slice(0,10)
      : monthDate(lanes[i%lanes.length],1+Math.floor(i/lanes.length));
    if(date>through || date<=projected.at(-1)) break;
    projected.push(date);
  }
  return projected;
}

export function analyzePaydays(transactions,accountId,today) {
  return summarizePaydays(postedRows(transactions,accountId,today),today);
}

function summarizePaydays(rows,today,{includeToday=false}={}) {
  const linked = new Map(), byAmount = new Map();
  for (const tx of rows) {
    if (tx.amountCents >= 0 || -tx.amountCents > 1e11 || tx.transfer || reference(tx)) continue;
    const name = normalize(tx.merchant), kind = category(tx), evidence = kind+' '+name;
    if (!name || returned.test(evidence) || otherCredit.test(kind) || otherCredit.test(name)) continue;
    if (!payroll.test(evidence) && !(/^income\b/.test(kind) && /\b(?:commissions?|bonus)(?=\b|\d)/.test(name))) continue;
    const label = payerName(tx.merchant);
    const credit = {tx,label,key:normalize(label)};
    if (!byAmount.has(-tx.amountCents)) byAmount.set(-tx.amountCents,[]);
    byAmount.get(-tx.amountCents).push(credit);
    linked.set(tx.id,credit);
  }
  const removed = new Set(), uncertain = new Set();
  // A posted chargeback can sort before the credit on the same date. Prefer an
  // explicit reference. Otherwise match the most recent plausible credit.
  function reverse(credit) {
    removed.add(credit.tx.id);
    uncertain.add(credit.key);
  }
  for (const debit of rows) {
    if (debit.amountCents <= 0) continue;
    if (reference(debit)) {
      const original = linked.get(reference(debit));
      if (original) reverse(original);
      continue;
    }
    const possible = byAmount.get(debit.amountCents);
    if (!possible) continue;
    const key = normalize(payerName(debit.merchant));
    const reversal = returned.test(category(debit)+' '+normalize(debit.merchant));
    const latest = new Map();
    for (const c of possible) {
      if (!removed.has(c.tx.id) && c.tx.date <= debit.date) latest.set(c.key,c);
    }
    if (key && latest.has(key)) reverse(latest.get(key));
    else if (reversal) for (const credit of latest.values()) reverse(credit);
  }
  const groups = new Map();
  for (const {tx,label,key} of [...linked.values()].reverse()) {
    if (removed.has(tx.id)) continue;
    // No reliable payer means no basis to combine checks from separate jobs.
    const group = key || Symbol();
    if (!groups.has(group)) groups.set(group,{label:label || 'Unidentified payroll',deposits:[]});
    groups.get(group).deposits.push({id:tx.id,date:tx.date,amountCents:-tx.amountCents});
  }
  const sources = [...groups].map(([key,{label,deposits}]) => {
    const dates = deposits.map(t => t.date).reverse();
    const cadence = typeof key === 'string' && !uncertain.has(key) && dates.length >= 3 ? cadenceFor(dates) : null;
    const estimate = cadence && day(today)-day(dates.at(-1)) <= maxAge[cadence] ? estimateDate(dates,cadence) : null;
    const nextDate = estimate && (estimate > today || (includeToday && estimate === today)) ? estimate : null;
    return {label,deposits,cadence:nextDate ? cadence : null,nextDate,...amountStats(deposits)};
  });
  return {sources,hasReversal:removed.size > 0};
}
