import {bankLifetime} from '../public/bank-refresh.mjs';
import {payrollKind,postedCreditIds} from '../public/pay-history.mjs';
import {assumptions,simulate} from '../public/projection.mjs';
import {PAY_DELAY_DAYS} from './forecast.mjs';

const DAY=86_400_000;
const plus=(date,n)=>new Date(Date.parse(date)+n*DAY).toISOString().slice(0,10);
const money=n=>Number.isSafeInteger(n) && n>=0 && n<=1e11;

function fromHistory(calendar,payday,personal) {
  const pattern=calendar.pattern;
  if(personal?.changingJobs || (personal?.payType && personal.payType!=='regular') ||
    !pattern || !Number.isInteger(pattern.count) || pattern.count<3 || payday.hasReversal || payday.sources.length!==1) return null;
  const payer=payday.sources[0];
  if(pattern.payDates?.[0]!==calendar.nextPayday ||
    (calendar.nextPayday!==payday.through && (payer.nextDate!==calendar.nextPayday || payer.cadence!==pattern.cadence)) ||
    payer.deposits.length!==pattern.count || payer.deposits[0].date!==pattern.lastDate ||
    payer.medianCents!==pattern.amountCents || payer.lowCents!==pattern.lowCents || payer.highCents!==pattern.highCents) return null;
  return {source:'history',incomeCents:pattern.amountCents,lowCents:pattern.lowCents,highCents:pattern.highCents,
    followingDate:pattern.payDates[1]};
}

// A bank can show a paycheck before payday or include a pending credit in its
// available balance. Do not add a plausible match a second time. A coincidental
// small refund should not be confused with one component of a commission check.
function possibleMatch(feed,estimate,date,parts,reviewedId) {
  const since=plus(date,-PAY_DELAY_DAYS);
  // Identified payroll can arrive outside the amount range, especially for
  // variable pay. Bank processing can also leave a credit pending for days.
  if(feed.payday.sources.some(s=>s.deposits.some(d=>d.id!==reviewedId && d.date>=since))) return true;
  const posted=postedCreditIds(feed.transactions,feed.payday.accountId,feed.payday.through);
  return feed.transactions.some(t=>{
    if(t.accountId!==feed.payday.accountId || t.transfer || t.amountCents>=0 || t.date<since) return false;
    if(t.pending && posted.has(t.id))return false;
    if(reviewedId && !t.pending && t.id===reviewedId) return false;
    const amount=-t.amountCents;
    if(amount===estimate.incomeCents) return true;
    const kind=payrollKind(t);
    if(kind==='regular' || kind==='component') return true;
    const inRange=amount>=(estimate.lowCents??estimate.incomeCents) && amount<=(estimate.highCents??estimate.incomeCents);
    return (inRange || parts.includes(amount)) && kind==='possible';
  });
}

// Check the calendar itself, even for a saved-data preview where there is no
// eligible paycheck panel to propagate a hold.
export function historicalPayOverlap(calendar,feed,accountId) {
  const {amountCents}=assumptions(calendar);
  if(!amountCents) return false;
  const {lowCents,highCents}=calendar.pattern;
  const scoped={transactions:feed.transactions||[],payday:{accountId,through:calendar.days[0].date,sources:[]}};
  return possibleMatch(scoped,{incomeCents:amountCents,lowCents,highCents},calendar.nextPayday,[]);
}

export const overlapMessage='A deposit may already match this estimate. Check your transactions and update the expected pay.';

// A customer can distinguish a new check from one particular historical
// deposit. No confirmation can dismiss a pending credit or new payroll.
export function earlyPayReview(state,calendar,feed) {
  const payday=feed?.payday;
  const pattern=calendar?.pattern, date=calendar?.nextPayday;
  const last=payday?.sources?.[0]?.deposits?.[0];
  if(!pattern || !last?.id || !assumptions(calendar).early || payday.newIds?.length ||
    payday.sources.length!==1 || payday.hasReversal || !last.amountCents || last.date!==pattern.lastDate ||
    !state.planning.confirmed || payday.accountId!==state.planning.primaryAccountId ||
    feed.source!==state.planning.source || payday.through!==calendar.days[0].date ||
    !Array.isArray(feed.transactions)) return null;
  const manual=state.coach?.income;
  const parts=manual?[manual.baseCents,manual.commissionCents,manual.otherCents]:[];
  const estimate=manual?{...manual,incomeCents:parts.reduce((n,v)=>n+v,0)}:{incomeCents:pattern.amountCents};
  if(possibleMatch(feed,estimate,date,parts,last.id)) return null;
  const record=state.separatePay;
  const confirmed=manual?.date===date && record?.source===state.planning.source && record.accountId===payday.accountId &&
    record.date===date && record.lastDate===last.date && record.depositId===last.id && record.amountCents===last.amountCents;
  return {date,lastDate:last.date,confirmed};
}

// Apportion the calendar's already-rounded reserve. Assign leftover pennies
// to the largest fractions so the categories sum to the existing total.
function categories(state,days,total) {
  const split=state.coach?.essentials;
  const {essentialsCents,horizonDays}=state.profile;
  if(!split) return {gasCents:null,groceriesCents:null,otherCents:null};
  const names=['gasCents','groceriesCents','otherCents'];
  if(!names.every(k=>money(split[k])) || names.reduce((sum,k)=>sum+split[k],0)!==essentialsCents ||
    !(horizonDays>0) || Math.ceil(essentialsCents*days/horizonDays)!==total) return null;
  const result=Object.fromEntries(names.map(k=>[k,Math.floor(split[k]*days/horizonDays)]));
  const left=total-names.reduce((sum,k)=>sum+result[k],0);
  names.sort((a,b)=>(split[b]*days)%horizonDays-(split[a]*days)%horizonDays);
  for(const k of names.slice(0,left)) result[k]++;
  return result;
}

// Neither assumed nor entered income is part of today's funds.
// The calendar already accounts for unreflected debits and in-flight bills.
export function paycheckPlan(plan,state,feed,onHold,onStress) {
  const manual=state.coach?.income;
  const hold=message=>{
    if(manual) onHold?.(message);
    return null;
  };
  const calendar=plan?.forecast, payday=feed?.payday, planning=state.planning;
  if(!calendar?.days?.length || plan.status!=='ready' || plan.previewOnly || plan.creditHoldReasons?.length ||
    !planning?.confirmed || !planning.primaryAccountId || planning.source!==plan.source || !feed?.connected ||
    feed.source!==plan.source || payday?.accountId!==planning.primaryAccountId || payday.through!==calendar.days[0].date ||
    !Array.isArray(feed.transactions) || !Array.isArray(payday.sources) || !Array.isArray(payday.newIds) ||
    !payday.sources.every(s=>Array.isArray(s?.deposits)) ||
    !bankLifetime(plan,feed)) return hold('The paycheck preview needs a current checking balance and a ready plan.');
  if(plan.paydayReview || payday.newIds.length || assumptions(calendar).early)
    return hold('Review the latest deposits in Payday manager before counting another check.');

  const date=calendar.nextPayday;
  if(date!==plan.periodEnd || date!==state.profile.nextPayday || !calendar.days.some(d=>d.date===date) ||
    (manual && manual.date!==date)) return hold('Update the estimate to match your next payday.');
  const parts=manual?[manual.baseCents,manual.commissionCents,manual.otherCents]:[];
  const estimate=manual ? {source:'manual',incomeCents:parts.reduce((sum,n)=>sum+n,0),
    lowCents:manual.lowCents??null,highCents:manual.highCents??null,followingDate:manual.followingDate}
    : fromHistory(calendar,payday,state.coach?.personal);
  if(!estimate) return null;
  const {incomeCents,followingDate,lowCents,highCents}=estimate;
  if(!parts.every(money) || !money(incomeCents) || !incomeCents ||
    (lowCents!==null && (!money(lowCents) || lowCents>incomeCents)) ||
    (highCents!==null && (!money(highCents) || highCents<incomeCents)))
    return hold('Check the expected take-home amount and range.');
  const end=calendar.days.findIndex(d=>d.date===followingDate);
  if(end<0 || followingDate<=date) return hold('Choose a following payday inside the forecast and after the first payday.');
  if(possibleMatch(feed,estimate,date,parts,calendar.separatePay ? state.separatePay?.depositId : null)) {
    onHold?.(overlapMessage);
    return null;
  }

  // Stop before the following deposit, after that day's debits. A late check
  // that lands beyond this window contributes nothing to the stressed result.
  const days=calendar.days.slice(0,end+1);
  const {openingCents,cushionCents}=calendar;
  const billsCents=days.reduce((sum,d)=>sum+d.billsCents,0);
  const essentialsCents=days.reduce((sum,d)=>sum+d.essentialsCents,0);
  const split=categories(state,days.length,essentialsCents);
  if(!split) return hold('Review the gas, grocery and other essentials amounts in your plan.');
  const project=(nextPayday,amountCents)=>simulate({...calendar,days,nextPayday},{amountCents,cadence:'once'});
  const expected=project(date,incomeCents);
  const stressIncomeCents=Math.min(manual?.lowCents??incomeCents,Math.floor(incomeCents*3/4));
  const stressDate=plus(date,PAY_DELAY_DAYS);
  const stressed=project(stressDate,stressIncomeCents);
  onStress?.(stressed);
  return {...estimate,date,openingCents,billsCents,essentialsCents,...split,cushionCents,
    marginCents:expected.closingCents-cushionCents,beforePayCents:expected.series.find(d=>d.date===date).lowCents,
    lowBalanceCents:expected.low.lowCents,lowDate:expected.low.date,stressIncomeCents,stressDate,
    stressMarginCents:stressed.closingCents-cushionCents,stressLowCents:stressed.low.lowCents,stressLowDate:stressed.low.date};
}
