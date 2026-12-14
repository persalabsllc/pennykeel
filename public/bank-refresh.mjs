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

// The plan and feed arrive in separate requests. They must refer to the same
// account and bank update, even if another tab is refreshing the workspace.
export function bankAligned(plan,feed,selection) {
  return !!(selection?.primaryAccountId && feed?.connected && !plan?.previewOnly &&
    selection.source===plan?.source && feed.source===selection.source &&
    feed.payday?.accountId===selection.primaryAccountId &&
    (feed.asOf??null)===(plan?.transactionsSyncedAt??null) &&
    (feed.providerUpdatedAt??null)===(plan?.providerUpdatedAt??null) &&
    bankLifetime(plan,feed)>0);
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

// Also expire an already-open plan if the device slept through the timer.
// Never carry a spending decision into a saved-data preview.
export function holdForUpdate(p, allowPreview) {
  if (!p) return p;
  return {...p, status:"hold", previewOnly:true,
    previewForecast:allowPreview ? p.previewForecast ?? p.forecast : null,
    forecast:null, paycheck:null, paycheckHold:null, stressLow:null, modelReason:null, safeToSpendCents:0,
    savingsCents:0, investingCents:0, debtCents:0, monthlyFunRemainingCents:0,
    monthlyFunCents:p.monthlyFunSpentCents, futureReserveCents:0,
    creditFlags:p.creditFlags?.map(f=>({...f, suggestedCents:0})),
    actions:p.actions?.map(a=>a.decision==="pay"
      ? {...a, decision:"wait", reason:"Waiting for current bank data."} : a)};
}
