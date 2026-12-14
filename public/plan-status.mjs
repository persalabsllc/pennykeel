import {bankAligned} from './bank-refresh.mjs';

const money=n=>Number.isSafeInteger(n) && n>=0;

// The plan funds a share of this month's extras through payday. Counting
// the whole monthly amount a second time would overstate the balance.
export function budgetParts(plan) {
  const p=plan;
  const lateExtras=p.monthlyFunRemainingCents-p.safeToSpendCents;
  const payments=p.billsReservedCents+p.pendingOutflowCents+p.creditPaymentsReservedCents;
  const later=p.futureReserveCents+p.savingsCents+p.investingCents+p.debtCents+lateExtras;
  const parts=[
    {key:'payments',name:'Bills & debits',amount:payments},
    {key:'essentials',name:'Essentials',amount:p.essentialsCents},
    {key:'cushion',name:'Checking cushion',amount:p.cushionCents},
    {key:'later',name:'Goals & later costs',amount:later},
    {key:'extras',name:'Safe for extras',amount:p.safeToSpendCents}
  ];
  const total=parts.reduce((n,row)=>n+row.amount,0);
  if(![p.billsReservedCents,p.pendingOutflowCents,p.creditPaymentsReservedCents,p.futureReserveCents,
      p.savingsCents,p.investingCents,p.debtCents,p.monthlyFunRemainingCents].every(money) ||
    !Number.isSafeInteger(total) || !Number.isSafeInteger(p.availableCents) || !parts.every(row=>money(row.amount)) ||
    ![p.shortfallCents,p.monthlyFunCents,p.monthlyFunSpentCents,lateExtras].every(money) ||
    total!==p.availableCents+p.shortfallCents ||
    p.monthlyFunSpentCents+p.monthlyFunRemainingCents!==p.monthlyFunCents) return null;
  return {parts:parts.filter(row=>row.key!=='later'||row.amount),total,lateExtras};
}

// Resolve the cash decision independently of whether a refresh is needed.
// A current bank record can still require a payday, credit or setup review.
// The plan and all its allocations have to reconcile before displaying advice.
export function spendingStatus({plan:p,state,bank,waiting=false,bankError=false}) {
  const selection=state?.planning;
  if(!selection?.source || !selection.primaryAccountId) return 'setup';
  if(waiting || bankError || !bankAligned(p,bank,selection)) return 'bank';
  if(p.paydayReview || p.forecast?.confirmPayday || bank.payday.newIds?.length) return 'payday';
  if(p.creditHoldReasons?.length) return 'credit';
  if(p.paycheckHold || p.forecast?.incomeHold) return 'income';
  if(!selection.confirmed || p.status!=='ready' || p.issues?.length || !p.forecast?.days?.length) return 'plan';
  return budgetParts(p) ? 'ready' : 'inconsistent';
}
