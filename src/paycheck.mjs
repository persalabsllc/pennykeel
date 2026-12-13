import {bankLifetime} from '../public/bank-refresh.mjs';
import {assumptions,simulate} from '../public/projection.mjs';
import {PAY_DELAY_DAYS} from './forecast.mjs';

const DAY=86_400_000;
const plus=(date,n)=>new Date(Date.parse(date)+n*DAY).toISOString().slice(0,10);
const money=n=>Number.isSafeInteger(n) && n>=0 && n<=1e11;

// Use the same regular pay sequence that passed the forecast's strict check.
// Preserve each half of a twice-monthly schedule independently, including
// month-end checks and dates that were clipped in February.
function followingPayday(date,source) {
  const {cadence,deposits}=source;
  if(cadence==='weekly' || cadence==='biweekly') return plus(date,cadence==='weekly'?7:14);
  if(cadence!=='monthly' && cadence!=='semimonthly') return null;
  const twice=cadence==='semimonthly';
  const lane=deposits.filter((_,i)=>!twice || i%2===0);
  const [year,month]=(twice?lane[0].date:date).split('-').map(Number);
  const last=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  const monthEnd=lane.every(d=>plus(d.date,1).endsWith('-01'));
  const anchor=monthEnd?last:Math.max(...lane.map(d=>Number(d.date.slice(8))));
  return new Date(Date.UTC(year,month,Math.min(last,anchor))).toISOString().slice(0,10);
}

function fromHistory(calendar,payday,personal) {
  const pattern=calendar.pattern;
  if(personal?.changingJobs || (personal?.payType && personal.payType!=='regular') ||
    !pattern || !Number.isInteger(pattern.count) || pattern.count<3 || payday.hasReversal || payday.sources.length!==1) return null;
  const payer=payday.sources[0];
  if(payer.nextDate!==calendar.nextPayday || payer.cadence!==pattern.cadence ||
    payer.deposits.length!==pattern.count || payer.deposits[0].date!==pattern.lastDate ||
    payer.medianCents!==pattern.amountCents || payer.lowCents!==pattern.lowCents || payer.highCents!==pattern.highCents) return null;
  return {source:'history',incomeCents:pattern.amountCents,lowCents:pattern.lowCents,highCents:pattern.highCents,
    followingDate:followingPayday(calendar.nextPayday,payer)};
}

// A bank can show a paycheck before payday or include a pending credit in its
// available balance. Do not add a plausible match a second time. A coincidental
// small refund should not be confused with one component of a commission check.
function possibleMatch(feed,estimate,date,parts) {
  const since=plus(date,-PAY_DELAY_DAYS);
  // Identified payroll can arrive outside the amount range, especially for
  // variable pay. Bank processing can also leave a credit pending for days.
  if(feed.payday.sources.some(s=>s.deposits.some(d=>d.date>=since))) return true;
  return feed.transactions.some(t=>{
    if(t.accountId!==feed.payday.accountId || t.transfer || t.amountCents>=0 || t.date<since) return false;
    const amount=-t.amountCents;
    if(amount===estimate.incomeCents) return true;
    const category=t.category?.detailed || t.category?.primary || t.category;
    const text=category+' '+t.merchant;
    if(/payroll|paycheck|salary|wages/i.test(text)) return true;
    const inRange=amount>=(estimate.lowCents??estimate.incomeCents) && amount<=(estimate.highCents??estimate.incomeCents);
    return (inRange || parts.includes(amount)) && /commission|bonus/i.test(text);
  });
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

// Preview only. Neither assumed nor entered income is part of today's funds.
// The calendar already accounts for unreflected debits and in-flight bills.
export function paycheckPlan(plan,state,feed,onHold) {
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
  if(possibleMatch(feed,estimate,date,parts))
    return hold('A deposit may already match this estimate. Check your transactions and update the expected pay.');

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
  return {...estimate,date,openingCents,billsCents,essentialsCents,...split,cushionCents,
    marginCents:expected.closingCents-cushionCents,beforePayCents:expected.series.find(d=>d.date===date).lowCents,
    lowBalanceCents:expected.low.lowCents,lowDate:expected.low.date,stressIncomeCents,stressDate,
    stressMarginCents:stressed.closingCents-cushionCents,stressLowCents:stressed.low.lowCents,stressLowDate:stressed.low.date};
}
