import {localDate} from './saving.mjs';

// The bank can replace a pending row, edit a charge or drop an old record
// without changing the length of the list or the item update timestamp.
function sameTransactions(before,after) {
  if(before.length!==after.length) return false;
  const rows=new Map(before.map(tx=>[tx.id,tx]));
  const fields=['accountId','date','amountCents','merchant','pending','pendingTransactionId','category','transfer'];
  for(const tx of after) {
    const old=rows.get(tx.id);
    if(!old || fields.some(key=>old[key]!==tx[key])) return false;
    rows.delete(tx.id);
  }
  return !rows.size;
}

export function bankCheckMessage(before,feed,timeZone='UTC') {
  if(feed?.source==='sample') return 'Sample plan recalculated.';
  const complete=b=>b?.connected && b.asOf && b.historyStatus==='HISTORICAL_UPDATE_COMPLETE' &&
    b.payday?.accountId && Array.isArray(b.transactions);
  if(!complete(feed)) return 'Waiting for complete transaction history.';
  const comparable=complete(before) && before.source===feed.source && before.payday.accountId===feed.payday.accountId;
  const change=!comparable ? 'Transactions checked.' :
    sameTransactions(before.transactions,feed.transactions) ? 'No transaction changes.' : 'Transaction list changed.';
  const at=Date.parse(feed.providerUpdatedAt);
  const stamp=Number.isFinite(at) ? ' Plaid last updated transactions '+new Intl.DateTimeFormat('en-US',{
    timeZone:timeZone || 'UTC',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'
  }).format(at)+'.' : '';
  return 'Balance checked. '+change+stamp;
}

// Keep the server and the visible tab on the same bank update schedule.
// A missing budget or payday is a setup issue. It never triggers more bank reads.
const minute = 60000;
export function bankLifetime(plan, feed) {
  if (!plan?.source || !Number.isSafeInteger(plan.availableCents)) return 0;
  const now = Date.parse(plan.asOf);
  function remaining(stamp, limit = 15 * minute, skew = 1000) {
    const age = now - Date.parse(stamp);
    if (!Number.isFinite(age) || age < -skew) return 0;
    return Math.max(0, limit - Math.max(0, age));
  }
  const balance = remaining(plan.observedAt);
  if (plan.source === "sample") return balance;
  if (!feed?.connected || feed.source !== plan.source || feed.asOf !== plan.transactionsSyncedAt ||
      feed.providerUpdatedAt !== plan.providerUpdatedAt) return 0;
  if (feed.historyStatus !== "HISTORICAL_UPDATE_COMPLETE") return 0;
  const provider = plan.source === "plaid" && !feed.providerUpdatedAt
    ? Infinity : remaining(feed.providerUpdatedAt, 48 * 60 * minute, minute);
  return Math.min(balance, remaining(feed.asOf), provider);
}

// A bank record belongs to a specific account, observation and household day.
// Verify that relationship even on a restored or partially loaded screen.
export function bankAligned(plan,feed,selection) {
  return !!(selection?.primaryAccountId && feed?.connected && !plan?.previewOnly &&
    selection.source===plan?.source && feed.source===selection.source &&
    feed.payday?.accountId===selection.primaryAccountId &&
    (!plan.forecast?.days?.[0]?.date || !feed.payday.through || plan.forecast.days[0].date===feed.payday.through) &&
    (feed.asOf??null)===(plan?.transactionsSyncedAt??null) &&
    (feed.providerUpdatedAt??null)===(plan?.providerUpdatedAt??null) &&
    bankLifetime(plan,feed)>0);
}

// A midnight rollover changes which bills are due and the forecast window.
// Use the server's instant and the household's time zone, even on a phone
// traveling elsewhere. A saved-plan read is sufficient until the bank ages out.
export function planLifetime(plan,feed,state) {
  if(!bankAligned(plan,feed,state?.planning)) return 0;
  const ttl=bankLifetime(plan,feed);
  const at=Date.parse(plan.asOf);
  const format=new Intl.DateTimeFormat('en-US',{timeZone:state.profile?.timeZone || 'UTC',dateStyle:'short'});
  const day=format.format(at);
  if(format.format(at+ttl)===day) return ttl;
  let lo=0,hi=ttl;
  while(hi-lo>1) {
    const mid=Math.floor((lo+hi)/2);
    if(format.format(at+mid)===day) lo=mid;
    else hi=mid;
  }
  return hi;
}

export function canUpdate(state, pilot) {
  const p = state?.planning;
  if (!p?.confirmed || !p.primaryAccountId || pilot?.disconnectPending) return false;
  if (p.source === "live") return !!pilot?.live?.enabled && ["selected","active"].includes(pilot.live.phase);
  return p.source === "plaid" || (p.source === "sample" && !!state.connection?.enabled);
}

export const retryDelay = failures => minute * [1, 2, 5, 15][Math.min(3, failures)];

export function bankUpdateMessage(feed, {enabled, retry, retryAt}, now = Date.now()) {
  if (feed?.historyTooLarge) return "Your bank history exceeds the review’s storage limit. See Accounts for connection details.";
  if (!enabled) return "Automatic updates are paused. Check your connection in Accounts.";
  if (feed?.retryPending && !feed.connected) {
    if (!retry || retryAt <= now) return "Bank update interrupted. Spending guidance is paused while we retry.";
    const when = retryAt - now <= minute ? "in about a minute"
      : "at " + new Date(retryAt).toLocaleTimeString("en-US", {hour:"numeric", minute:"2-digit"});
    return `Bank update interrupted. Spending guidance is paused. We’ll retry ${when} while PennyKeel is open.`;
  }
  if (retry) {
    const message=!feed?.connected || !feed?.asOf ? "Waiting for bank activity." :
      feed.historyStatus!=="HISTORICAL_UPDATE_COMPLETE" ? "Waiting for complete transaction history." :
      "Waiting for a newer bank update.";
    const when=retryAt>now ? " at "+retryTime(retryAt) : "";
    return message+" We’ll retry"+when+" while PennyKeel is open.";
  }
  return !feed?.asOf ? "Loading your bank activity automatically…"
    : "Updating bank data automatically. You can keep browsing your saved information.";
}

const retryTime=stamp=>new Date(stamp).toLocaleTimeString("en-US",{hour:"numeric",minute:"2-digit"});

// Chat has room for one compact update. Keep a full notice when the
// connection itself needs attention, or automatic updates are disabled.
export function chatUpdateLabel(feed,{enabled,running,retryAt},now=Date.now()) {
  if(!enabled || !feed?.connected || !feed.asOf || feed.historyTooLarge ||
     feed.historyStatus!=="HISTORICAL_UPDATE_COMPLETE")return "";
  return !running && retryAt>now+2000 ? "Checking · Retry at "+retryTime(retryAt) : "Updating checking…";
}

// The server and browser both strip recommendations when the evidence
// behind a cash decision is unavailable or fails reconciliation.
export function holdGuidance(p,reason) {
  if (!p) return p;
  return {...p, status:"hold", issues:[reason], previewOnly:false, previewForecast:null,
    forecast:null, goalFunding:null, paycheck:null, paycheckHold:null, stressLow:null, modelReason:null, safeToSpendCents:0,
    savingsCents:0, investingCents:0, debtCents:0, monthlyFunRemainingCents:0,
    monthlyFunCents:p.monthlyFunSpentCents, futureReserveCents:0,
    creditFlags:p.creditFlags?.map(f=>({...f, suggestedCents:0})),
    actions:p.actions?.map(a=>a.decision==="pay"
      ? {...a, decision:"wait", reason} : a)};
}

// Only a coherent, same-account snapshot may support a saved-data preview.
export function holdForUpdate(p,allowPreview) {
  if(!p) return p;
  return {...holdGuidance(p,"Waiting for current bank data."), issues:p.issues,previewOnly:true,
    previewForecast:allowPreview ? p.previewForecast ?? p.forecast : null};
}

// A check can succeed without a newer Plaid update. Neither timestamp is
// the date of the latest transaction in the selected accounts.
export function transactionTiming(bank,timeZone='UTC') {
  const updated=Date.parse(bank?.providerUpdatedAt);
  const today=bank?.payday?.through || localDate({timeZone});
  const previousDay=Number.isFinite(updated) && localDate({timeZone},updated)<today;
  let latestDate=null;
  for(const tx of bank?.transactions || []) {
    if(tx.date && (!latestDate || tx.date>latestDate)) latestDate=tx.date;
  }
  return {previousDay,latestDate};
}
