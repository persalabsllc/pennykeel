import {bankAligned} from './bank-refresh.mjs';
import {addMonths} from './saving.mjs';

const DAY=86400000;
const stamp=d=>Date.parse(d+'T00:00:00Z');
const iso=t=>new Date(t).toISOString().slice(0,10);
const valid=d=>typeof d==='string' && /^\d{4}-\d{2}-\d{2}$/.test(d) &&
  Number.isFinite(stamp(d)) && iso(stamp(d))===d;
const positive=n=>Number.isSafeInteger(n) && n>0;

// Available balances can include an incoming deposit before it posts. Apply
// the same guard even when no scheduled or manually entered pay exists.
export function pendingPayroll(rows,accountId,today) {
  if(!accountId || !Array.isArray(rows))return false;
  // A bank refresh may return both the authorization and its posted replacement.
  const posted=new Set();
  for(const tx of rows){
    if(tx?.accountId!==accountId || tx.pending!==false || !(tx.amountCents<0) ||
       !tx.id || !valid(tx.date) || tx.date>today)continue;
    posted.add(tx.id);
    if(tx.pendingTransactionId)posted.add(tx.pendingTransactionId);
  }
  return rows.some(tx=>{
    if(tx?.accountId!==accountId || !tx.pending || tx.transfer || !(tx.amountCents<0) || posted.has(tx.id))return false;
    const kind=tx.category?.detailed || tx.category?.primary || tx.category;
    return /\b(?:payroll|wages?|pay[ -]?checks?|salary|commissions?|bonus|direct deposit|dir dep)(?=\b|\d)/i
      .test((kind+' '+tx.merchant).replaceAll('_',' '));
  });
}

// The payroll report already scopes, deduplicates and reconciles posted credits.
// Never infer wages from arbitrary deposits, or pool separately projected jobs.
export function postedPayHistory({plan:p,state,bank,ready,waiting,bankError}) {
  const selected=state?.planning, pay=bank?.payday, f=p?.forecast, today=pay?.through;
  if(ready===false || waiting || bankError || !selected?.confirmed || !bankAligned(p,bank,selected) ||
    p.status!=='ready' || p.issues?.length || p.creditHoldReasons?.length || p.paydayReview ||
    p.paycheckHold || f?.incomeHold || f?.confirmPayday || pay?.newIds?.length ||
    !valid(today) || f?.days?.[0]?.date!==today || !Array.isArray(pay.sources) ||
    !Array.isArray(bank.transactions) || !Number.isSafeInteger(p.safeToSpendCents) || p.safeToSpendCents<0)return null;
  const cutoff=iso(stamp(today)-119*DAY);
  const posted=new Map();
  let start=today;
  const pending=pendingPayroll(bank.transactions,selected.primaryAccountId,today);
  for(const tx of bank.transactions) {
    if(tx.accountId!==selected.primaryAccountId)continue;
    if(tx.pending!==false || !valid(tx.date) || tx.date>today)continue;
    if(tx.date<start)start=tx.date<cutoff?cutoff:tx.date;
    if(tx.date>=cutoff && tx.id && !tx.transfer && tx.amountCents<0)posted.set(tx.id,tx);
  }
  const daily=new Map();
  let depositCount=0,sourceCount=0,totalCents=0;
  for(const source of pay.sources) {
    let included=false;
    for(const d of source.deposits||[]) {
      const tx=posted.get(d.id);
      if(!tx || d.date!==tx.date || !positive(d.amountCents) || d.amountCents!==-tx.amountCents)continue;
      posted.delete(d.id);
      daily.set(d.date,(daily.get(d.date)||0)+d.amountCents);
      totalCents+=d.amountCents;
      depositCount++;
      included=true;
    }
    if(included)sourceCount++;
  }
  if(!Number.isSafeInteger(totalCents))return null;
  const last=[...daily.keys()].sort().at(-1);
  const jobChange=state.coach?.personal?.changingJobs;
  const caution=jobChange?'You’re changing jobs, so past pay may not carry over.':
    sourceCount>1?'This combines past pay sources. Some may have ended.':
    pay.hasReversal?'I excluded possible reversals.':'';
  const days=(stamp(today)-stamp(start))/DAY+1;
  const warning=[caution,days<60?'Less than two months of checking history.':'',
    last && stamp(today)-stamp(last)>35*DAY?'No recent payroll in the last 35 days.':''].filter(Boolean).join(' ');
  return {daily,days,pending,start,end:today,depositCount,dayCount:daily.size,sourceCount,totalCents,warning};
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
