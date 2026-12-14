import {materializeRecurring} from './recurring.mjs';
import {detectPayPattern} from './pay-pattern.mjs';

const DAY=86_400_000;
export const FORECAST_DAYS=90;
export const PAY_DELAY_DAYS=3;
const stamp=date=>Date.parse(date+'T00:00:00Z');

// Future estimates belong only to this calculation. Keep them out of the bill
// register, transaction matching, model inputs and persisted household snapshot.
export function futureBills(state,now,today,protectThrough,accountId) {
  if(!state.billTemplates?.length) return [];
  const horizonDays=Math.max(FORECAST_DAYS-1,(stamp(protectThrough)-stamp(today))/DAY);
  const copy={...state,profile:{...state.profile,horizonDays},mandate:null};
  materializeRecurring(copy,now);
  return copy.bills.slice(state.bills.length)
    .filter(b=>b.bankSource===state.planning.source && (!b.bankAccountId||b.bankAccountId===accountId))
    .map(b=>({dueDate:b.dueDate,reservedCents:b.amountCents,label:b.label,estimate:true}));
}

// Cash is reserved as soon as it can leave. The remaining balance on an
// already-issued check is committed today, even if its due date is months away.
export function cashCalendar({today,openingCents,nextPayday,cushionCents,obligations,essentials,transactions,accountId}) {
  const start=stamp(today);
  let previous=0;
  const days=Array.from({length:FORECAST_DAYS},(_,i)=>{
    const date=new Date(start+i*DAY).toISOString().slice(0,10);
    const total=essentials(date);
    const essentialsCents=total-previous;
    previous=total;
    return {date,essentialsCents,billsCents:0,bills:[]};
  });
  for(const b of obligations) {
    if(!b.reservedCents) continue;
    const index=b.inFlight?0:Math.max(0,(stamp(b.dueDate)-start)/DAY);
    if(index>=days.length) continue;
    const entry=days[index];
    entry.billsCents+=b.reservedCents;
    entry.bills.push({label:b.label,amountCents:b.reservedCents,
      kind:b.inFlight?'in flight':b.dueDate<today?'overdue':b.estimate||b.decision==='verify'?'estimate':'due'});
  }
  const pattern=detectPayPattern(transactions,accountId,today,days.at(-1).date);
  return {openingCents,nextPayday,cushionCents,delayDays:PAY_DELAY_DAYS,pattern,days};
}
