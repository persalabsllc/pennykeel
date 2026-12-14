import {bankLifetime} from '../public/bank-refresh.mjs';
import {householdDay} from './recurring.mjs';

const DAY=86_400_000;
const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const dollars=cents=>currency.format(cents/100);
const calendar=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const dateLabel=day=>calendar.format(Date.parse(day));
const positive=cents=>Number.isSafeInteger(cents) && cents>0;
const daysApart=(a,b)=>(Date.parse(a)-Date.parse(b))/DAY;

// Evaluate a single household snapshot. Keys are internal event identities.
// Only the signed-in inbox gets text, never a push payload or a log.
export function alertCandidates({state,plan,feed,now}) {
  const {source,primaryAccountId,confirmed}=state.planning||{};
  const today=householdDay(now,state.profile?.timeZone);
  if(!confirmed || !primaryAccountId || !today || !['live','plaid','sample'].includes(source) ||
    plan?.source!==source || feed?.source!==source) return [];

  const alerts=[];
  function add(kind,event,title,detail,view,priority='normal') {
    const key=JSON.stringify([source,primaryAccountId,kind,event]);
    alerts.push({key,kind,title,detail,view,priority});
  }

  const {payday}=feed;
  if(payday?.accountId!==primaryAccountId || payday.through!==today) return [];
  const providerAge=Date.parse(now)-Date.parse(feed.providerUpdatedAt);
  const syncAge=Date.parse(now)-Date.parse(feed.asOf);
  const incomplete=Date.parse(now)-Date.parse(state.historyIncompleteSince)>=2*DAY;
  const delayed=providerAge>=2*DAY || syncAge>=2*DAY || incomplete;
  const failed=state.readFailed || !feed.connected;
  if(source!=='sample' && (failed || delayed)) {
    if(source==='live' && state.readFailed && feed.retryPending && !delayed) return [];
    // A successful activity import can advance during a balance outage.
    // Keep one notification identity until the failed read has recovered.
    const event=feed.historyTooLarge?'capacity':failed && state.bankFailureSince?['failed',state.bankFailureSince]:
      incomplete?['incomplete',state.historyIncompleteSince]:feed.providerUpdatedAt||null;
    add('connection',event,failed?'Bank update failed':'Bank activity is delayed',
      feed.historyTooLarge?'The bank history exceeds this review’s storage limit. Check your connection in Accounts.':
        'The plan is on hold. Check your bank connection in Accounts.','accounts','high');
    return alerts;
  }
  // An activity-only callback deliberately clears the balance. Only warn for
  // a genuinely old bank timestamp or a sustained missing balance on full reads.
  const balanceStamp=state.balanceMissingSince || plan.observedAt;
  if(source==='live' && Date.parse(now)-Date.parse(balanceStamp)>=2*DAY)
    add('connection',['balance',balanceStamp],'Checking balance is delayed',
      'Spending guidance is paused. Check your bank connection in Accounts.','accounts','high');
  // Calendar reminders can use the last complete activity read for one day.
  // Only the stricter balance and transaction check below allows cash guidance.
  const providerRequired=source==='live' || !!feed.providerUpdatedAt;
  if(!feed.connected || plan.transactionsSyncedAt!==feed.asOf || plan.providerUpdatedAt!==feed.providerUpdatedAt ||
    ![feed.transactions,feed.matches,payday.newIds,payday.sources,state.bills,plan.actions].every(Array.isArray) ||
    (source!=='sample' && (feed.historyStatus!=='HISTORICAL_UPDATE_COMPLETE' ||
      !(syncAge>=-1000 && syncAge<DAY) || (providerRequired && !(providerAge>=-60_000))))) return [];
  const evidenceDate=feed.providerUpdatedAt || feed.asOf;
  const stamp=source!=='sample' && Date.parse(now)-Date.parse(evidenceDate)>=15*60_000 ?
    ' Bank activity as of '+new Intl.DateTimeFormat('en-US',{timeZone:state.profile.timeZone,
      month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(Date.parse(evidenceDate))+'.' : '';

  // The pay detector has already removed reversals and transfers. Intersect
  // its evidence with the post-baseline IDs and the actual posted credits.
  const posted=new Map(feed.transactions.filter(t=>t.accountId===primaryAccountId && t.pending===false &&
    !t.transfer && t.date<=today).map(t=>[t.id,t]));
  const deposits=new Map(payday.sources.flatMap(s=>s.deposits.map(d=>[d.id,d])));
  for(const id of new Set(payday.newIds)) {
    const credit=posted.get(id), d=deposits.get(id);
    if(!credit || !d || d.date!==credit.date || !positive(d.amountCents) || d.amountCents!==-credit.amountCents ||
      daysApart(today,d.date)>7) continue;
    // Corrections need a distinct delivery/read key even when the bank keeps
    // its original transaction ID. The key is hashed before leaving the server.
    const corrected=state.feedCache?.paydayCorrections?.includes(id);
    const event=corrected?[id,state.feedCache.paydayBaseline?.versions?.[id]]:id;
    add('payday',event,corrected?'Paycheck updated':'Paycheck posted',
      (corrected?'Your bank updated the payroll deposit dated ':'Your bank shows a payroll deposit on ')+
      dateLabel(d.date)+'. Review your next payday.','payday');
  }
  const matches=new Map(feed.matches.map(m=>[m.billId,m]));
  const bills=new Map(state.bills.filter(b=>b.bankSource===source &&
    (!b.bankAccountId || b.bankAccountId===primaryAccountId)).map(b=>[b.id,b]));
  for(const action of plan.actions) {
    const bill=bills.get(action.billId), match=matches.get(action.billId);
    if(!bill || !match || match.pendingCents!==0 || match.reviewIds?.length!==0) continue;
    if(match.status==='matched' && action.status==='matched' && action.decision==='paid') {
      const debits=match.matches.map(t=>posted.get(t.id));
      if(!debits.every(t=>t && positive(t.amountCents)) ||
        !debits.some(t=>daysApart(today,t.date)<=7) ||
        debits.reduce((total,t)=>total+t.amountCents,0)!==bill.amountCents) continue;
      add('paid',bill.id,'Bill payment matched',bill.label+' matches '+dollars(bill.amountCents)+
        ' in posted debits. Check with the biller to confirm receipt.','bills');
      continue;
    }
    const days=daysApart(bill.dueDate,today);
    if(bill.status!=='open' || action.inFlight || !['open','partial'].includes(match.status) ||
      !positive(action.remainingCents) || !(days>=0 && days<=3)) continue;
    const timing=days===0?'today':days===1?'tomorrow':'on '+dateLabel(bill.dueDate);
    const note=bill.verified && !bill.requiresReview ? dollars(action.remainingCents)+' left on the bill.' :
      'Check the current amount with your biller.';
    add('due',bill.id,'Bill due '+timing,bill.label+' · '+note+stamp,'bills',days<=1?'high':'normal');
  }

  // A transaction can be verifiable even when the plan still needs a fresh
  // balance or a payday confirmation. Hold every cash-dependent suggestion.
  if(plan.status!=='ready' || plan.previewOnly || plan.paydayReview || payday.newIds.length ||
    plan.paycheckHold || plan.forecast?.incomeHold || plan.creditHoldReasons?.length ||
    plan.issues?.length || plan.forecast?.days?.[0]?.date!==today ||
    !bankLifetime({...plan,asOf:now},feed)) return alerts;

  if(positive(plan.shortfallCents)) {
    add('shortfall',plan.periodEnd,'Possible cash shortfall','Without another deposit, you’re '+
      dollars(plan.shortfallCents)+' short of covering bills, essentials and your cushion through '+
      dateLabel(plan.protectThrough)+'.','forecast','high');
  } else if(plan.stressLow?.firstBreach) {
    add('shortfall',plan.periodEnd,'Your cushion could be at risk',
      'If the next paycheck is late and smaller, checking could drop below your cushion on '+
      dateLabel(plan.stressLow.firstBreach)+'.','forecast','high');
  } else {
    const {monthlyFunCents:budget,monthlyFunRemainingCents:left,monthlyFunSpentCents:spent}=plan;
    if(positive(budget) && positive(spent) && left>=0 && left+spent===budget && left*5<=budget) {
      add('spending',plan.month,left?'Spending allowance is running low':'Spending allowance used up',
        dollars(left)+' of '+dollars(budget)+' remains for fun this month.','plan');
    }
    if(positive(plan.savingsCents) && !plan.actions.some(a=>a.decision==='verify')) {
      add('savings',plan.periodEnd,'Room for savings','Your plan suggests setting aside '+
        dollars(plan.savingsCents)+' after bills, essentials and your cushion.','plan');
    }
  }
  return alerts;
}
