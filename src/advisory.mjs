import {pendingPayroll} from '../public/pay-history.mjs';
import {billStatus} from '../public/bill-status.mjs';
import {holdGuidance} from '../public/bank-refresh.mjs';
import {budgetParts} from '../public/plan-status.mjs';
import {fundedPaymentIds} from './engine.mjs';
import {householdDay} from './recurring.mjs';
import {cashCalendar,futureBills,PAY_DELAY_DAYS} from './forecast.mjs';
import {assumptions,simulate} from '../public/projection.mjs';
import {earlyPayReview,historicalPayOverlap,overlapMessage,paycheckPlan} from './paycheck.mjs';
import {allocateGoals} from './goals.mjs';
import {postedSpending} from './matches.mjs';

const DAY = 86400000;
const dollarsKnown = n => Number.isSafeInteger(n) && n >= 0;
const dayMs = day => Date.parse(day + 'T00:00:00Z');
const iso = date => date.toISOString().slice(0,10);
const plusDays = (day, days) => iso(new Date(dayMs(day) + days * DAY));
const daysBetween = (a,b) => Math.max(1, Math.round((dayMs(b) - dayMs(a)) / DAY) + 1);
const fresh = (stamp, now) => {
  const age = Date.parse(now) - Date.parse(stamp);
  return Number.isFinite(age) && age >= -1000 && age < 15 * 60000;
};
function categoryOf(tx) {
  return String(typeof tx.category === 'object' ? tx.category?.primary : tx.category || '').toUpperCase();
}
function costTrends(transactions, sourceId, today, matches, bills) {
  const month = today.slice(0,7);
  const currentStart = dayMs(month + '-01');
  const previousStart = new Date(currentStart);
  previousStart.setUTCMonth(previousStart.getUTCMonth()-2);
  const coveredDays = Math.round((currentStart-previousStart.getTime())/DAY);
  const matchedIds = new Set(matches.flatMap(m=>(m.matches||[]).map(tx=>tx.id ?? tx.transactionId)));
  const billNames=new Set(bills.map(b=>(b.bankMerchant||b.label).trim().toLowerCase()));
  let oldEssentials=0, firstDay=null, fun=0;
  const funDebits=new Set();
  for(const tx of transactions) {
    if(tx.accountId!==sourceId || tx.pending || tx.transfer || tx.amountCents<=0 || tx.date>today || matchedIds.has(tx.id) ||
      billNames.has((tx.merchant||'').trim().toLowerCase())) continue;
    const cat=categoryOf(tx);
    if(tx.date>=month+'-01' && /ENTERTAINMENT|RECREATION|DINING|RESTAURANT|FUN/.test(cat)) {
      fun+=tx.amountCents;
      funDebits.add(tx.id);
    }
    if(dayMs(tx.date)<previousStart || dayMs(tx.date)>=currentStart) continue;
    if(!firstDay || tx.date<firstDay) firstDay=tx.date;
    if(/GROCER|TRANSPORT|MEDICAL|HEALTH|FUEL|ESSENTIAL/.test(cat)) oldEssentials+=tx.amountCents;
  }
  // Only reverse amounts actually counted against this month's allowance.
  // Credits require complete bank evidence even when a debit lacked a label.
  if(funDebits.size) {
    const {data,refunds}=postedSpending(transactions,today);
    for(const row of data) {
      const debit=refunds.get(row.id);
      if(debit && funDebits.has(debit.id) && !matchedIds.has(row.id)) fun+=row.amountCents;
    }
    fun=Math.max(0,fun);
  }
  const historyDays=firstDay?Math.floor((currentStart-dayMs(firstDay))/DAY):0;
  return {fun, essentialsPerDay:historyDays>=28 && oldEssentials>0?oldEssentials/Math.min(historyDays,coveredDays):null};
}
function split(surplus, goal, savingsBalance, savingsTarget, spent) {
  let left=Math.max(0,surplus);
  // Reconstitute this month's funded discretionary base before calculating its share:
  // spending $10 of fun reduces remaining fun by $10 when all other facts stay fixed.
  const funShare=({stability:.15,balanced:.25,growth:.18}[goal]??.15);
  const fun=Math.min(left, Math.max(0, Math.floor((left+spent)*funShare)-spent));
  left-=fun;
  const replenish=Math.min(left,Math.max(0,savingsTarget-savingsBalance));
  const extra=left-replenish;
  const investing=Math.floor(extra*({stability:0,balanced:.5,growth:.75}[goal]??0));
  return {fun,savings:left-investing,investing};
}

// Check the final allocations against checking, then independently total the
// calendar's debits. No expected deposits participate in either comparison.
function reconciles(plan) {
  const f=plan.forecast;
  if(!budgetParts(plan) || f.openingCents!==plan.availableCents-plan.pendingOutflowCents-plan.creditPaymentsReservedCents ||
    f.cushionCents!==plan.cushionCents) return false;
  let bills=0, essentials=0;
  for(const day of f.days) {
    if(!dollarsKnown(day.billsCents) || !dollarsKnown(day.essentialsCents)) return false;
    if(day.date>plan.protectThrough) continue;
    bills+=day.billsCents;
    essentials+=day.essentialsCents;
  }
  // A distant payday can require more than the 90 visible days of reserves.
  if(f.days.at(-1).date<plan.protectThrough)
    return bills<=plan.billsReservedCents && essentials<=plan.essentialsCents;
  return bills===plan.billsReservedCents && essentials===plan.essentialsCents;
}

function matchesBillAmount(bill,match) {
  const posted=match.postedCents??0;
  const remaining=match.status==='review'?bill.amountCents:Math.max(0,bill.amountCents-posted);
  return dollarsKnown(posted) && dollarsKnown(match.pendingCents??0) &&
    (match.expectedCents??bill.amountCents)===bill.amountCents &&
    (match.remainingCents??remaining)===remaining &&
    (match.status!=='matched' || remaining===0);
}

export async function buildAdvice({state,accounts,feed,credit,now}) {
  const {profile:p,planning}=state, source=planning.source;
  const today=householdDay(now,p.timeZone)||now.slice(0,10);
  const month=today.slice(0,7), monthStart=new Date(dayMs(month+'-01'));
  monthStart.setUTCMonth(monthStart.getUTCMonth()+1);
  const monthEnd=iso(new Date(monthStart.getTime()-DAY));
  const payday=p.nextPayday;
  const validPayday=payday && payday>=today && dayMs(payday)-dayMs(today)<=365*DAY;
  const end=validPayday?payday:plusDays(today,p.horizonDays-1);
  const late=plusDays(end,PAY_DELAY_DAYS);
  const protectThrough=late>monthEnd?late:monthEnd;
  const primary=accounts.find(a=>a.kind==='checking'&&a.id===planning.primaryAccountId);
  const bills=state.bills.filter(b=>b.bankSource===source && (!b.bankAccountId||b.bankAccountId===primary?.id));
  const matches=feed?.matches||[], byBill=new Map(matches.map(m=>[m.billId,m]));
  const trends=costTrends(feed?.transactions||[],primary?.id,today,matches,bills);
  const daily=dollarsKnown(p.essentialsCents)?p.essentialsCents/p.horizonDays:trends.essentialsPerDay;
  const issues=[], recency=[];
  // A known older observation can still drive a what-if. Missing, invalid or
  // future timestamps are hard holds, just like incomplete bank history.
  function checkAge(stamp,message,limit=15*60000,skew=1000) {
    const age=Date.parse(now)-Date.parse(stamp);
    if(!Number.isFinite(age) || age < -skew) issues.push(message);
    else if(age>=limit) recency.push(message);
  }
  if(source==='live' && state.readFailed) {
    issues.push(feed?.historyTooLarge?'The bank history is too large for this review. Check your connection in Accounts.':
      feed?.retryPending?'Waiting for bank activity to refresh.':
      'The last bank update failed. If this continues, check your connection in Accounts.');
  } else if(!source || !primary || !feed?.connected) issues.push('Select and connect a checking account for this plan.');
  checkAge(Number.isSafeInteger(primary?.availableCents)?primary.observedAt:null,'Waiting for a current checking balance.');
  if(source==='plaid'||source==='live') checkAge(feed?.asOf,'Waiting for recent transactions to verify payment matches.');
  if(source==='plaid' && feed?.historyStatus!=='HISTORICAL_UPDATE_COMPLETE') issues.push('Waiting for the first transaction update from your bank.');
  if((source==='plaid'||source==='live') && feed?.providerUpdatedAt)
    checkAge(feed.providerUpdatedAt,'Waiting for a newer transaction update from your bank.',48*3600000,60000);
  if(source==='live' && feed?.connected && (feed.source!==source || feed.payday?.accountId!==primary?.id ||
    feed.payday?.through!==today || !Array.isArray(feed.transactions) || !Array.isArray(feed.payday?.newIds)))
    issues.push('Waiting for a matching update for this checking account.');
  if(!validPayday) issues.push('Confirm your next expected payday.');
  if(state.billProjectionBlocked) issues.push('Monthly bills exceed the 500-bill limit. Open Bills to pause a schedule or remove an unused entry before spending.');
  if(daily===null || !dollarsKnown(p.cushionCents)) issues.push('Confirm essential spending and a checking cushion.');
  if((source==='plaid'||source==='live') && !planning.confirmed) issues.push('Confirm the bills and account selection for this plan.');
  if(source==='live' && (!feed?.providerUpdatedAt || feed.historyStatus!=='HISTORICAL_UPDATE_COMPLETE'))
    issues.push('Waiting for your bank’s complete, verified transaction history.');
  const creditFlags=credit?.connected && (source==='sample'?credit.mode==='demo':source==='plaid'&&credit.mode!=='demo')
    ? (credit.flags||[]).map(f=>({...f,suggestedCents:0})):[];
  const amountAvailable=primary?.availableCents??null;
  // Account for an attached pending debit only up to the amount actually
  // covered by this occurrence. Distinct charges can outlive a full posting.
  const attached=new Set();
  let pendingExcess=0;
  const actions=bills.map(b=>{
    let m=byBill.get(b.id);
    if(m && !matchesBillAmount(b,m)) {
      const message='A bank match does not agree with the current bill amount. Review Bills before paying.';
      if(!issues.includes(message)) issues.push(message);
      m={...m,status:'review',remainingCents:b.amountCents};
    }
    const posted=m?.postedCents||0, pending=m?.pendingCents||0;
    const evidence=billStatus(b,m);
    const matched=m?.status==='matched', returned=['returned','reversed'].includes(m?.status), uncertain=evidence.key==='review' || m?.status==='review';
    const paid=matched || (!returned && !uncertain && b.status==='paid' && b.reflected && !posted && !pending);
    const remaining=paid?0:m?.remainingCents??Math.max(0,b.amountCents-posted);
    const inFlight=pending>0 || (!returned && b.status!=='open');
    // Only subtract pending money that this balance source explicitly includes.
    const pendingRows=(m?.matches||[]).filter(tx=>tx.pending && tx.amountCents>0 && tx.accountId===primary?.id);
    for(const tx of pendingRows) attached.add(tx.id);
    const reflectedAtBank=m?.reflectedPendingCents??pendingRows.reduce((n,tx)=>
      n+(tx.balanceReflected===true?tx.amountCents:0),0);
    const manualReflection=b.status!=='open' && b.reflected && inFlight && !uncertain && !returned;
    // A checkbox can confirm a whole payment in the absence of bank evidence.
    // Once a partial debit appears, protect the unmatched part until it clears.
    const manualLimit=posted || pending ? pendingRows.reduce((sum,tx)=>
      sum+(tx.balanceReflected===false?0:tx.amountCents),0) : remaining;
    const reflected=uncertain || returned ? 0 : Math.min(remaining,manualReflection?manualLimit:reflectedAtBank);
    const reserve=paid?0:Math.max(0,remaining-reflected);
    const unreflected=Math.max(0,pending-reflectedAtBank);
    const covered=manualReflection?Math.max(0,remaining-reflectedAtBank):reserve;
    pendingExcess+=Math.max(0,unreflected-covered);
    let decision='wait', reason='Reserve this amount until its payment window.', status=m?.status||'open';
    if(pending>remaining) {decision='verify';reason='Pending debits exceed the unpaid amount. Check for a duplicate payment before sending more.';}
    else if(paid) {
      // A member may have assigned a larger posted debit. Keep that match and
      // the register's warning about the difference without asking to pay again.
      decision='paid';reason=matched?evidence.detail:'Marked settled by you.';status=matched?'matched':'user_confirmed';
    }
    else if(uncertain || returned || evidence.key==='partial') {decision='verify';reason=evidence.detail;}
    else if(!b.verified || b.requiresReview) {decision='verify';reason='Verify the current statement amount and due date.';}
    else if(inFlight) {reason='A payment is in progress. Wait for posting and avoid a duplicate payment.';if(status==='open')status='in_progress';}
    else if(b.creditAccountId?.startsWith('ledger-')) {
      // A user-entered due date can reserve cash, but the written offer,
      // dispute status or payment may have changed since creating the bill.
      decision='verify';reason='Recheck the written payoff, dispute status and any payment in progress before paying.';
    }
    else if(b.dueDate<=plusDays(today,2)) {
      if(b.dueDate>end) reason='Recheck this bill on payday. Allow time for the payment to arrive.';
      else {decision='pay';reason='The verified bill is due soon and fits the cash plan.';}
    }
    return {billId:b.id,label:b.label,dueDate:b.dueDate,amountCents:b.amountCents,remainingCents:remaining,
      postedCents:posted,pendingCents:pending,reservedCents:reserve,status,priority:b.priority,inFlight,decision,reason};
  }).sort((a,b)=>a.dueDate.localeCompare(b.dueDate)||a.label.localeCompare(b.label));
  const pendingOutflow=pendingExcess+(feed?.transactions||[]).filter(tx=>tx.accountId===primary?.id && tx.pending &&
    tx.amountCents>0 && tx.balanceReflected!==true && !attached.has(tx.id)).reduce((sum,tx)=>sum+tx.amountCents,0);
  let estimates=[];
  if(primary && validPayday && !state.billProjectionBlocked) {
    try {estimates=futureBills(state,now,today,protectThrough,primary.id);}
    catch(error) {
      if(!(error instanceof RangeError)) throw error;
      issues.push('Review monthly bills before planning. The forecast could not include every occurrence.');
    }
  }
  const obligations=actions.concat(estimates);
  const essentials=until=>{
    const days=daysBetween(today,until);
    return dollarsKnown(p.essentialsCents)?Math.ceil(p.essentialsCents*days/p.horizonDays):Math.ceil((daily??0)*days);
  };
  const norm=s=>String(s??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const matchesCredit=(value,creditName)=>{
    const a=norm(value),b=norm(creditName);
    return !!a && !!b && (a===b || Math.min(a.length,b.length)>=5 && (a.includes(b)||b.includes(a)));
  };
  const linkedBills=f=>bills.filter(b=>b.creditAccountId===f.accountId || matchesCredit(b.label,f.label));
  const coversArrears=(f,b)=>{
    if(b.creditAccountId!==f.accountId || !b.verified || b.requiresReview)return false;
    // An old paid installment or a future bill outside the reserve window
    // cannot cover a new arrears notice. A recent bank match can confirm
    // the payment of a bill whose original due date was before the notice.
    const reported=f.reportedOn || credit.asOf || today;
    const since=reported>today?today:reported;
    const match=byBill.get(b.id);
    if(match?.status==='matched')return match.matches?.some(tx=>tx.accountId===primary?.id &&
      !tx.pending && tx.amountCents>0 && tx.date>=since && tx.date<=today);
    return b.dueDate>=since && b.dueDate<=protectThrough;
  };
  const creditHoldReasons=creditFlags.filter(f=>f.type==='past_due' &&
    !linkedBills(f).some(b=>coversArrears(f,b))).map(f=>
      'Confirm the amount needed to bring '+f.label+' current and add it as a linked bill before allocating extra cash.');
  const transactions=feed?.transactions||[];
  // Keep an externally sent payment in the cash plan until bank evidence accounts for it.
  let creditPaymentsReservedCents=0;
  const usedDebits=new Set();
  for(const f of creditFlags.filter(f=>f.status==='payment_sent')) {
    const sentDay=householdDay(f.sentAt,p.timeZone);
    if(!dollarsKnown(f.sentAmountCents) || !f.sentAmountCents || !sentDay || sentDay>today) {
      creditHoldReasons.push('Confirm the sent payment amount and bank posting for '+f.label+'.');
      continue;
    }
    const linked=linkedBills(f).filter(b=>b.creditAccountId===f.accountId);
    const linkedIds=new Set(linked.map(b=>b.id));
    for(const a of actions.filter(a=>linkedIds.has(a.billId)&&a.decision!=='paid')) {
      a.inFlight=true;a.decision='wait';
      a.reason='You already sent a payment. Wait for the bank and collector to confirm it before sending more.';
    }
    const linkedDebits=new Set(matches.filter(m=>linkedIds.has(m.billId)&&!['review','returned','reversed'].includes(m.status))
      .flatMap(m=>(m.matches||[]).map(tx=>tx.id)));
    const possible=transactions.filter(tx=>tx.accountId===primary?.id && tx.amountCents===f.sentAmountCents &&
      tx.date>=sentDay && tx.date<=today && !tx.transfer && !usedDebits.has(tx.id) &&
      (linkedDebits.has(tx.id)||norm(f.label) && norm(tx.merchant)===norm(f.label)) &&
      !transactions.some(r=>r.reversalOf===tx.id || r.amountCents===-tx.amountCents &&
        r.date>=tx.date && matchesCredit(r.merchant,f.label)));
    const observed=possible.length===1?possible[0]:null;
    // An unmatched unreflected pending debit is accounted for by pendingOutflow.
    if(observed && (!observed.pending || observed.balanceReflected===true || !attached.has(observed.id))) {
      usedDebits.add(observed.id);continue;
    }
    const priorReserve=actions.filter(a=>linkedIds.has(a.billId)).reduce((sum,a)=>sum+a.reservedCents,0);
    creditPaymentsReservedCents+=Math.max(0,f.sentAmountCents-priorReserve);
  }
  // Include credit payments marked in flight above, regardless of due date.
  const protectedBills=obligations.filter(a=>a.inFlight||a.dueDate<=protectThrough);
  const billsReservedCents=protectedBills.reduce((n,a)=>n+a.reservedCents,0);
  const openingCents=(amountAvailable??0)-pendingOutflow-creditPaymentsReservedCents;
  const cashAfterEssentials=openingCents-essentials(protectThrough)-(p.cushionCents??0);
  const protectedSurplus=cashAfterEssentials-billsReservedCents;
  const savingBalances=accounts.filter(a=>a.kind==='savings');
  const hasSavings=savingBalances.length>0 && savingBalances.every(a=>dollarsKnown(a.availableCents)&&fresh(a.observedAt,now)) &&
    (planning.savingsAccountIds||[]).every(id=>savingBalances.some(a=>a.id===id));
  const totalSaved=hasSavings?savingBalances.reduce((sum,a)=>sum+a.availableCents,0):0;
  const target=(p.cushionCents??0)+(daily??0)*30*({stability:3,balanced:2,growth:1}[p.goal]||3);
  const calendar=issues.length || creditHoldReasons.length ? null : cashCalendar({
    today,openingCents,nextPayday:payday,cushionCents:p.cushionCents,obligations,essentials,
    transactions:feed.transactions||[],accountId:primary.id
  });
  // Forecasts can only reduce the allocation from already-available funds.
  // With no reliable pattern the short-term reserve still applies in full.
  const newPay=!!feed?.payday?.newIds?.length;
  if(calendar && newPay) calendar.confirmPayday=true;
  const personal=state.coach?.personal;
  const manualPay=!!(state.coach?.income || personal?.changingJobs || personal?.payType && personal.payType!=='regular');
  const pendingPay=pendingPayroll(feed?.transactions,primary?.id,today);
  if(calendar && (pendingPay || !manualPay && historicalPayOverlap(calendar,feed,primary.id))) calendar.incomeHold=true;
  const pay=calendar && assumptions(calendar);
  const forecast=recency.length ? null : calendar;
  issues.push(...recency);
  const overlap=forecast && earlyPayReview(state,forecast,feed);
  const paydayReview=newPay || !!(pay?.early && !overlap?.confirmed);
  const historyStress=forecast && pay.amountCents ? simulate(forecast,{...pay,scenario:'stress'}) : null;
  // Keep the existing downside cap and early-pay guard even if a new job
  // makes past pay unreliable. Never project that employer's checks in the
  // UI or briefing. A confirmed schedule change only authorizes one check.
  if(calendar && manualPay) {
    calendar.pattern=null;
    calendar.manualPay=true;
    if(paydayReview) calendar.confirmPayday=true;
    if(overlap?.confirmed) calendar.separatePay=true;
  }
  const plan={source,status:issues.length?'hold':'ready',engine:'policy',asOf:now,observedAt:primary?.observedAt??null,
    periodEnd:end,month,providerUpdatedAt:feed?.providerUpdatedAt??null,transactionsSyncedAt:feed?.asOf??null,
    availableCents:amountAvailable,forecast,paydayReview,creditHoldReasons,issues};
  if(overlap && !overlap.confirmed) plan.paydayOverlap={date:overlap.date,lastDate:overlap.lastDate};
  let previewStress;
  if(calendar?.incomeHold) plan.paycheckHold=pendingPay?
    'A payroll deposit is pending. I’ll wait for it to post before updating spending guidance.':overlapMessage;
  else if(forecast && !paydayReview) {
    const preview=paycheckPlan(plan,state,feed,message=>{
      plan.paycheckHold=message;
      forecast.incomeHold=true;
    },result=>{previewStress=result;});
    if(preview) plan.paycheck=preview;
  }
  // A saved estimate may tighten this limit through the following payday.
  // Neither that estimate nor any historical check can release current funds.
  const canAdvise=!!forecast && !paydayReview && !plan.paycheckHold;
  const safeBase=canAdvise ?
    Math.max(0,Math.min(protectedSurplus,historyStress?.headroomCents??Infinity,previewStress?.headroomCents??Infinity)):0;
  const futureReserveCents=forecast?Math.max(0,protectedSurplus-safeBase):0;
  const stress=plan.paycheckHold?null:manualPay?(previewStress?.breach?previewStress:null):historyStress;
  const eligibleCredit=[];
  const recent=plusDays(today,-30);
  for(const f of creditFlags) {
    if(f.type!=='collection')continue;
    const linked=linkedBills(f);
    if(f.status==='verified' && !f.disputed) {
      // Bank dates are local calendar days. Re-verification must not erase a
      // pending debit or a recent matching payoff from the safety check.
      const verifiedDay=householdDay(f.verifiedAt,p.timeZone);
      if(!verifiedDay || verifiedDay>today || verifiedDay<recent || !dollarsKnown(f.amountCents) || !f.amountCents) {
        f.status='needs_verification';
        f.message='Check the current payoff and collector before considering a payment.';
      } else if(transactions.some(tx=>tx.accountId===primary?.id && tx.amountCents>0 &&
          !tx.transfer && matchesCredit(tx.merchant,f.label) &&
          (tx.pending || tx.date>=verifiedDay || tx.amountCents===f.amountCents && tx.date>=recent))) {
        f.message='A checking debit may be this collection payment. Confirm receipt with the collector before sending more.';
        f.status='possible_payment';
      } else if(creditFlags.some(other=>other.status==='payment_sent' && matchesCredit(other.label,f.label))) {
        f.message='A payment to this collector is in progress. Check which account it covers.';
        f.status='possible_payment';
      } else if(!linked.length)eligibleCredit.push(f);
    }
    // A second path through Bills must not prompt a duplicate payment.
    if(f.status==='verified' && !f.disputed)continue;
    for(const b of linked) {
      const action=actions.find(a=>a.billId===b.id);
      if(action?.decision==='pay') {
        action.decision='verify';
        action.reason='Check the collection and any payment in progress before paying this bill.';
      }
    }
  }
  const risk=creditFlags.some(f=>f.type==='past_due' || f.type==='collection'&&
    (f.disputed || !['verified','payment_sent'].includes(f.status)));
  // Use the same protected bills and living costs as Budget. A due date
  // controls timing, never permission to spend a future paycheck.
  const funded=canAdvise?fundedPaymentIds(protectedBills,cashAfterEssentials):new Set();
  for(const a of actions) {
    if(a.decision!=='pay' || funded.has(a.billId)) continue;
    a.decision='wait';
    a.reason=canAdvise?'Protected cash is insufficient for this payment.':
      plan.paycheckHold || (paydayReview?'Review recent deposits in Payday manager before paying.':
        'Payment guidance is on hold until your plan is current.');
  }
  Object.assign(plan,{
    ...(calendar && !forecast && source==='live' ? {previewOnly:true,previewForecast:calendar} : {}),
    protectThrough,delayDays:PAY_DELAY_DAYS,futureReserveCents,
    stressLow:stress?{date:stress.low.date,amountCents:stress.low.lowCents,firstBreach:stress.breach?.date??null}:null,
    cushionCents:p.cushionCents,essentialsCents:daily===null?null:essentials(protectThrough),
    essentialsBasis:dollarsKnown(p.essentialsCents)?'household':'categorized_history',billsReservedCents,pendingOutflowCents:pendingOutflow,creditPaymentsReservedCents,shortfallCents:amountAvailable===null||daily===null||p.cushionCents===null?0:Math.max(0,-protectedSurplus),
    actions,creditFlags});
  // Goals move integer cents between already funded categories. Validate
  // those inputs before allocating, then check the resulting split as well.
  const mismatch='The budget totals do not match checking and the cash forecast. Review your bills and balances before spending.';
  const allocate=debtCents=>{
    const allocation=split(safeBase-debtCents,p.goal,totalSaved,Math.ceil(target),trends.fun);
    if(risk || !hasSavings) {allocation.savings+=allocation.investing;allocation.investing=0;}
    const monthlyRemaining=allocation.fun;
    const spendNow=end<monthEnd?Math.floor(monthlyRemaining*daysBetween(today,end)/daysBetween(today,monthEnd)):monthlyRemaining;
    const result={...plan,debtCents,
      safeToSpendCents:spendNow,monthlyFunCents:trends.fun+monthlyRemaining,monthlyFunSpentCents:trends.fun,
      monthlyFunRemainingCents:monthlyRemaining,savingsCents:allocation.savings,investingCents:allocation.investing};
    if(canAdvise && !reconciles(result)) return holdGuidance(result,mismatch);
    allocateGoals(state,result,today);
    return result.goalFunding && !budgetParts(result) ? holdGuidance(result,mismatch) : result;
  };
  const baseline=allocate(0);
  if(!canAdvise || baseline.status!=='ready' || !eligibleCredit.length)return baseline;
  // This fictional report has no scoring-model evidence. Prefer the smallest
  // complete payoff after preserving each funded goal. Never suggest a partial.
  const available=safeBase-(baseline.goalFunding?.protectedCents??0);
  const first=eligibleCredit.sort((a,b)=>a.amountCents-b.amountCents ||
    a.label.localeCompare(b.label) || a.accountId.localeCompare(b.accountId))[0];
  if(first.amountCents>available)return baseline;
  const result=allocate(first.amountCents);
  if(result.status==='ready')first.suggestedCents=first.amountCents;
  return result;
}
