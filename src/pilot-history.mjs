import {householdDay} from './recurring.mjs';
import {assumptions, simulate} from '../public/projection.mjs';

const DAYS=60, DAY=86_400_000;
const ordinal=date=>Date.parse(date+'T00:00:00Z')/DAY;
const addDays=(date,n)=>new Date((ordinal(date)+n)*DAY).toISOString().slice(0,10);
const cents=n=>Number.isSafeInteger(n)?n:null;
const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});

export function startHistory(state,nowISO) {
  const zone=state.profile.timeZone||'UTC', source=state.planning.source;
  const firstDay=householdDay(nowISO,zone);
  if(!firstDay || !['sample','plaid','live'].includes(source)) throw new RangeError('Check the pilot date and account source.');
  return {firstDay,lastDay:addDays(firstDay,DAYS-1),zone,source,reviews:[]};
}

export function historyActive(history,nowISO) {
  if(!history) return false;
  const date=householdDay(nowISO,history.zone);
  return !!date && date>=history.firstDay && date<=history.lastDay;
}

// Keep only predefined messages. A plan issue can contain a creditor name.
const pendingPayReason='Check for pending or overlapping pay in Payday manager.';
function holds(plan,validBalance,date) {
  const reasons=new Set();
  if(!validBalance) reasons.add('Refresh the checking balance.');
  if(plan.paydayReview) reasons.add('Review posted pay and confirm the next payday in Payday manager.');
  for(const issue of plan.issues||[]) {
    if(/payday/i.test(issue)) reasons.add('Confirm the next payday.');
    else if(/essential|cushion/i.test(issue)) reasons.add('Review living expenses and the checking cushion.');
    else if(/transaction|sync/i.test(issue)) reasons.add('Refresh bank activity.');
    else if(/monthly/i.test(issue)) reasons.add('Review recurring bills.');
    else if(/checking balance/i.test(issue)) reasons.add('Refresh the checking balance.');
    else reasons.add('Review plan settings and account access.');
  }
  if(plan.creditHoldReasons?.length) reasons.add('Review outstanding payment information.');
  if(!reasons.size && (plan.status!=='ready'||plan.forecast?.days?.[0]?.date!==date))
    reasons.add('Review the plan before using this forecast.');
  if(plan.paycheckHold || plan.forecast?.incomeHold) reasons.add(pendingPayReason);
  return [...reasons];
}

// The review can observe a pending deposit from day one. Withhold the
// spending amount and forecast until that uncertainty actually clears.
export function hasOpeningObservation(history) {
  return history.reviews.length===1 && history.reviews[0].holdReasons.every(reason=>reason===pendingPayReason);
}

function snapshot(plan,nowISO,date,zone) {
  const age=Date.parse(nowISO)-Date.parse(plan.observedAt);
  // A cached reading from before local midnight cannot serve as tomorrow's observation.
  const fresh=age>=-1000 && age<15*60000 && householdDay(plan.observedAt,zone)===date;
  const availableCents=fresh?cents(plan.availableCents):null;
  const holdReasons=holds(plan,availableCents!==null,date);
  const held=holdReasons.length>0;
  const row={date,asOf:nowISO,availableCents,holdReasons,
    allowanceCents:held?null:cents(plan.safeToSpendCents),savingsCents:held?null:cents(plan.savingsCents),
    investingCents:held?null:cents(plan.investingCents),billsReservedCents:cents(plan.billsReservedCents),
    matched:0,pending:0,returned:0,expectedCloseCents:null,observedNextCents:null,errorCents:null};
  // Counts describe bank evidence at this review, not payments initiated or settled.
  for(const b of plan.actions||[]) {
    if(b.status==='matched') row.matched++;
    else if(b.status==='returned'||b.status==='reversed') row.returned++;
    else if(b.status==='pending'||b.pendingCents>0) row.pending++;
  }
  return row;
}

function changes(previous,latest) {
  if(!previous||!latest) return [];
  const notes=[];
  if(latest.returned>previous.returned) notes.push('A bill payment appears to have returned. Review it before paying again.');
  if(latest.matched>previous.matched) notes.push('More bills now match posted bank activity. Confirm receipt with the biller.');
  if(latest.matched<previous.matched) notes.push('Fewer bills match posted bank activity. Check the bill register.');
  if(latest.pending>previous.pending) notes.push('More bill payments are pending. Check for duplicates before paying.');
  if(latest.pending<previous.pending) notes.push('Fewer bill payments are pending. Review the latest bank matches.');
  if(latest.returned<previous.returned) notes.push('Fewer bills show a returned payment.');
  if(previous.holdReasons.length&&!latest.holdReasons.length) notes.push('The plan is available again.');
  for(const reason of latest.holdReasons) if(!previous.holdReasons.includes(reason)) notes.push(reason);
  for(const [key,label] of [['allowanceCents','Spending allowance'],['billsReservedCents','Bill reserves'],
    ['availableCents','Available checking'],['savingsCents','Suggested savings'],['investingCents','Investment set-aside']]) {
    if(previous[key]===null||latest[key]===null) continue;
    const delta=latest[key]-previous[key];
    if(delta) notes.push(label+' '+(delta>0?'rose':'fell')+' by '+dollars.format(Math.abs(delta)/100)+'.');
  }
  return notes;
}

// One row per household calendar day. Both comparison endpoints are write-once,
// even for manual refreshes, concurrent retries or later changes to the bills.
export function recordReview(history,plan,nowISO) {
  if(!historyActive(history,nowISO)||plan?.source!==history.source) return history;
  const date=householdDay(nowISO,history.zone);
  const rows=history.reviews, prior=rows.at(-1);
  if(prior && Date.parse(nowISO)<Date.parse(prior.asOf)) return history;
  const sameDay=prior?.date===date;
  const row=snapshot(plan,nowISO,date,history.zone);
  if(sameDay) row.expectedCloseCents=prior.expectedCloseCents;
  if(row.expectedCloseCents===null && !row.holdReasons.length) {
    const f=plan.forecast;
    row.expectedCloseCents=cents(simulate(f,assumptions(f)).series[0].closingCents);
  }
  const yesterday=sameDay?rows.at(-2):prior;
  if(yesterday && addDays(yesterday.date,1)===date && yesterday.expectedCloseCents!==null &&
      yesterday.observedNextCents===null && row.availableCents!==null) {
    yesterday.observedNextCents=row.availableCents;
    yesterday.errorCents=cents(row.availableCents-yesterday.expectedCloseCents);
  }
  // Retain one additional same-day snapshot for meaningful changes, not repeated reads.
  if(!sameDay) {
    delete history.previous;
    rows.push(row);
  } else {
    if(changes(prior,row).length) history.previous=prior;
    rows[rows.length-1]=row;
  }
  return history;
}

export function reportHistory(history,nowISO) {
  const {firstDay,lastDay,zone,source}=history;
  const today=householdDay(nowISO,zone);
  if(!today) throw new RangeError('Check the pilot date.');
  const completed=Math.min(DAYS,Math.max(0,ordinal(today)-ordinal(firstDay)));
  const reviews=structuredClone(history.reviews).reverse();
  const latest=reviews[0]??null, previous=structuredClone(history.previous??reviews[1]??null);
  const compared=reviews.filter(r=>r.errorCents!==null);
  return {firstDay,lastDay,zone,source,active:historyActive(history,nowISO),
    dayNumber:today<firstDay?0:Math.min(DAYS,completed+1),
    daysReviewed:reviews.length,daysMissed:completed-reviews.filter(r=>r.date<today).length,
    daysOnHold:reviews.filter(r=>r.holdReasons.length).length,comparisonCount:compared.length,
    meanAbsoluteErrorCents:compared.length?Math.round(compared.reduce((sum,r)=>sum+Math.abs(r.errorCents),0)/compared.length):null,
    latest,previous,changes:changes(previous,latest),reviews};
}
