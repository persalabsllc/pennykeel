import {spendingStatus} from './plan-status.mjs';
import {addMonths} from './saving.mjs';

const DAY=86400000;
const stamp=d=>Date.parse(d+'T00:00:00Z');
const iso=t=>new Date(t).toISOString().slice(0,10);
const valid=d=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(stamp(d)) && iso(stamp(d))===d;
const positive=n=>Number.isSafeInteger(n) && n>0;

export const PAY_HISTORY_DAYS=120;
const normalize=value=>String(value??'').normalize('NFKC').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const regular=/\b(?:payroll|wages?|pay ?checks?|salary)(?=\b|\d)/;
const component=/\b(?:commissions?|bonus(?:es)?|draws?)(?=\b|\d)/;
const otherCredit=/\b(?:transfer|xfer|p2p|venmo|zelle|cash app|cash deposit|loan|reimbursement|rebate|interest|dividends?|rewards?|(?:payroll|pay ?checks?|salary|wages?|commissions?|draw|cash) advance)\b/;
const reversal=/\b(?:return(?:ed)?|reversal|reversed|refund(?:ed)?|charge ?back)\b/;

// Use one classification for the bank import, pending guard and posted
// history. A generic direct deposit warrants caution but isn't proof of pay.
function classify(tx,merchant) {
  const name=normalize(merchant), kind=normalize(tx.category?.detailed || tx.category?.primary || tx.category);
  const text=kind+' '+name;
  if(tx.transfer || tx.reversalOf || tx.refundedTransactionId || reversal.test(text) ||
    otherCredit.test(kind) || otherCredit.test(name))return 'excluded';
  if(component.test(text) && (regular.test(text) || /^income\b/.test(kind)))return 'component';
  if(regular.test(text))return 'regular';
  if(component.test(text) || /\b(?:direct deposit|dir dep)(?=\b|\d)/.test(text))return 'possible';
}

// An enriched merchant can omit payroll information from the original
// description. Preserve only the signal, never the raw bank description.
export function payrollHint(tx,rawName) {
  if(!(tx.amountCents<0) || !rawName || rawName===tx.merchant)return;
  const display=classify(tx,tx.merchant), raw=classify(tx,rawName);
  if(!raw || display==='excluded' || raw===display)return;
  if(raw==='excluded')return display && raw;
  if(!display || raw==='component' || (raw==='regular' && display==='possible'))return raw;
}

export function payrollKind(tx) {
  const kind=tx.payrollHint || classify(tx,tx.merchant);
  return kind==='excluded' ? null : kind || null;
}

// Deposits remain individually identifiable for reconciliation. A draw
// and a commission paid together form one observation for payday estimates.
export function payByDate(deposits) {
  const daily=new Map(), dayCounts=new Map();
  for(const {date,amountCents} of deposits) {
    daily.set(date,(daily.get(date)||0)+amountCents);
    dayCounts.set(date,(dayCounts.get(date)||0)+1);
  }
  return {daily,dayCounts};
}

// Available balances can include an incoming deposit before it posts. Apply
// the same guard even when no scheduled or manually entered pay exists.
export function postedCreditIds(rows,accountId,today) {
  // A bank refresh may return both the authorization and its posted replacement.
  const posted=new Set();
  for(const tx of rows){
    if(tx?.accountId!==accountId || tx.pending!==false || !positive(-tx.amountCents) ||
       !tx.id || !valid(tx.date) || tx.date>today)continue;
    posted.add(tx.id);
    if(tx.pendingTransactionId)posted.add(tx.pendingTransactionId);
  }
  return posted;
}

export function pendingPayroll(rows,accountId,today) {
  if(!accountId || !Array.isArray(rows))return false;
  const posted=postedCreditIds(rows,accountId,today);
  return rows.some(tx=>{
    // A provider may report tomorrow's pay as posted before midnight in
    // the household. Wait until it enters this account's dated evidence.
    if(tx?.accountId!==accountId || !(tx.pending || tx.date>today) || tx.transfer ||
      !(tx.amountCents<0) || posted.has(tx.id))return false;
    return !!payrollKind(tx);
  });
}

// The payroll report already scopes, deduplicates and reconciles posted credits.
// Never infer wages from arbitrary deposits, or pool separately projected jobs.
export function postedPayHistory({plan:p,state,bank,ready,waiting,bankError}) {
  const selected=state?.planning, pay=bank?.payday, f=p?.forecast, today=pay?.through;
  if(ready===false || spendingStatus({plan:p,state,bank,waiting,bankError})!=='ready' ||
    !valid(today) || f?.days?.[0]?.date!==today || !Array.isArray(pay.sources) ||
    !Array.isArray(pay.newIds) || !Array.isArray(bank.transactions))return null;
  const cutoff=iso(stamp(today)-(PAY_HISTORY_DAYS-1)*DAY);
  const posted=new Map();
  let start=today;
  const pending=pendingPayroll(bank.transactions,selected.primaryAccountId,today);
  for(const tx of bank.transactions) {
    if(tx?.accountId!==selected.primaryAccountId)continue;
    if(tx.pending!==false || !valid(tx.date) || tx.date>today)continue;
    if(tx.date<start)start=tx.date<cutoff?cutoff:tx.date;
    if(tx.date>=cutoff && tx.id && !tx.transfer && tx.amountCents<0)posted.set(tx.id,tx);
  }
  const deposits=[];
  let sourceCount=0,totalCents=0;
  for(const source of pay.sources) {
    if(!Array.isArray(source?.deposits))return null;
    let included=false;
    for(const d of source.deposits) {
      const tx=posted.get(d?.id);
      if(!tx || d.date!==tx.date || !positive(d.amountCents) || d.amountCents!==-tx.amountCents)continue;
      posted.delete(d.id);
      deposits.push(d);
      totalCents+=d.amountCents;
      included=true;
    }
    if(included)sourceCount++;
  }
  if(!Number.isSafeInteger(totalCents))return null;
  const {daily,dayCounts}=payByDate(deposits);
  const last=[...daily.keys()].sort().at(-1);
  const jobChange=state.coach?.personal?.changingJobs;
  const caution=jobChange?'You’re changing jobs, so past pay may not carry over.':
    sourceCount>1?'This combines past pay sources. Some may have ended.':
    pay.hasReversal?'I excluded possible reversals.':'';
  const days=(stamp(today)-stamp(start))/DAY+1;
  const warning=[caution,days<60?'Less than two months of checking history.':'',
    last && stamp(today)-stamp(last)>35*DAY?'No recent payroll in the last 35 days.':''].filter(Boolean).join(' ');
  return {daily,dayCounts,days,pending,start,end:today,depositCount:deposits.length,dayCount:daily.size,sourceCount,totalCents,warning};
}

// Inclusive trailing month. The end of February follows the end of January.
// For exact N-day questions compare payroll over the same number of days.
function beforeWindow(end,days) {
  if(days)return end-days*DAY;
  const date=iso(end);
  const tomorrow=iso(end+DAY);
  return tomorrow.endsWith('-01')?stamp(addMonths(tomorrow,-1))-DAY:stamp(addMonths(date,-1));
}

// Linear interpolation between ordered observations, rounded once to cents.
function quartile(values,k) {
  const x=(values.length-1)*k/4, i=Math.floor(x);
  return values[i]+Math.round((values[Math.ceil(x)]-values[i])*(x-i));
}

function levels(values) {
  values.sort((a,b)=>a-b);
  return {conservative:quartile(values,1),typical:quartile(values,2),optimistic:quartile(values,3)};
}

export function paydayRange(history) {
  if(!history || history.pending || history.dayCount<3)return null;
  return levels([...history.daily.values()]);
}

// Scenario amounts are total future receipts, never credits to the ledger.
// Include quiet periods and add split checks on the same day before ranking.
// Only return totals, never raw dates per check, identifiers or payer labels.
export function payRange(history,days=0) {
  if(!history || history.pending || history.dayCount<2 || !Number.isInteger(days) ||
     days<0 || days>90 || (days && days<28))return null;
  const {daily,start,end,depositCount,dayCount,sourceCount,totalCents,warning}=history;
  const first=stamp(start), last=stamp(end);
  const cumulative=new Map([[first-DAY,0]]), totals=[];
  let running=0;
  for(let t=first;t<=last;t+=DAY) {
    running+=daily.get(iso(t))||0;
    cumulative.set(t,running);
    const before=beforeWindow(t,days);
    if(before>=first-DAY)totals.push(running-cumulative.get(before));
  }
  // An isolated payday or one short burst isn't a monthly distribution.
  if(totals.length<7)return null;
  return {start,end,month:addMonths(end.slice(0,7)+'-01',1),depositCount,dayCount,sourceCount,totalCents,
    ...levels(totals),warning};
}

export function monthlyPayHistory(c) {
  return payRange(postedPayHistory(c));
}
