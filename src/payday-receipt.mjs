import {bankAligned} from '../public/bank-refresh.mjs';

// This is a comparison only. Neither these amounts nor the expected check
// are added to the bank balance or used as input to the spending engine.
const diff=(a,b)=>(Date.parse(a)-Date.parse(b))/86400000;
const valid=n=>Number.isSafeInteger(n) && n>0 && n<=1e11;
function estimate(state,plan,prior) {
  const date=state.profile.nextPayday;
  const manual=state.coach?.income;
  if(manual && manual.date===date) {
    const parts=[manual.baseCents,manual.commissionCents,manual.otherCents];
    const cents=parts.reduce((a,b)=>a+b,0);
    if(valid(cents))return {date,cents,source:'manual',parts};
  }
  const auto=plan?.paycheck;
  if(auto?.source==='history' && auto.date===date && valid(auto.incomeCents))
    return {date,cents:auto.incomeCents,source:'history'};
  // Preserve only the previous unambiguous estimate. A new deposit changes
  // the median, so recomputing from the new feed would move the goalposts.
  const person=state.coach?.personal;
  if(prior?.source==='history' && prior.date===date && !person?.changingJobs &&
    (!person?.payType || person.payType==='regular'))return prior;
  return {date:date??null,cents:null,source:null};
}

function observations(pay) {
  const rows=new Map();
  for(const source of pay.sources)for(const {id,date,amountCents} of source.deposits)
    rows.set(id,{label:source.label,date,amountCents});
  return rows;
}
function book(state,pay) {
  return state.paydayRecord?.accountId===pay.accountId ? state.paydayRecord : {};
}
function combine(rows,ids) {
  const deposits=ids.map(id=>rows.get(id));
  if(!deposits.length || deposits.some(d=>!d || !valid(d.amountCents)))return null;
  return deposits.sort((a,b)=>a.date.localeCompare(b.date));
}
function samePayer(deposits) {
  const label=deposits[0].label;
  return !!label && label!=='Unidentified payroll' && deposits.every(d=>d.label===label);
}
function matchesPayday(rows,deposits,expected) {
  // A previous employer's salary estimate must not follow a new employer.
  if(expected.source==='history' && (!expected.previousId ||
     rows.get(expected.previousId)?.label!==deposits[0].label))return false;
  return !!expected.date && samePayer(deposits) &&
    deposits.every(d=>Math.abs(diff(d.date,expected.date))<=3);
}

function latestReceipt(state,pay,rows,plan) {
  const {latest,upcoming}=book(state,pay);
  const ids=[...new Set(pay.newIds)];
  if(!ids.length)return latest;
  if(latest) {
    // Notices survive multiple refreshes. A draw and commission may also
    // arrive on separate refreshes after the first deposit was reviewed.
    const merged=[...new Set([...latest.ids,...ids])];
    const deposits=combine(rows,merged);
    // A corrected deposit reopens its original comparison, even if the member
    // already saved the following payday.
    const sameReceipt=latest.ids.some(id=>ids.includes(id));
    const split=latest.confirmed && deposits && samePayer(deposits) &&
      deposits[0].date===deposits.at(-1).date &&
      (!state.profile.nextPayday || diff(state.profile.nextPayday,deposits[0].date)>3);
    if(sameReceipt || split) return {...latest,ids:deposits?merged:ids,confirmed:false};
  }
  return {ids,expected:estimate(state,plan,upcoming),confirmed:false};
}

// Retain just one set of references in the sealed live workspace. Always
// resolve its actual values again from the bank's current posted evidence.
export function recordPayday(state,feed,plan,confirmed=false) {
  const pay=feed?.payday;
  if(state.planning.source!=='live' || !pay || !feed.connected || feed.source!=='live' ||
     pay.accountId!==state.planning.primaryAccountId || feed.historyStatus!=='HISTORICAL_UPDATE_COMPLETE')return;
  const record={accountId:pay.accountId};
  const latest=latestReceipt(state,pay,observations(pay),plan);
  if(latest && diff(pay.through,latest.recorded||pay.through)<=60)
    record.latest={...latest,recorded:latest.recorded||pay.through,confirmed:confirmed||latest.confirmed};
  if(!pay.newIds.length && plan?.paycheck?.source==='history')
    record.upcoming={...estimate(state,plan),previousId:pay.sources[0]?.deposits[0]?.id};
  else if(!confirmed && book(state,pay).upcoming?.date===state.profile.nextPayday)
    record.upcoming=book(state,pay).upcoming;
  state.paydayRecord=record;
}

// A late commission or corrected draw can reopen a receipt after the
// next estimate was saved. Only retain that estimate if the entire review
// still belongs to one earlier payday, outside the early-pay window.
export function reviewOfPriorPayday(state,feed) {
  const pay=feed?.payday, next=state.profile.nextPayday;
  if(!pay?.newIds?.length || !feed.connected || feed.source!=='live' || state.planning.source!=='live' ||
    pay.accountId!==state.planning.primaryAccountId || feed.historyStatus!=='HISTORICAL_UPDATE_COMPLETE' ||
    state.separatePay || state.coach?.income?.date!==next || !(next>pay.through))return false;
  const latest=book(state,pay).latest;
  if(!latest?.confirmed || !(latest.expected?.date<next) || !pay.newIds.every(id=>latest.ids.includes(id)))return false;
  const rows=observations(pay), deposits=combine(rows,latest.ids);
  return !!deposits && matchesPayday(rows,deposits,latest.expected) && diff(next,deposits.at(-1).date)>3;
}

export function paydayReport(state,feed,plan) {
  if(!bankAligned(plan,feed,state.planning) || !feed?.payday)return;
  const pay=feed.payday;
  const rows=observations(pay);
  const latest=latestReceipt(state,pay,rows,plan);
  const upcoming=estimate(state,plan);
  const result={asOf:feed.asOf,accountId:pay.accountId,through:pay.through,upcoming,
    status:upcoming.date && upcoming.date<=pay.through?'check':'watching',
    expectedDate:upcoming.date,expectedCents:upcoming.cents,postedCents:null,deltaCents:null,deposits:[],comparable:false};
  if(!latest)return result;
  const deposits=combine(rows,latest.ids);
  if(!deposits || (!pay.newIds.length && !latest.confirmed))return {...result,status:'changed'};
  if(!pay.newIds.length && result.status==='check')return result;
  const last=deposits.at(-1),expected=latest.expected;
  const postedCents=deposits.reduce((n,d)=>n+d.amountCents,0);
  const comparable=matchesPayday(rows,deposits,expected);
  return {...result,status:pay.newIds.length?'review':'confirmed',
    expectedDate:expected.date,expectedCents:expected.cents,estimateSource:expected.source,
    parts:expected.parts,postedCents,deposits:deposits.map(({date,amountCents})=>({date,amountCents})),comparable,
    deltaCents:comparable && valid(expected.cents)?postedCents-expected.cents:null,
    daysFromExpected:comparable?diff(last.date,expected.date):null};
}
