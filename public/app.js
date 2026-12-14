import {dock,logo,todayPage,morePage,orb,dueNow,dueSheet} from "./mobile.mjs";
import {analystForm,privacyPage} from "./ai-privacy.mjs";
import {activityPage,wireActivity} from "./activity.mjs";
import {autopayPage,wireAutopay} from "./autopay.mjs";
import {penneyPage,wirePenney,submitQuestion,clearPenney,recheckAfterPay} from "./penney.mjs";
import {budgetPage,wireBudget} from "./budget.mjs";
import {creditView,targetResult} from "./credit-view.mjs";
import {billKey,creditDay,creditSummary,payoffRoom} from "./credit-plan.mjs";
import {ledgerEditor,wireLedgerEditor,ledgerFields} from "./credit-editor.mjs";
import {outlookPage,wireOutlook} from "./outlook.mjs";
import {roadmapPage} from "./roadmap.mjs";
import {goalEditor,reserveEditor,wireGoalEditor,goalFields} from "./saving.mjs";
import {billStatus,billRegister,billTimeline} from "./bill-status.mjs";
import {alertBell,alertsPage,alertPrefs,alertPreview,deviceStatus,setupPush,sameDevice,subscribePush,unsubscribePush} from "./alerts.mjs";
import {spendingStatus} from "./plan-status.mjs";
import {monthlyPayHistory} from "./pay-history.mjs";
import {monthlyForecast,paydayPage,paydayPreview} from "./payday.mjs";
import {coachEditor,wireCoachEditor,coachValues} from "./coach-editor.mjs";
import {address,paycheckBrief} from "./coach-voice.mjs";
import {pilotPage} from "./pilot.mjs";
import {livePanel,picker} from "./live-setup.mjs";
import {canUpdate,bankLifetime,planLifetime,bankAligned,holdForUpdate,retryDelay,bankUpdateMessage,chatUpdateLabel,bankCheckMessage,transactionTiming} from "./bank-refresh.mjs";
import {forecastPage,wireForecast,applyPurchase,captureForecast,restoreForecast} from "./forecast.mjs";
import {spendingPage,wireSpending,alreadyTracked} from "./spending.mjs";

const brandName = "PennyKeel";
const app = document.getElementById("app");
const editor = document.getElementById("editor");
const notice = document.getElementById("notice");
const views = {
  plan: "Today",
  penney: "Penney",
  budget: "Budget",
  outlook: "Breathing room",
  roadmap: "Goals & savings",
  details: "Full cash plan",
  more: "More",
  privacy: "AI privacy",
  autopay: "Payment practice",
  payday: "Payday manager",
  alerts: "Alerts",
  forecast: "Forecast",
  bills: "Bills",
  pilot: "60-day review",
  spending: "Spending",
  activity: "Transactions",
  credit: "Credit",
  collections: "Collections",
  monitor: "Sample credit monitor",
  accounts: "Accounts",
};
const statuses = {
  open: "Unpaid",
  scheduled: "Already scheduled",
  issued: "Check issued",
  submitted: "Submitted",
  paid: "Paid",
};
const priorities = { essential: "Essential", normal: "Standard" };
const goals = {
  stability: "Build stability",
  balanced: "Balance my goals",
  growth: "Prioritize growth",
};
const recommendations = {
  pay: "Pay by due date",
  wait: "Wait",
  verify: "Review first",
  paid: "Payment accounted for",
};
const usdFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const usd = (n) =>
  Number.isSafeInteger(n) ? usdFormat.format(n / 100) : "Unavailable";
const dollars = (n) => (Number.isSafeInteger(n) ? (n / 100).toFixed(2) : "");
const cents = (n) => Math.round(Number(n) * 100);
const esc = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const idAttr = (id) => 'data-id="' + esc(id) + '"';
const entries = (options, value) =>
  Object.entries(options)
    .map(
      ([key, label]) =>
        `<option value="${esc(key)}"${key === value ? " selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
const action = (key, label, style = "quiet", attrs = "") =>
  `<button type="button" class="${style}" data-action="${key}" ${attrs}>${esc(label)}</button>`;
const nav = (key, label, style = "quiet") =>
  action("nav", label, style, 'data-view="' + key + '"');
const badge = (label) => `<span class="pill">${esc(label)}</span>`;
const mark = `<span class="brand">${logo}${esc(brandName)}</span>`;
const section = (title, content) =>
  `<section class="panel"><h2>${esc(title)}</h2>${content}</section>`;
const note = (text) => `<p class="panelintro">${esc(text)}</p>`;
const line = (label, value) =>
  `<div class="value-line"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`;
const list = (items, empty) =>
  items.length ? '<ul class="list">' + items.join("") + "</ul>" : note(empty);
const err = '<p class="err" role="alert" data-form-error></p>';
const btns = (text) =>
  err +
  `<div class="actions">${action("close", "Cancel", "smallbtn secondary")}<button type="submit" class="btn">${esc(text)}</button></div>`;
const moneyField = (key, label, value) =>
  `<label>${esc(label)}<input type="number" name="${key}" min="0" max="100000000" step=".01" inputmode="decimal" value="${dollars(value)}" required></label>`;
const dateField = (key, label, value) =>
  `<label>${esc(label)}<input type="date" name="${key}" value="${esc(value || "")}" required></label>`;
const check = (name, label, ticked = false, required = false) =>
  `<label class="check"><input type="checkbox" name="${name}"${ticked ? " checked" : ""}${required ? " required" : ""}>${esc(label)}</label>`;
function when(iso, options = { month: "short", day: "numeric" }) {
  if (!iso) return "Unknown";
  const date = new Date(iso.length === 10 ? iso + "T12:00:00Z" : iso);
  return Number.isNaN(date.valueOf())
    ? "Unknown"
    : date.toLocaleDateString("en-US", {
        ...options,
        ...(iso.length === 10 ? { timeZone: "UTC" } : {}),
      });
}
const coachUI = {esc,action,nav,usd,when,entries,check,err,btns,dollars,cents,moneyField,dateField,line,note};
const coachButton = (tab,label) => action("coach",label,"quiet",'data-tab="'+tab+'"');
function firstOfNextMonth() {
  const d = new Date();
  d.setMonth(d.getMonth() + 1, 1);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
let user = null,
  state = null,
  plan = null,
  bank = null,
  credit = null,
  plaid = null,
  pilot = null,
  billing = null,
  view = "plan",
  auth = Object.hasOwn(views,location.hash.slice(1))?"signin":"signup",
  busy = false,
  noticeTimer;
let bankError = "",
  planError = "",
  sampleEventKey = null;
let signInChallenge = null;
let useRecoveryCode = false;
let mfaStatus = null;
// Use the server's clock for bank timestamps and elapsed time for this tab.
// Navigation only reads the current snapshot. One timer owns all automatic work.
let loadVersion = 0, updateTimer, inFlight = null, syncKey = "";
let expiresAt = Infinity, retryAt = 0, failures = 0, waiting = false;
let reloadSaved = false, dayRollover = false;
let penneyOwner;
const accountKey = () => JSON.stringify([user?.id, state?.planning?.source, state?.planning?.primaryAccountId]);
const activityKey = () => JSON.stringify([accountKey(),[...(state?.planning?.savingsAccountIds || [])].sort()]);
function resetUpdates() {
  clearTimeout(updateTimer);
  expiresAt = Infinity;
  retryAt = failures = 0;
  reloadSaved = dayRollover = false;
  syncKey = "";
  waiting = false;
  inFlight = null;
}
function holdPlan(allowPreview=true) {
  waiting = true;
  expiresAt = Infinity;
  if (editor.querySelector("#analyst, [data-briefing-result]")) {
    closeEditor();
    announce("Your plan needs an update. Request a new briefing when the balance is current.");
  }
  const aligned = allowPreview && plan && bank?.connected && bank.source===plan.source &&
    bank.payday?.accountId===state.planning.primaryAccountId &&
    plan.transactionsSyncedAt===bank.asOf && plan.providerUpdatedAt===bank.providerUpdatedAt &&
    (plan.source==="sample" || bank.historyStatus==="HISTORICAL_UPDATE_COMPLETE");
  plan = holdForUpdate(plan, aligned);
  if(state) state.decision=plan;
  if (state?.alerts) state.alerts.items=state.alerts.items.filter(a=>!["savings","shortfall","spending"].includes(a.kind));
  if (pilot) pilot.ready=false;
}
function trackAge(started) {
  const key = accountKey();
  if (key !== syncKey) {
    resetUpdates();
    syncKey = key;
  }
  if (!state?.planning?.source) {
    resetUpdates();
    return;
  }
  const lifetime=planLifetime(plan,bank,state);
  dayRollover=lifetime>0 && lifetime<bankLifetime(plan,bank);
  expiresAt = started + lifetime;
  waiting = false;
  if (Date.now() >= expiresAt) expirePlan();
  else {
    retryAt = failures = 0;
    reloadSaved = false;
  }
  scheduleUpdate();
}
const mayRetry = () => reloadSaved || (!bank?.historyTooLarge && canUpdate(state,pilot));
const chatStamp = () => waiting ? chatUpdateLabel(bank,{enabled:mayRetry(),running:!!inFlight,retryAt}) : "";
function scheduleUpdate() {
  clearTimeout(updateTimer);
  if (!state || !user) return;
  if (!waiting) {
    if (Number.isFinite(expiresAt)) updateTimer=setTimeout(checkExpiry, Math.max(0, expiresAt-Date.now())+1);
    return;
  }
  if (document.hidden || inFlight || !mayRetry()) return;
  updateTimer = setTimeout(autoUpdate, Math.max(0,retryAt-Date.now()));
}
function expirePlan() {
  if(dayRollover) reloadSaved=true;
  holdPlan(!dayRollover);
}
function checkExpiry() {
  if (Date.now() < expiresAt) return;
  expirePlan();
  render();
  scheduleUpdate();
}
function resumeUpdates() {
  checkExpiry();
  scheduleUpdate();
  if (view==="alerts") checkInbox();
}
let inboxTimer;
function checkInbox() {
  clearTimeout(inboxTimer);
  inboxTimer=setTimeout(async()=>{
    if (!user || !state || document.hidden || busy || inFlight || editor.open || view!=="alerts") return;
    // A different tab may have recovered the connection during our retry delay.
    // Leave a due refresh to autoUpdate. Inbox reads only load the saved snapshot.
    if (waiting && Date.now() >= retryAt) return;
    const member = user;
    try {
      if (await load(true)) render();
    } catch(e) {
      if(e.status===401 && user===member) clearUser();
    }
  },180);
}
for (const event of ["input","click"]) document.addEventListener(event,checkExpiry,true);
document.addEventListener("visibilitychange",resumeUpdates);
for (const event of ["pageshow","focus","online"]) window.addEventListener(event,resumeUpdates);

function updateStatus() {
  const banner = app.querySelector("[data-update-status]");
  if (!banner) return;
  const enabled = mayRetry();
  const running = !!inFlight && enabled;
  const retry = !running && (failures>0 || (waiting && bank?.retryPending));
  const stamp=view==="penney" && waiting && app.querySelector("[data-pn-stamp]");
  const compact=stamp && chatStamp();
  if (compact) stamp.textContent=compact;
  banner.hidden = !waiting || !!compact || (view==="plan" && !!app.querySelector(".pk-cash") && enabled && !retry);
  if (waiting) banner.textContent = bankUpdateMessage(bank, {enabled, retry, retryAt});
  for (const b of app.querySelectorAll('[data-action="sync"]')) {
    if (source()==="live") b.textContent=retry ? "Try again now" : "Check now";
    b.disabled = running;
    b.hidden = enabled && waiting && !retry;
  }
}
async function autoUpdate() {
  if (document.hidden || !waiting || inFlight || !mayRetry()) return;
  if (busy || editor.open) {
    updateTimer = setTimeout(autoUpdate, 2000);
    return;
  }
  if (Date.now()<retryAt) return scheduleUpdate();
  const version = loadVersion;
  const task = inFlight = {};
  // A bank read and the subsequent workspace reload are separate requests.
  // If the reply gets lost, first retrieve the saved result once. Never
  // repeat a paid bank read just because a navigation interrupted the reload.
  const recovering=reloadSaved;
  reloadSaved=false;
  let sent=false,loaded=false;
  updateStatus();
  try {
    if (recovering) {
      loaded=await load(true);
      if (loaded) render();
      return;
    }
    const {source,primaryAccountId} = state.planning;
    try {
      sent=true;
      const result=await api("bank/update",{source,primaryAccountId,reportChange:true});
      if(result.updated) notifyTabs("changed");
    } catch (error) {
      // Another tab may have completed the update or disconnected this account.
      if (![402,409,413,429].includes(error.status)) throw error;
    }
    if (task!==inFlight || version!==loadVersion || busy) return;
    loaded=await load(true);
    if (loaded) render();
  } catch (error) {
    if (task===inFlight && error.status===401) {
      clearUser();
      announce("Your session ended. Please sign in again.");
    }
    // If the network is down leave the prior, held snapshot on screen.
  } finally {
    if (task===inFlight) {
      inFlight=null;
      if (waiting) {
        // A failed saved read must retry that read, never repeat a possibly
        // committed mutation or turn a lost response into a second bank call.
        if(!loaded && (sent || recovering)) reloadSaved=true;
        const immediate=reloadSaved && !recovering;
        retryAt=Date.now()+(immediate ? 1500 : retryDelay(failures++));
      }
      updateStatus();
      scheduleUpdate();
    }
  }
}

function temporarySampleLogin() {
  return /^sample-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}@example\.invalid$/i.test(user?.email || "");
}
function announce(message) {
  clearTimeout(noticeTimer);
  notice.textContent = message;
  notice.hidden = false;
  noticeTimer = setTimeout(() => {
    notice.hidden = true;
  }, 6500);
}
async function api(path, payload) {
  // A suspended connection may never settle on its own. Give a bank refresh
  // the server's full 60-second execution window, then recover the saved copy.
  const timeout=payload===undefined ? 20000 : 65000;
  const response = await fetch("/api/" + path, {
    method: payload === undefined ? "GET" : "POST",
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout?.(timeout),
    headers: {
      Accept: "application/json",
      ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
      ...(user?.id ? {"X-PennyKeel-Member":user.id} : {}),
    },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
  });
  let data;
  try {
    data = await response.json();
  } catch {
    const error=Error("The server returned an unreadable response. Try again.");
    if(!response.ok) error.status=response.status;
    throw error;
  }
  if (!response.ok) {
    const e = Error(data.error || data.message || "Please try again.");
    e.status = response.status;
    throw e;
  }
  return data;
}
const scenarios = {
  steady: "Steady income",
  tight: "Tight cash flow",
  variable: "Variable income",
};
const source = () => state?.planning?.source || null;
const isSample = () => source() === "sample";
const originLabel = () =>
  isSample()
    ? "Sample household"
    : source() === "live" ? "Private bank review" : source() === "plaid"
      ? plaid?.environment === "production"
        ? "Connected bank"
        : "Plaid Sandbox"
      : "Personal workspace";
async function load(background=false) {
  const started = Date.now(), version = ++loadVersion;
  let next;
  try {
    next = await api("state?include=workspace");
  } catch (e) {
    if (e.status !== 402) throw e;
    const [payment, permissions, security] = await Promise.all([
      api("billing/status"), api("account/permissions").catch(()=>null), api("security/mfa").catch(()=>null),
    ]);
    if (version !== loadVersion) return false;
    state = plan = pilot = bank = null;
    resetUpdates();
    billing = {...payment,permissions};
    mfaStatus = security;
    if (permissions?.review) pilot={mode:permissions.review};
    credit = plaid = null;
    return true;
  }
  if (version !== loadVersion) return false;
  const {workspace,...snapshot}=next;
  if(!workspace?.pilot || !snapshot.decision || !Object.hasOwn(workspace,"bank")) throw Error("Your plan is incomplete. Reload PennyKeel to try again.");
  const live=snapshot.planning.source==="live";
  // A routine live update needs only the workspace. Billing and security
  // controls are independent of the cash calculation.
  const keep=background && live && source()==="live";
  const [l,s,security]=await Promise.allSettled([
    live ? null : api("plaid/status"),
    keep ? billing : api("billing/status"),
    temporarySampleLogin() ? null : keep ? mfaStatus : api("security/mfa"),
  ]);
  if (version !== loadVersion || (background && busy)) return false;
  const unauthorized=[l,s,security].find(result=>result.reason?.status===401);
  if (unauthorized) throw unauthorized.reason;
  state=snapshot;
  plan=state.decision;
  bank=workspace.bank;
  pilot=workspace.pilot;
  mfaStatus=security.value || null;
  credit=workspace.credit || null;
  plaid=l.value || null;
  billing=s.value || null;
  bankError=planError="";
  trackAge(started);
  // The review can record a pending deposit, even though it cannot yet
  // quote an allowance. Eligibility for observation is separate from advice.
  if(pilot) pilot.ready=currentBank() && plan.status==="ready" && !plan.paydayReview && !plan.creditHoldReasons?.length;
  return true;
}

// Only send invalidations across tabs. No amounts, identifiers, conversation
// history or credentials leave this page. Fetch the replacement under the
// receiving tab's original member header before allowing any more decisions.
const changes=typeof window.BroadcastChannel==="function" ? new window.BroadcastChannel("pennykeel-workspace") : null;
const notifyTabs=message=>changes?.postMessage(message);
function invalidateWorkspace() {
  if(!user || !state) return;
  ++loadVersion;
  holdPlan(false);
  reloadSaved=true;
  retryAt=0;
  render();
  scheduleUpdate();
}
changes?.addEventListener("message",({data})=>{
  if(!user) return;
  if(data==="signed-out") clearUser();
  else if(data==="changed") invalidateWorkspace();
});

async function mutate(path, payload, message) {
  let saved=false;
  try {
    await api(path, payload);
    saved=true;
    notifyTabs("changed");
    await load();
  } catch(error) {
    if(error.status===401) throw error;
    if(saved || !error.status || error.status>=500 || error.status===409) {
      // Don't keep quoting the pre-edit budget after a lost response. A
      // confirmed save should never ask the user to send the same change twice.
      if(saved && editor.open) closeEditor();
      invalidateWorkspace();
      if(saved) throw Error("Saved. Reopening your updated plan…");
    }
    throw error;
  }
  if (editor.open) closeEditor();
  render();
  if (message) announce(message);
}
function closeEditor() {
  editor.close();
  editor.replaceChildren();
}
function openDialog(title, body, { showClose = true } = {}) {
  editor.innerHTML =
    (showClose ? action("close", "Close", "quiet dialog-close") : "") +
    `<h2 id="dialog-title">${esc(title)}</h2>` +
    body;
  if (!editor.open) editor.showModal();
  editor.scrollTop=0;
}
function navigate(key) {
  if (editor.open) closeEditor();
  if (!Object.hasOwn(views, key)) key = "plan";
  view = key;
  if (key==="alerts") checkInbox();
  notice.hidden = true;
  if(location.hash!=="#"+view) {
    const method=location.hash && Object.hasOwn(views,location.hash.slice(1)) ? "pushState" : "replaceState";
    history[method](null,"","#"+view);
  }
  render();
  window.scrollTo({ top: 0, behavior: "instant" });
}
const intro = (title, menu = "") =>
  `<div class="pagehead"><div><p class="eyebrow">${esc(state.profile?.name || "My household")}</p><h1>${esc(title)}</h1></div><div class="actions">${menu}</div></div>`;
function login() {
  if (signInChallenge) return challengePage();
  const create = auth === "signup";
  return `<div class="login-wrap"><header class="login-top">${mark}<span class="mode"><i></i>Read-only planner</span></header><main id="main" class="login-grid"><section class="login-card"><h1>${create ? "What can I spend?" : "Welcome back."}</h1><p class="muted">${create ? "Try a sample budget or save your own plan. Live banking and AI-assisted chat are invitation-only during the private pilot." : "Sign in to see your latest cash plan."}</p><div class="auth-tabs">${action("signup-tab", "Create account", "tab", 'aria-current="' + create + '"')}${action("signin-tab", "Sign in", "tab", 'aria-current="' + !create + '"')}</div><form class="form" id="auth"><label>Email address<input type="email" name="email" autocomplete="email" maxlength="254" required></label><label>Password<input type="password" minlength="${create ? 12 : 1}" maxlength="128" name="password" autocomplete="${create ? "new-password" : "current-password"}" required>${create ? '<span class="fieldnote">Use at least 12 characters.</span>' : ""}</label>${err}<button class="btn" type="submit">${create ? "Create my planner" : "Sign in"}</button></form>${create?"":action("password-reset","Forgot your password?","quiet")}<div class="demo-box">${action("demo", "Explore a sample household →", "quiet")}<p class="muted small">Use fictional details only. Demo changes are saved on the server and queued for cleanup after seven days.</p></div></section><aside class="poster" aria-label="Example household plan"><div><p class="eyebrow">A sample payday plan</p><h2>Room to breathe.</h2><p class="sub">Bills first. A cushion in checking. Then a spending allowance you can actually use.</p></div><div class="preview-slip"><div class="preview-total"><span class="small">Available in checking</span><b>$3,250</b></div><div class="meter" aria-hidden="true"><i style="width:54%"></i><i style="width:25%"></i><i style="width:21%"></i></div>${line("Bills coming due", "$1,750")}${line("Everyday needs and cushion", "$800")}${line("Left for spending and goals", "$700")}</div></aside></main></div>`;
}
function shell(content) {
  return `<header class="pk-header"><div class="pk-headinner">
    <button type="button" data-action="nav" data-view="plan" aria-label="PennyKeel Today" class="pk-brand">${mark}</button>
    <button type="button" data-action="nav" data-view="accounts" class="pk-source">${esc(originLabel())}</button>
    ${alertBell(state.alerts,view==="alerts")}</div></header>
    <main class="pk-main" data-page="${view}" id="main" tabindex="-1">
      <p class="bank-update" role="status" data-update-status hidden></p>${content}
    </main>${dock(view,views)}`;
}
const currentBank=()=>!waiting && !bankError && Date.now()<expiresAt && bankAligned(plan,bank,state?.planning);
const planReady=()=>spendingStatus({state,plan,bank,waiting:waiting || Date.now()>=expiresAt,bankError})==="ready";
const planningContext=()=>({state,plan,bank,ready:planReady()});
const canBrief=()=>!!(!temporarySampleLogin() && state?.analyst?.status==="ready" &&
  state.analyst.snapshot && state.analyst.mode!=="off" && planReady());
const penneyContext=()=>({
  ready:planReady(),
  key:accountKey(), state,plan,bank,bills:visibleBills(),bankError,source:source(),canBrief:canBrief(),
  waiting:waiting || Date.now()>=expiresAt,autoUpdate:mayRetry(),updateLabel:chatStamp(),
  askAI:canBrief() && state.analyst.chatEnabled ? async (question,history)=>{
    const before=state, consent=state.analyst;
    try {
      return await api('analyst/chat',{question,history,source:source(),snapshot:consent.snapshot});
    } catch(error) {
      if(before!==state || state.analyst!==consent)throw error;
      if(error.status===401) clearUser();
      else if([403,409].includes(error.status)) {
        // A different tab may have revoked permission. Stop sending immediately.
        if(state?.analyst)state.analyst.chatEnabled=false;
        clearPenney();
        if(await load())render();
        announce('Your plan or AI permissions changed. Please ask again.');
      }
      throw error;
    }
  }:null,
});
function talkToPenney(text,typed=false) {
  if(text?.trim()) void submitQuestion(text.trim(),penneyContext,typed);
  navigate("penney");
  if(!text?.trim()) app.querySelector("#main input, #main textarea")?.focus();
}
function checkingBillRows() {
  const byId=matches(), actions=new Map(plan.actions?.map(item=>[item.billId,item]));
  return visibleBills().filter(b=>!b.bankAccountId || b.bankAccountId===state.planning.primaryAccountId)
    .map(bill=>({bill,status:billStatus(bill,byId.get(bill.id),actions.get(bill.id))}))
    .sort((a,b)=>a.status.rank-b.status.rank || a.bill.dueDate.localeCompare(b.bill.dueDate));
}
function today() {
  if (!source() || !plan) return planPage();
  const current=currentBank();
  const ready=planReady();
  return todayPage({state,plan,bank,billRows:checkingBillRows(),ready,waiting:!current,
    refreshing:waiting && mayRetry() && failures<2,canBrief:canBrief()},coachUI);
}
const actionRow = (item) => {
  const bill = state.bills?.find(b => b.id === item.billId);
  const match = bank?.matches?.find(m => m.billId === item.billId);
  const current = bill && billStatus(bill, match, item);
  const label = current && current.key !== "open" ? current.label : recommendations[item.decision] || "Review";
  const reason = current?.group === "review" && current.key !== "unverified"
    ? current.detail : item.reason || "Review the amount and due date.";
  return `<li class="row action-row"><div>${badge(label)}<h3>${esc(item.label)}</h3><p class="small">${esc(when(item.dueDate))} · ${esc(reason)}</p></div><div class="amount-side"><strong>${usd(item.remainingCents ?? item.amountCents)}</strong>${action("bill", "Details", "quiet", idAttr(item.billId))}</div></li>`;
};
function forecastPreview(p) {
  if (p.previewForecast) return section("Saved forecast",note("Explore what-if scenarios using your last saved balance.")+nav("forecast","Preview 90-day forecast →"));
  if (!p.forecast || p.paydayReview || p.paycheckHold) return "";
  const low=p.stressLow;
  const warning=p.shortfallCents>0||!!low?.firstBreach;
  let text;
  if (p.shortfallCents>0) {
    text="Without another deposit, you’re "+usd(p.shortfallCents)+" short of covering bills, living costs and your cushion through "+when(p.protectThrough)+". Extras are paused.";
  } else if (low?.firstBreach) {
    text="With a smaller, delayed paycheck, checking could fall below your cushion on "+when(low.firstBreach)+". Extras are paused.";
  } else if (low) {
    text="If the next check is 3 days late and 25% smaller, checking could reach "+usd(low.amountCents)+" on "+when(low.date)+" before optional spending and set-asides.";
  } else {
    text=p.paycheck?.source==="manual" ? "Explore how your saved paycheck estimate affects the next 90 days." :
      p.forecast.manualPay ? "Try different take-home amounts and dates to see how far your cash could stretch." :
      "No clear payroll pattern yet. Test different amounts or see how long your current cash could last.";
  }
  return `<section class="panel fc-preview${warning?" fc-alert":""}"><span class="eyebrow">${warning?"Needs attention":"Looking ahead"}</span><p>${esc(text)}</p>${nav("forecast","Explore 90-day forecast →")}</section>`;
}
const briefingTopics = {
  today: "Today’s priorities",
  spending: "Spending room",
  payday: "Payday risk",
};
function essentialsPanel() {
  const personal=state.coach?.personal, split=state.coach?.essentials;
  if (!state.planning.confirmed) return "";
  const total=state.profile.essentialsCents;
  const budget=split ? line("Gas",usd(split.gasCents))+line("Groceries",usd(split.groceriesCents))+
      line("Other essentials",usd(split.otherCents)) : note("Split your living expenses into gas, groceries and other essentials.");
  const commute=personal?.commuteMiles>0 ? note(`Your commute is ${personal.commuteMiles} miles each way. Include the round trip in your gas budget.`) : "";
  const notes=[["Your priority",personal?.priority],["Other commitments",personal?.commitments]]
    .filter(([,value])=>value).map(([title,value])=>`<p class="briefing-watch"><strong>${title}</strong>${esc(value)}</p>`).join("");
  return `<section class="panel briefing">
    <div class="between"><h2>Essentials</h2>${coachButton("essentials",split?"Edit budget":"Set budget")}</div>
    ${budget}${line("Every "+state.profile.horizonDays+" days",total==null?"Estimated from activity":usd(total))}
    ${commute}${notes?`<div class="coach-reminders">${notes}</div>`:""}
    ${notes?'<p class="small muted">Your notes are reminders. Only budgeted amounts count toward your plan.</p>':""}
  </section>`;
}
function personalSummary() {
  const personal=state.coach?.personal;
  if (plan.paycheck) return paycheckBrief(plan.paycheck,personal);
  if (plan.paycheckHold) return address(personal,"Let’s check the estimate before we count on that deposit.");
  const transition=personal?.changingJobs;
  const opening=transition?"With the job change, let’s check the next deposit date and take-home pay.":
    personal?.payType==="draw"?"Let’s separate your draw from commission so we can plan around a smaller check.":
    "Let’s see how far the next check will stretch.";
  return address(personal,opening)+" "+
    (plan.safeToSpendCents ? "There’s "+usd(plan.safeToSpendCents)+" for extras through "+when(plan.periodEnd)+"." :
      "There’s no room for extras through "+when(plan.periodEnd)+". Let’s make sure gas and groceries are covered.");
}
function personalReminder(focus) {
  const me=state.coach?.personal;
  if (!me) return "";
  let reminder;
  if (focus==="payday" && me.changingJobs)
    reminder="Check the first pay date"+(me.nextEmployer?" with "+me.nextEmployer:" at the new job")+" before counting on that schedule.";
  else if (me.commuteMiles && (!state.coach.essentials?.gasCents || focus==="spending"))
    reminder="Your round trip is "+(me.commuteMiles*2)+" miles. Check that the gas budget covers your workdays through payday.";
  else if (me.priority) reminder="You said this comes first — "+me.priority;
  return reminder ? `<p class="small muted">${esc(reminder)}</p>` : "";
}
function briefingPanel(ready) {
  const analyst = temporarySampleLogin()?null:state.analyst;
  const personal=state.coach?.personal;
  const current=ready && !waiting && !plan.previewOnly && bankLifetime(plan,bank)>0;
  if (!current && !analyst) return "";
  const enabled = current && canBrief();
  const review=(plan.paydayReview || plan.paycheckHold) && !waiting;
  const description = review
    ? address(personal,plan.paycheckHold ? plan.paycheckHold : bank?.payday?.newIds?.length
      ? "Let’s review the new deposit in Payday manager before we count another check."
      : "The next payday is close to a recent deposit. Let’s check the date in Payday manager so we don’t count your pay twice.")
    : analyst?.mode === "off" ? "Briefings are off. You can change this in More → AI privacy."
    : analyst && analyst.status!=="unconfigured" && !enabled ? "Refresh your balance and resolve any plan holds to get a new briefing." : "";
  const transition=personal?.changingJobs ?
    "Job change"+(personal.employer?" from "+personal.employer:"")+(personal.nextEmployer?" to "+personal.nextEmployer:"")+
      (personal.changeDate?" · "+when(personal.changeDate):"")+". Your old pay schedule won’t be used for estimates." : "";
  return `<section class="panel briefing" aria-labelledby="briefing-title">
    <div class="between"><h2 id="briefing-title">Your briefing</h2>
      ${enabled ? action("analyst", "Review my plan", "smallbtn", 'aria-haspopup="dialog"') : ""}</div>
    <div data-briefing aria-live="polite">
      ${current?`<p>${esc(personalSummary())}</p>`:""}
      ${transition?`<p class="small muted">${esc(transition)}</p>`:""}
      ${description ? `<p class="small muted">${esc(description)}</p>` : ""}
      ${review ? nav("payday","Review payday →") : ""}
    </div>
  </section>`;
}
async function savePrivacy(mode,scope,chatEnabled,planChatEnabled) {
  const before=state;
  if (!scope || scope!==before.analyst?.scope) throw Error("Your plan changed. Reopen AI privacy.");
  const {analyst}=await api("analyst/privacy",{mode,scope,chatEnabled,planChatEnabled});
  if (before!==state || !analyst || analyst.mode!==mode)
    throw Error("Your plan changed. Refresh to check your AI privacy setting.");
  if(!!before.analyst.chatEnabled!==!!analyst.chatEnabled || !!before.analyst.planChatEnabled!==!!analyst.planChatEnabled) clearPenney();
  state.analyst=analyst;
}
async function briefingDialog(button) {
  if (!canBrief()) return;
  const label=source()==="live"?"Live bank data":originLabel();
  openDialog("My briefing",analystForm(state.analyst,source(),label,briefingTopics,coachUI));
  const form=editor.querySelector("#analyst");
  if (state.analyst.mode==="remember" && !button.dataset.topics) {
    // Only run after an explicit tap. The chat transcript never enters this request.
    try { await requestBriefing(form); }
    catch(e) {
      if(e.status===401 || !form.isConnected) throw e;
      form.querySelector("[data-form-error]").textContent=e.message;
    }
  }
}
// Only the current plan supplies names, dates and links. The model never sees a bill.
function briefingBills() {
  const review = plan.actions.filter(item => item.decision === "verify");
  if (!review.length) return "";
  const bills = new Map(visibleBills().map(b => [b.id, b]));
  const row = item => {
    const bill = bills.get(item.billId);
    const status = bill ? billStatus(bill, bank?.matches?.find(m => m.billId === bill.id), item).label : "";
    const partial = item.postedCents > 0 && item.remainingCents < item.amountCents;
    const reason = item.reason || "Check the statement amount and due date.";
    const button = bill
      ? action("bill", "Review", "quiet", idAttr(item.billId) + ' aria-label="Review ' + esc(item.label) + '"')
      : nav("bills", "Bills");
    return `<li class="row"><div><strong>${esc(item.label)}</strong>
      <span class="small">${usd(item.amountCents)} total · Due ${esc(billDate(item))}</span>
      ${partial ? `<span class="small">${usd(item.remainingCents)} remaining in your register</span>` : ""}
      <span class="small">${status ? esc(status) + " · " : ""}${esc(reason)}</span>
      ${item.inFlight ? '<span class="small">Check for an existing payment before paying again.</span>' : ""}
      </div>${button}</li>`;
  };
  return `<div class="briefing-bills"><h3>${review.length} ${review.length === 1 ? "bill" : "bills"} to review</h3>
    <p class="small muted">From your bill register</p>
    ${list(review.slice(0, 3).map(row))}
    ${review.length > 3 ? `<details class="more"><summary>Show ${review.length - 3} more</summary>${list(review.slice(3).map(row))}</details>` : ""}
    </div>`;
}
async function requestBriefing(form) {
  let {snapshot,source:selected,scope}=form.dataset;
  const {focus,remember}=form.elements;
  const current=()=>form.isConnected && canBrief() && source()===selected &&
    snapshot===state.analyst.snapshot && scope===state.analyst.scope;
  if(!current()) throw Error("Your plan changed. Reopen the briefing to review it.");
  const button=form.querySelector('button[type="submit"]');
  const controls=editor.querySelectorAll("button, input, select");
  controls.forEach(control=>control.disabled=true);
  button.textContent="Preparing briefing…";
  try {
    if(remember?.checked) {
      await savePrivacy("remember",scope);
      ({snapshot,scope}=state.analyst);
      form.dataset.snapshot=snapshot;
      form.dataset.scope=scope;
      if(!current()) throw Error("Your permission was saved. Refresh your plan for a current briefing.");
    }
    const choice=state.analyst.mode==="remember"?{useRemembered:true}:{consent:true};
    const result=await api("analyst",{...choice,source:selected,snapshot,focus:focus.value,allowPlanSummary:true,includePreview:true});
    if(!form.isConnected)return;
    if(!current() || result.snapshot!==snapshot || result.focus!==focus.value)
      throw Error("Your plan changed. Refresh it before requesting a new briefing.");
    const local=result.engine==="plan";
    openDialog(local?"Plan summary":"My briefing",`<section data-briefing-result class="pk-answer" aria-live="polite">
      <h3>${orb}${esc(briefingTopics[result.focus])}</h3>
      ${local ? `<p class="small muted">${result.reason==='limit'?'You’ve reached this hour’s briefing limit. ':''}Here’s a summary from your current plan.</p>` : ""}
      <p>${esc(result.summary)}</p>${personalReminder(result.focus)}
      <p class="briefing-watch"><strong>What to watch</strong> ${esc(result.watch)}</p>
      ${local?"":'<small class="muted">AI can make mistakes. Check your plan and bank records before acting.</small>'}
      ${briefingBills()}
      <div class="between">${action('analyst','Other topics','quiet','data-topics="yes"')}${action('privacy','AI privacy')}</div>
    </section>`);
    editor.scrollTop=0;
  } catch(error) {
    if([403,409].includes(error.status) && form.isConnected) {
      closeEditor();
      await load();
      render();
      announce("Your plan or sharing choice changed. Please review it first.");
    } else if(error.status===429) {
      throw Error("You’ve reached the hourly briefing limit. Try again later.");
    } else throw error;
  } finally {
    for(const control of controls)control.disabled=false;
    button.textContent=state?.analyst?.mode==="remember"?"Get my briefing":"Share once & get briefing";
    if(remember)remember.checked=false;
    if(remember && state?.analyst?.mode==="remember")remember.closest("label").hidden=true;
  }
}
function planPage() {
  if (!source())
    return (
      intro("Your cash plan") +
      `<div class="panels"><section class="hero"><span class="eyebrow">Getting started</span><h2>Start with checking.</h2><p>Your available balance and upcoming bills set the starting point for your first plan.</p>${nav("accounts", "Set up accounts", "btn")}</section>${section("Plan settings", note("Set your next payday, essential expenses and the cash you want to keep in checking.") + action("settings", "Edit settings", "smallbtn secondary"))}</div>` + (temporarySampleLogin() ? "" : '<p class="account-shortcut">' + nav("accounts", "Manage contact details and sign-in security →") + '</p>')
    );
  if (!plan)
    return (
      intro("Your cash plan") +
      section(
        "Plan temporarily unavailable",
        note(planError || "Refresh to try again.") +
          action("retry", "Try again", "smallbtn"),
      )
    );
  const p = plan,
    ready = planReady(),
    items = p.actions || [];
  const notes = [...(p.issues || []), ...(p.creditHoldReasons || [])]
    .filter(i=>!waiting || failures>0 || !String(i).startsWith("Waiting for"))
    .map((i) => "<li>" + esc(typeof i === "string" ? i : i.message) + "</li>")
    .join("");
  const metric = (label, value, style = "") =>
    `<div class="alloc-item ${style}"><span>${esc(label)}</span><b>${!ready ? "On hold" : usd(value)}</b></div>`;
  const debtTargets = (ready?p.creditFlags || []:[])
    .filter((f) => f.suggestedCents > 0)
    .map((f) => line(f.label, usd(f.suggestedCents)))
    .join("");
  const month =
    p.month && /^\d{4}-\d{2}$/.test(p.month)
      ? when(p.month + "-01", { month: "long" })
      : "This month";
  return (
    intro(
      "Your cash plan",
      action("sync", "Refresh bank data", "smallbtn secondary") +
        (state.planning.confirmed ? coachButton("about","About me") : "") +
        action("settings", "Plan settings", "quiet"),
    ) +
    `<div class="plan-columns"><div class="stack"><section class="hero"><span class="eyebrow">Safe to spend</span><h2 class="numeral">${ready ? usd(p.safeToSpendCents) : "On hold"}</h2><p>${ready ? "For fun through " + esc(when(p.periodEnd)) + ", after bills, essentials and your cushion." : waiting ? "Spending guidance will resume once your bank data and plan are current." : "Review the items below before relying on a spending allowance."}</p><div class="source-stamp">${esc(originLabel())} · ${p.observedAt ? "Balance as of " + esc(when(p.observedAt, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) : "Balance date unavailable"}</div></section>${briefingPanel(ready)}${paydayPreview(p,bank,state,{nav,when,esc})}${notes ? section("Needs attention", '<ul class="issues">' + notes + "</ul>") : ""}${forecastPreview(p)}${section("Who to pay and when", list(items.map(actionRow), "There are no bills in this planning window.") + nav("bills", "Open bill register →", "quiet foot-action"))}</div><div class="stack">${essentialsPanel()}${section(month + " spending allowance", `<div class="month-value">${ready ? usd(p.monthlyFunRemainingCents) : "On hold"}</div>` + line("Funded this month", usd(p.monthlyFunCents)) + line("Known fun spending", usd(p.monthlyFunSpentCents)) + note("Remaining allowance uses the transactions available for this month. Future paychecks enter the plan when they post."))}${section("Suggested set-asides", '<div class="alloc-grid">' + metric("Savings", p.savingsCents) + metric("Investing", p.investingCents) + metric("Extra debt payment", p.debtCents) + "</div>" + debtTargets + note(p.goalFunding?.protectedCents ? "Savings includes "+usd(p.goalFunding.protectedCents)+" protected for goals. No money has moved." : "Amounts adjust as your balance and obligations change. You decide which to carry out."))}${`<details class="panel pk-breakdown"><summary>Checking breakdown</summary>` + note("Cash protected through "+when(p.protectThrough)+", the later of month-end or three days after payday.") + line("Available checking", usd(p.availableCents)) + line("Reserved for bills", usd(p.billsReservedCents)) + (p.pendingOutflowCents ? line("Pending bank debits", usd(p.pendingOutflowCents)) : "") + (p.creditPaymentsReservedCents ? line("Collection payments awaiting posting", usd(p.creditPaymentsReservedCents)) : "") + line("Living expenses", usd(p.essentialsCents)) + line("Checking cushion", usd(p.cushionCents)) + (p.futureReserveCents ? line("Held for later bills", usd(p.futureReserveCents)) : "") + (p.shortfallCents ? line("Gap including cushion", usd(p.shortfallCents)) : "") + "</details>"}</div></div><p class="source-note">PennyKeel calculates your plan from your goals, bills and available bank data.</p>`
  );
}
const visibleBills = () =>
  (state.bills || [])
    .filter(
      (b) =>
        !source() || b.bankSource === source() || (isSample() && !b.bankSource),
    )
    .sort((a, b) => String(a.dueDate).localeCompare(b.dueDate));
const matches = () => new Map((bank?.matches || []).map((m) => [m.billId, m]));
const billDate = (b) => when(b.dueDate, {month:"short", day:"numeric", year:"numeric"});
const accountName = (id) =>
  [...(state?.accounts || []), ...(plaid?.accounts || [])].find(
    (a) => a.id === id,
  )?.label || "Linked account";
function billPage() {
  const lookup = matches(),
    bills = visibleBills(),
    candidates = bank?.candidates || [],
    templates = (state.billTemplates || []).filter(
      (t) =>
        !source() || t.bankSource === source() || (isSample() && !t.bankSource),
    );
  const selected = app.querySelector('input[name="bill-filter"]:checked')?.value;
  const register = billRegister(bills, lookup, plan?.actions, selected, {esc, usd, when, primary:state.planning?.primaryAccountId});
  const candidateRows = list(
    candidates.map(
      (c) =>
        `<li class="row"><div><h3>${esc(c.merchant)}</h3><span class="small">${esc(c.count)} observed debits · typically ${usd(c.amountCents)}</span></div>${action("candidate", "Review", "smallbtn secondary", idAttr(c.id))}</li>`,
    ),
    "Recurring transactions will appear here when there is enough history.",
  );
  const schedules = list(
    templates.map(
      (t) =>
        `<li class="row"><div><h3>${esc(t.label)}</h3><span class="small">${t.enabled === false ? "Paused" : "Monthly"} · ${usd(t.amountCents)}</span></div>${action("template", "Edit", "quiet", idAttr(t.id))}</li>`,
    ),
    "Add a bill with monthly frequency to start a schedule.",
  );
  const time = bank?.asOf && when(bank.asOf, {month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const stamp = bankError || (time ? (waiting || !bank.connected ? "Saved bank activity · " : "Last sync · ") + time
    : source() ? "Bank activity unavailable" : "Connect an account to track bills.");
  const tools = (title, count, content) => `<details class="bill-tool"><summary>${title}<span>${count}</span></summary>${content}</details>`;
  return intro("Bills", action("new-bill", "Add a bill", "btn")) +
    (state.billProjectionBlocked ? '<p class="bill-empty" role="alert">The 500-bill limit paused your plan. This list shows saved bills only. Open Monthly schedules to pause a schedule or correct a start date, or delete an unused bill.</p>' : "") +
    `<div class="bills-layout">
      <div class="bills-list">${register}
        <p class="bill-sync">${esc(stamp)}</p>
      </div>
      <div class="bill-settings">
        <h2>Manage bills</h2>
        <div class="bill-card">
          ${tools("Monthly schedules", templates.length, note("Schedules add bills to your plan. You make the payments.") + schedules)}
          ${tools("Possible recurring bills", candidates.length, note("Confirm the due date and amount before adding a pattern from your bank.") + candidateRows)}
          ${nav("autopay","Payment practice","bill-link")}
          ${isSample() ? tools("Try a bank update", "", note("Add a fictional bank event and see its effect on a bill and the spending plan.") + action("event", "Show a sample event", "smallbtn secondary")) : ""}
        </div>
      </div>
    </div>`;
}
function spendingContext() {
  const templates = (state.billTemplates || []).filter(t =>
    t.bankSource === source() || (isSample() && !t.bankSource));
  return {intro, section, action, nav, note, when, usd, esc, accountName, source:source(),
    timeZone:state.profile?.timeZone, primary:state.planning?.primaryAccountId, tracked:[...visibleBills(), ...templates]};
}
function txPage() {
  return activityPage(bank,bankError,spendingContext());
}
function evidenceHtml(b) {
  const m = matches().get(b.id);
  const item = plan?.actions?.find(a => a.billId === b.id);
  const timeline = billTimeline(b, m, item, {esc, usd, when, accountName});
  if (!m) return timeline;
  const evidenceRows = (ids, undo) => ids
    .map((id) => {
      const t = bank?.transactions?.find((x) => x.id === id);
      if (!t && !undo) return "";
      const text = t ? esc(t.merchant) + " · " + esc(when(t.date)) + " · " + usd(t.amountCents) : "Previously linked transaction";
      const button = action(undo ? "undo-match" : "match", undo ? "Undo match" : "Confirm match", "smallbtn secondary", idAttr(id) + ' data-bill="' + esc(b.id) + '"');
      return `<li><span>${text}</span>${button}</li>`;
    })
    .join("");
  const assigned = evidenceRows(m.assignedIds || [], true);
  const reviews = evidenceRows((m.reviewIds || []).filter(id=>!m.assignedIds?.includes(id)), false);
  const paid=b.status==="paid" && m.status==="open" && m.remainingCents>0;
  const lag=paid && bank?.source==="live" && bank.connected && transactionTiming(bank,state.profile?.timeZone).previousDay;
  return timeline + `<div class="bill-totals">${line("Net posted", usd(m.postedCents))}${line("Pending", usd(m.pendingCents))}${line(m.status === "review" ? "Amount under review" : paid ? "Awaiting bank match" : "Still unmatched", usd(m.remainingCents))}
    ${lag ? '<p class="small">Plaid’s last transaction update was before today. A payment may still be missing from this list. Check with your bank before paying again.</p>' : ""}
    ${assigned ? '<p class="small">' + (m.staleAssignment ? "A saved match needs review. Undo the incorrect match to check this bill again." : "Matches you confirmed") + '</p><ul class="evidence-list">' + assigned + "</ul>" : ""}
    ${reviews ? '<p class="small">Choose a transaction only if it belongs to this bill.</p><ul class="evidence-list">' + reviews + "</ul>" : ""}
    </div>`;
}
function billRemoval(b) {
  const match = matches().get(b.id);
  if (!match || !bank?.connected || (!isSample() && !currentBank())) {
    return '<p class="bill-removal small muted">Refresh your bank activity before deleting this bill so PennyKeel can check its payment history.</p>';
  }
  if (match.status !== "open" || match.assignedIds?.length) {
    return '<p class="bill-removal small muted">This bill has associated bank activity. PennyKeel keeps it in the register to preserve the payment history.</p>';
  }
  return `<div class="bill-removal">${action("delete-bill", "Delete bill", "quiet danger")}</div>`;
}
function deletionConfirmation(b) {
  const scope = b.templateId
    ? "Only this entry will be removed. Your monthly schedule and other bills will stay in place."
    : "This one-time bill will be removed from your plan and forecast.";
  return `<form id="delete-bill" class="form" ${idAttr(b.id)} hidden>
    <div class="inset">
      <h3>${esc(b.label)}</h3>
      ${line("Due", billDate(b))}${line("Amount", usd(b.amountCents))}${line("Status", statuses[b.status])}
    </div>
    <p>${scope}</p>
    <p class="small muted">Deleting a bill in PennyKeel won’t cancel a payment, change what you owe or erase bank transactions.</p>
    ${err}
    <div class="actions">${action("keep-bill", "Keep bill", "btn secondary")}<button type="submit" class="btn destructive">Delete bill</button></div>
  </form>`;
}
function toggleBillDeletion(removing) {
  // Keep the editor intact so cancelling the confirmation preserves unsaved edits.
  editor.querySelector("[data-bill-details]").hidden = removing;
  editor.querySelector("#delete-bill").hidden = !removing;
  editor.querySelector("#dialog-title").textContent = removing ? "Delete this bill?" : "Bill details";
  editor.querySelector(removing ? '[data-action="keep-bill"]' : '[data-action="delete-bill"]').focus();
  if (removing) editor.scrollTop = 0;
}
// Save against the snapshot the user opened, even if a background update
// has since replaced the app's copy of the register.
const billSnapshots = new WeakMap();
async function saveBillChange(form, path, payload, message) {
  try {
    await mutate(path, payload, message);
  } catch (error) {
    if (billSnapshots.has(form) && [404,409].includes(error.status) && !form.querySelector('[data-action="reload-bill"]')) {
      const button = action("reload-bill", "Reload saved " + (form.id==="template" ? "schedule" : "bill"), "smallbtn secondary");
      form.querySelector("[data-form-error]").insertAdjacentHTML("afterend", button);
    }
    throw error;
  }
}
async function reloadBill(button) {
  const form = button.form, previous = billSnapshots.get(form);
  if (!previous) return;
  await load();
  if (!form.isConnected) return;
  render();
  if (form.id==="template" && state.billTemplates.some(t=>t.id===previous.id)) return templateDialog(previous.id);
  if (form.id!=="template" && visibleBills().some(b=>b.id===previous.id)) return showBill(previous.id);
  closeEditor();
  announce("This entry is no longer in your bill register.");
}
function setBillFields(form) {
  const {recurrence, amountMode, verified, status, reflected, account} = form.elements;
  const monthly = recurrence?.value === "monthly" || form.id === "template";
  const variable = monthly && amountMode.value === "variable";
  verified.closest("label").hidden = verified.disabled = variable;
  form.querySelector("[data-variable-note]").hidden = !variable;
  if (form.id === "template") return;
  if (recurrence) form.querySelector("[data-frequency]").hidden = !monthly;
  form.querySelector("[data-monthly-status]").hidden = !monthly;
  status.closest("label").hidden = status.disabled = monthly || !!form.dataset.creditVersion;
  const unpaid = status.value === "open";
  reflected.closest("label").hidden = reflected.disabled = monthly || (unpaid && !reflected.checked);
  form.querySelector("[data-account-note]").hidden = !account.value || account.value === state.planning.primaryAccountId;
}
function revealBill(bill) {
  if (view !== "bills" || !bill) return;
  const row = Array.from(app.querySelectorAll(".bill-entry")).find(el=>el.dataset.id===bill.id);
  if (!row) return;
  const more = row.closest("details");
  if (more) more.open = true;
  if (!row.getClientRects().length) app.querySelector("#bills-all").checked = true;
  row.focus({preventScroll:true});
  row.scrollIntoView({block:"center"});
}
const variableBillNote = '<p class="small muted" data-variable-note hidden>Each month starts with this estimate. Open that month’s bill to confirm its actual amount and due date.</p>';
function showBill(id, candidate = null, creditAccount = null) {
  const existing = (state.bills || []).find((x) => x.id === id);
  if (!source()) {
    openDialog(
      "Choose a planning account",
      note("Connect a checking account before adding bills.") +
        action("go-accounts", "Open accounts", "btn"),
    );
    return;
  }
  const b = existing || {
    label: candidate?.merchant?.slice(0,90).toWellFormed() || creditAccount?.label || "",
    amountCents: candidate?.amountCents ?? creditAccount?.payoffCents,
    priority: "normal",
    status: "open",
    bankMerchant: candidate?.merchant || "",
    bankAccountId:
      candidate?.accountId || state.planning?.primaryAccountId || "",
  };
  const payoff=creditAccount?.payoffCents;
  const frequency = existing || payoff
    ? ""
    : `<label>Frequency<select name="recurrence">${entries({ once: "One time", monthly: "Monthly" }, candidate ? "monthly" : "once")}</select></label><label data-frequency ${candidate ? "" : "hidden"}>Monthly amount<select name="amountMode">${entries({ fixed: "Fixed amount", variable: "Changes each month" }, "fixed")}</select></label>`;
  const accounts = source()==="live" ? (state.accounts||[]).filter(a=>a.id===state.planning.primaryAccountId)
    : isSample() ? state.accounts || [] : plaid?.accounts || [];
  const available = Object.fromEntries(
    accounts
      .filter((a) => ["checking", "savings"].includes(a.kind || a.subtype))
      .map((a) => [a.id, a.label]),
  );
  openDialog(
    existing
      ? "Bill details"
      : candidate
        ? "Confirm recurring bill"
        : "Add a bill",
    `<div data-bill-details>${existing ? evidenceHtml(b) : ""}${payoff ? note("Review the written payoff and enter its due date. Saving adds one bill to your cash plan. No payment is sent.") : creditAccount ? note("Enter the amount currently due and the due date from your creditor’s statement. This links the credit flag to the bill.") : ""}${candidate ? note("Observed about monthly. Last seen " + when(candidate.lastDate) + ". Confirm the due date from your biller.") : ""}${b.templateId ? note("Changes here apply only to this bill. Edit Monthly schedules in Bills to change future bills.") : ""}
    <form id="bill" class="form" ${idAttr(existing?.id || "")} data-credit="${esc(creditAccount?.id || b.creditAccountId || "")}"><label>Bill name<input name="label" maxlength="90" value="${esc(b.label)}" required></label><div class="twocol">${moneyField("amount", "Bill amount ($)", b.amountCents)}${dateField("dueDate", "Due date", b.dueDate)}</div>${frequency}<label>Priority<select name="priority">${entries(priorities, b.priority)}</select></label><details class="more"><summary>Bank matching details</summary><label>Merchant as it appears at your bank<input name="merchant" maxlength="160" value="${esc(b.bankMerchant)}"></label><label>Payment account for matching<select name="account">${entries({ "": "Choose an account", ...available }, b.bankAccountId || "")}</select></label></details>
    <p class="small muted" data-account-note hidden>Only bills paid from ${esc(accountName(state.planning.primaryAccountId))} count toward your cash plan and recovery targets. This bill will stay in the register.</p>
    ${variableBillNote}
    <p class="small muted" data-monthly-status hidden>Monthly bills start as unpaid. You can update each payment in Bills.</p><label>Payment status you know<select name="status">${entries(statuses, b.status)}</select></label>${check("verified", "I checked the amount and due date.", !!b.verified)}${check("reflected", "The available bank balance already reflects this payment.", !!b.reflected)}${btns(existing ? "Save changes" : "Add to my bills")}</form>
    ${existing ? billRemoval(b) : ""}</div>${existing ? deletionConfirmation(b) : ""}`,
  );
  const form = editor.querySelector("#bill");
  if(b.creditAccountId?.startsWith('ledger-'))form.elements.account.disabled=true;
  if(payoff) {
    form.dataset.creditVersion=state.ledger.version;
    form.elements.amount.readOnly=true;
    form.elements.verified.required=true;
    form.elements.account.disabled=true;
    form.elements.label.readOnly=true;
  }
  if (existing) {
    billSnapshots.set(form, existing);
    billSnapshots.set(editor.querySelector("#delete-bill"), existing);
  }
  setBillFields(form);
}
function templateDialog(id) {
  const t = state.billTemplates.find((x) => x.id === id);
  if (!t) return;
  openDialog(
    "Monthly schedule",
    `<form class="form" id="template" ${idAttr(id)}>
    <p class="small muted">Changes apply to future bills. Bills due today or earlier, edited bills and bills with payment activity stay as they are.</p>
    ${variableBillNote}<label>Bill name<input name="label" value="${esc(t.label)}" required maxlength="90"></label>${moneyField("amount", "Monthly amount ($)", t.amountCents)}${dateField("firstDueDate", "First due date", t.firstDueDate)}<label>Amount type<select name="amountMode">${entries({ fixed: "Fixed amount", variable: "Changes each month" }, t.amountMode)}</select></label><label>Priority<select name="priority">${entries(priorities, t.priority)}</select></label>${check("verified", "I checked this amount and due date.", t.verified)}${check("enabled", "Generate future monthly bills.", t.enabled !== false)}${btns("Save schedule")}</form>`,
  );
  const form = editor.querySelector("#template");
  billSnapshots.set(form, t);
  setBillFields(form);
}
function eventDialog() {
  const bills = visibleBills();
  if (!bills.length) {
    announce("Add a sample bill first.");
    return;
  }
  const options = Object.fromEntries(
    bills.map((b) => [b.id, b.label + " · " + when(b.dueDate)]),
  );
  sampleEventKey = null;
  openDialog(
    "Observe a sample bank event",
    note(
      "This changes fictional bank data. Watch the matching bill and spending allowance update.",
    ) +
      `<form id="sample-event" class="form"><label>Sample bill<select name="billId">${entries(options, bills[0].id)}</select></label><label>Bank event<select name="kind">${entries({ post: "Posted debit", pending: "Pending debit", return: "Return a posted debit" }, "post")}</select></label><label>Amount ($)<input name="amount" inputmode="decimal" min=".01" max="100000000" type="number" step=".01" placeholder="${dollars(bills[0].amountCents)}"><span class="fieldnote">Leave blank for the bill amount. Enter a smaller amount to try a partial payment.</span></label>${btns("Add sample event")}</form>`,
  );
}
const settingsSnapshots=new WeakMap();
function settingsDialog() {
  const p = state.profile || {};
  openDialog(
    "Plan settings",
    `<form id="settings" class="form" data-payday="${esc(p.nextPayday)}" data-source="${esc(source())}" data-checking="${esc(state.planning.primaryAccountId)}"><label>Household name<input name="name" ${temporarySampleLogin()?"readonly":""} value="${esc(temporarySampleLogin()?"Sample household":p.name || "My household")}" maxlength="70" required></label>${dateField("nextPayday", "Next expected payday", p.nextPayday || "")}${state.coach?.income ? '<p class="fieldnote">Changing your payday removes the saved paycheck estimate.</p>' : ""}${state.coach?.essentials ? `<input type="hidden" name="essentials" value="${dollars(p.essentialsCents)}"><p>Living expenses · ${usd(p.essentialsCents)} every ${esc(p.horizonDays)} days. Edit these in About me → Essentials.</p>` : moneyField("essentials", "Living expenses per " + (p.horizonDays || 14) + " days ($)", p.essentialsCents)}${moneyField("cushion", "Checking cushion ($)", p.cushionCents)}<label>Financial focus<select name="goal">${entries(goals, p.goal || "balanced")}</select></label>${btns("Save settings")}</form>`,
  );
  settingsSnapshots.set(editor.querySelector('#settings'),{
    previousSettings:structuredClone(p),coachVersion:state.coach?.version??0
  });
}
function ledgerConfirm(operation,entry={}) {
  const choices={
    example:["Load a practice plan?","Try six fictional scores, two cards and five collections. This won’t change your bills or cash plan.","Load example"],
    clear:["Clear credit tracker?","Remove your score history, cards, collection entries and timeline for this checking plan. Saved bills stay in Bills. This can’t be undone.","Clear tracker"],
    remove:["Remove this entry?","This removes one item from the credit tracker. Any bill you added stays in Bills.","Remove entry"]
  };
  const [title,body,submit]=choices[operation];
  const {version=state.ledger.version,source=state.planning.source,checking=state.planning.primaryAccountId,id="",group=""}=entry;
  openDialog(title,`<form id="ledger-confirm" class="form" data-operation="${operation}" data-group="${esc(group)}" ${idAttr(id)}
    data-version="${esc(version)}" data-source="${esc(source)}" data-checking="${esc(checking)}">${note(body)}${btns(submit)}</form>`);
}
function creditPage() {
  return creditView({state,bank,plan,credit,bills:visibleBills(),ready:planReady(),collections:view==="collections"},coachUI);
}
function monitorPage() {
  if (source()==="live") return creditPage();
  if (!credit)
    return (
      intro("Credit") +
      section(
        "Credit status unavailable",
        note("Try refreshing your workspace.") +
          action("retry", "Try again", "smallbtn secondary"),
      )
    );
  if (!credit.connected)
    return (
      intro("Sample credit monitor",nav("credit","Back to Credit")) +
      `<div class="panels">${section("Connect your credit", note("A separate credit connection can surface past-due accounts and collections. Bank access alone cannot show a credit report.") + '<p class="availability">Live enrollment awaits provider approval.</p>')}${section("Try credit monitoring", note("Explore a fictional credit file, turn on alerts and see how a verified debt can enter a plan.") + action("credit-demo", "Explore sample credit", "smallbtn secondary"))}</div>`
    );
  const demo = credit.mode === "demo",
    accounts = credit.accounts || [],
    flags = isSample() && plan?.creditFlags?.length ? plan.creditFlags : credit.flags || [];
  const accountsList = list(
    accounts.map((a) => {
      const flag = flags.find((f) => f.accountId === a.id);
      let controls = "";
      if (a.status === "collection") {
        controls = action(
          "verify-credit",
          flag?.status === "payment_sent"
            ? "Report an unsettled payment"
            : "Review collection",
          "quiet",
          idAttr(a.id),
        );
        if (flag?.status === "verified" || flag?.status==="possible_payment")
          controls += action(
            "credit-sent",
            "I sent a payment",
            "quiet",
            idAttr(a.id),
          );
      } else if (
        a.status === "past_due" &&
        source() &&
        isSample() === demo
      ) {
        const linked=visibleBills().filter(b=>b.creditAccountId===a.id).at(-1);
        if(linked) controls=action("bill","Review linked bill","quiet",idAttr(linked.id));
        if(!linked || plan?.creditHoldReasons?.some(r=>r.includes(a.label))) controls += action(
          "credit-bill",
          "Link a statement bill",
          "quiet",
          idAttr(a.id),
        );
      }
      return `<li class="row action-row"><div><h3>${esc(a.label)}</h3><p class="small">${esc({ current: "Current", past_due: "Past due", collection: "In collections" }[a.status] || a.status)} · Reported ${esc(when(a.reportedOn))}</p>${flag ? '<p class="small">' + esc(flag.message) + "</p>" : ""}${a.verified ? badge("Verified by you") : ""}</div><div class="amount-side"><strong>${usd(a.balanceCents)}</strong>${controls}</div></li>`;
    }),
    "No credit accounts in the latest report.",
  );
  const alerts = list(
    (credit.alerts || []).map(
      (a) =>
        `<li class="row"><div><h3>${esc(a.label)}</h3><p class="small">${esc(a.message)} · ${esc(when(a.reportedOn))}</p></div></li>`,
    ),
    "No new credit changes.",
  );
  const extras = (planReady()?plan?.creditFlags || []:[])
    .filter((f) => f.suggestedCents > 0)
    .map((f) => line(f.label, usd(f.suggestedCents)))
    .join("");
  return (
    intro(
      demo ? "Sample credit file" : "Credit file",
      nav("credit","Back to Credit")+action("credit-refresh", "Refresh credit", "smallbtn secondary"),
    ) +
    `<div class="panels"><div class="stack">${section("Reported accounts", note((credit.provider || "Credit provider") + " · As of " + when(credit.asOf) + (demo ? " · All accounts and changes here are fictional." : "")) + accountsList)}${extras ? section("Suggested extra payments", extras) : ""}</div><div class="stack">${section("Credit alerts", alerts + action("credit-alerts", credit.alertsEnabled ? "Turn alerts off" : "Turn alerts on", "quiet foot-action"))}${demo ? section("Try a credit change", note("Simulate a new report and check which accounts need attention.") + action("credit-update", "Show sample update", "smallbtn secondary")) : ""}${section("Credit access", note("You control this connection separately from your bank.") + action("credit-disconnect", "Disconnect credit", "quiet danger"))}</div></div>`
  );
}
function creditConsent() {
  openDialog(
    "Connect a fictional credit file",
    `<form id="credit-consent" class="form"><p>The sample bureau returns fictional account balances, recent payment status and collections. You can disconnect it in Credit.</p>${check("consent", "Allow the planner to read this fictional credit file.", false, true)}${check("alerts", "Show credit-change alerts in my planner.", true)}${btns("Connect sample credit")}</form>`,
  );
}
function verifyCredit(id) {
  const a = (credit.accounts || []).find((x) => x.id === id);
  if (!a) return;
  const sent = credit.flags.some(
    (flag) => flag.accountId === id && flag.status === "payment_sent",
  );
  openDialog(
    "Verify debt details",
    `<form id="credit-verify" class="form" ${idAttr(id)}><p>${esc(a.label)} · Reported balance ${usd(a.balanceCents)}. Check the current amount directly with the creditor or collector.</p>${moneyField("amount", "Amount confirmed with the creditor ($)")}${check("creditor", "I checked the identity of the creditor or collector.", false, true)}${sent ? check("notSettled", "I confirmed with the bank or collector that my earlier payment did not settle.", false, true) : ""}${check("undisputed", "I recognize the debt and have no open dispute about it.", false, true)}${btns("Record verification")}</form><div class="h-space">${action("dispute-credit", "Mark as disputed", "quiet danger", idAttr(id))}</div>`,
  );
}
function billingPanel() {
  if(temporarySampleLogin() || (!billing?.configured && !billing?.required)) return "";
  const checkout = ["pending","canceled","incomplete_expired"].includes(billing.status);
  return section(
    "Test subscription",
    note(billing.configured
      ? "Test mode only. No real charges. A test subscription does not enable live banking."
      : "Test billing is unavailable. You can still manage your account and connections.") +
    note("Access status · " + (billing.status || "unavailable")) +
      '<div class="actions">' +
      (billing.configured && checkout
        ? action("checkout", billing.hasCustomer ? "Retry test checkout" : "Open test checkout", "smallbtn secondary") : "") +
      (billing.configured && billing.hasCustomer ? action("portal", "Manage test subscription", "smallbtn secondary") : "") +
      action("retry", "Refresh status") +
      "</div>",
  );
}
function expiredConnections() {
  const p=billing?.permissions;
  if(!p) return section("Connections",note("Couldn’t load your connections. Refresh status to try again.") + action("retry","Refresh status"));
  const controls=[
    p.review && action("pilot-erase",p.review==="live"?"Disconnect and erase private review":"Erase practice review","quiet danger"),
    p.push && action("withdraw-push","Turn off push notifications","quiet"),
    p.ai && action("withdraw-ai","Turn off AI sharing","quiet"),
    p.sandbox && action("plaid-disconnect","Disconnect Plaid Sandbox","quiet danger"),
    p.credit && action("credit-disconnect","Disconnect sample credit","quiet danger"),
    p.sample && action("sample-disconnect","Disconnect sample household","quiet danger"),
  ].filter(Boolean);
  return section("Connections",controls.length ? note("Subscription changes do not disconnect these services. Download your budget before removing a plan.") +
    '<div class="actions">'+controls.join("")+'</div>' : note("No active connections to remove."));
}
async function withdrawPermission(permission) {
  const result=await api("account/withdraw",{confirm:true,permission,revision:billing.permissions.revision});
  await load();
  render();
  announce(permission==="ai"?"AI sharing is off.":result.cleanupPending?"Push is off. Bank notification cleanup is pending.":"Push is off.");
}
async function downloadBudget() {
  closeEditor();
  const data=await api("account/export",{confirm:true});
  const url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}));
  const link=document.createElement("a");
  link.href=url;
  link.download="PennyKeel-budget-"+data.exportedAt.slice(0,10)+".json";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function factorField(recovery = false) {
  if (recovery) {
    return '<label>Recovery code<input name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="40" required></label>';
  }
  return '<label>Code from your authenticator<input name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" title="Enter the six digits from your authenticator." required></label>';
}

function challengePage() {
  const title = useRecoveryCode ? "Use a recovery code" : "Two-step verification";
  const hint = useRecoveryCode
    ? "Enter one of the single-use codes you saved when you set up your authenticator."
    : "Open your authenticator app and enter the six-digit code for PennyKeel.";
  return `<div class="login-wrap"><header class="login-top">${mark}</header><main id="main" class="verify-login"><section class="login-card"><h1>${title}</h1>
    <p class="muted">${hint}</p><form id="signin-factor" class="form">${factorField(useRecoveryCode)}${err}<button class="btn" type="submit">Verify and sign in</button></form>
    <div class="security-links">${action("use-verified-signin", useRecoveryCode ? "Use my authenticator instead" : "Use a recovery code")}${action("back-to-signin", "Back to sign in")}</div>
  </section></main></div>`;
}

async function openAccountClosure() {
  let check;
  try { check=await api("account/close"); }
  catch (error) {
    if(error.status!==409) throw error;
    openDialog("Before deleting your account",note(error.message));
    return;
  }
  const {demo,mfa,expiresAt,proof}=check;
  const title=demo?"Delete this demo?":"Permanently delete your account?";
  const warning=demo?"This removes this temporary login and its sample household. You can start a new demo at any time.":
    "This deletes "+user.email+" and its household, budget, profile and sign-in settings. All sessions will end. Download your budget first if you need a copy. You cannot undo this.";
  const code=mfa?'<label>Authenticator or unused recovery code<input name="code" autocomplete="one-time-code" spellcheck="false" maxlength="40" required></label>':"";
  openDialog(title,`<form class="form" id="account-close" data-proof="${esc(proof)}" data-expires="${esc(expiresAt)}" data-demo="${demo}">
    ${note(warning)}
    ${demo?"":currentPasswordField+code+'<label>Type DELETE to confirm<input name="phrase" autocomplete="off" autocapitalize="characters" spellcheck="false" required pattern="DELETE"></label>'}
    ${err}<div class="actions">${action("close","Cancel","smallbtn secondary")}
      <button type="submit" class="quiet danger">${demo?"Delete demo":"Delete my account"}</button></div></form>`);
}

function accountSettingsPanel() {
  if (temporarySampleLogin()) {
    return section("Temporary demo", note("Use fictional details only. Demo changes are stored on the server. Abandoned demos are scheduled for cleanup after seven days. Create a personal login for a lasting plan.") +
      action("account-close","Delete this demo","quiet danger"));
  }
  const info = mfaStatus ? (mfaStatus.enabled ? "On" : mfaStatus.available ? "Off" : "Unavailable") : "";
  const hasBudget = state ? state.planning?.confirmed : billing?.permissions?.exportable;
  return section(
    "Your account",
    note(user?.email || "Personal workspace") +
    `<div class="account-option"><div><h3>Contact profile</h3><p class="small muted">Full name, phone and US mailing address. All fields are optional.</p></div>${action("account-profile", "Edit profile", "smallbtn secondary")}</div>
    <div class="account-option"><div><h3>Two-step verification${info ? " " + badge(info) : ""}</h3><p class="small muted">Use an authenticator app when you sign in.</p></div>${action("security-settings", "Manage security", "smallbtn secondary")}</div>
    <div class="account-option"><div><h3>Password & recovery</h3><p class="small muted">Change your password or save a reset key for later.</p></div>${action("password-manage","Manage password","smallbtn secondary")}</div>
    ${hasBudget ? `<div class="account-option"><div><h3>Budget copy</h3><p class="small muted">Download the selected plan’s settings, bills, goals and pay estimates as JSON.</p></div>${action("budget-export","Download budget","smallbtn secondary")}</div>` : ""}
    <details class="pk-closure"><summary>Account deletion</summary><p class="small muted">Review eligibility and download any budget copy you need first.</p>${action("account-close","Delete account","quiet danger foot-action")}</details>`
  );
}

async function openContactProfile() {
  const profile = await api("account/profile");
  if (!profile.editable) {
    openDialog("Contact profile", note("Contact editing is currently unavailable for this account."));
    return;
  }
  const addr = profile.address || {};
  const field = (key, label, value, auto, max, attributes = "") =>
    `<label>${esc(label)}<input name="${key}" autocomplete="${auto}" maxlength="${max}" value="${esc(value)}" ${attributes}></label>`;
  openDialog("Contact profile",
    `<form id="contact-profile" class="form" data-revision="${esc(profile.revision)}">
      <p class="panelintro">All fields are optional. To remove a saved detail, clear the field and save.</p>
      ${field("fullName", "Full name", profile.fullName, "name", 150)}
      ${field("phone", "US phone number", profile.phone, "tel", 30, 'type="tel"')}
      <fieldset><legend>US mailing address</legend>
        ${field("line1", "Street address or PO box", addr.line1, "address-line1", 160)}
        ${field("line2", "Apartment, suite or unit", addr.line2, "address-line2", 100)}
        ${field("city", "City", addr.city, "address-level2", 100)}
        <div class="twocol">${field("state", "State or territory (2 letters)", addr.state, "address-level1", 2, 'pattern="[A-Za-z]{2}" autocapitalize="characters"')}
        ${field("zip", "ZIP code", addr.zip, "postal-code", 10, 'pattern="[0-9]{5}(-[0-9]{4})?"')}</div>
      </fieldset>
      ${err}<div data-reload-profile hidden>${action("account-profile", "Reload saved profile")}</div>
      <div class="actions">${action("close", "Cancel", "smallbtn secondary")}<button type="submit" class="btn">Save contact details</button></div>
    </form>`);
}

const currentPasswordField = '<label>Current password<input type="password" name="password" autocomplete="current-password" maxlength="128" required></label>';

const newPasswordFields = '<label>New password<input type="password" name="next" minlength="12" maxlength="128" autocomplete="new-password" required></label>' +
  '<label>Repeat new password<input type="password" name="repeat" minlength="12" maxlength="128" autocomplete="new-password" required></label>';

function passwordDialog(reset=false, issue=false) {
  if (reset) return openDialog("Reset your password", `<form class="form" id="password-reset">
    <p>Use the reset key you saved in Accounts. This signs out all sessions. You’ll still need any two-step verification you set up.</p>
    <label>Email address<input type="email" name="email" autocomplete="username" maxlength="254" required></label>
    <label>Saved password reset key<input type="password" name="key" autocomplete="off" maxlength="399" required></label>
    ${newPasswordFields}
    <p class="small muted">No reset key? If you still have access, open Accounts → Manage password. Authenticator recovery codes are separate. Email reset isn’t available.</p>
    ${btns("Reset password")}</form>`);
  openDialog(issue?"Create a reset key":"Change password",`<form class="form" id="password-manage" data-mode="${issue?"issue":"change"}">
    ${issue?'<p>Save this key in a password manager. You can use it once within a year if you forget your password. Keep it private.</p>':
      mfaStatus?.available?action("password-issue","Create a password reset key","smallbtn secondary"):""}
    <p class="small muted">${issue?"Creating a key keeps your password. It":"Changing your password"} replaces any previous reset key and signs out your other sessions.</p>
    ${currentPasswordField}${mfaStatus?.enabled?'<label>Authenticator or recovery code<input name="code" autocomplete="one-time-code" spellcheck="false" maxlength="40" required></label>':""}
    ${issue?"":newPasswordFields}${btns(issue?"Create key":"Change password")}</form>`);
}
function showResetKey(result) {
  openDialog("Save your reset key",`<div class="recovery-content">
    <p>This key is shown once. It expires ${esc(new Date(result.expires).toLocaleDateString())} or when you change your password or replace the key.</p>
    <label>Password reset key<textarea data-recovery-code readonly rows="6" spellcheck="false" autocomplete="off">${esc(result.key)}</textarea></label>
    ${action("copy-reset-key","Copy key","smallbtn secondary")}<p class="small" role="status" data-copy-status></p>
    ${action("close","I’ve saved my key","btn")}</div>`,{showClose:false});
}

async function refreshEnrollment() {
  const owner = user?.id;
  const status = await api("pilot").catch(() => null);
  if (!owner || owner !== user?.id) return;
  pilot = status ? {...status,ready:plan?.status==="ready"&&!plan.paydayReview&&!plan.creditHoldReasons?.length} : null;
  render();
}

async function openSecuritySettings() {
  mfaStatus = await api("security/mfa");
  render();
  if (!mfaStatus.available) {
    openDialog("Two-step verification", note("Authenticator settings are currently unavailable. Please try again later."));
  } else if (mfaStatus.enabled) {
    openDialog("Two-step verification is on", `<form id="mfa-disable" class="form">
      <p class="panelintro">To turn it off, confirm your password and a code from your authenticator or a saved recovery code. Your other sessions will be signed out.</p>
      ${currentPasswordField}<label>Authenticator or recovery code<input name="code" autocomplete="one-time-code" spellcheck="false" maxlength="40" required></label>
      ${btns("Turn off two-step verification")}</form>`);
  } else {
    openDialog("Set up an authenticator", `<form id="mfa-start" class="form">
      <p class="panelintro">Confirm your PennyKeel password, then add PennyKeel to your authenticator app. We’ll give you recovery codes once you confirm setup.</p>
      ${currentPasswordField}${btns("Continue setup")}</form>`);
  }
}

function showMfaConfirmation(setup) {
  if (!/^[A-Z2-7]+=*$/i.test(setup.secret || "")) throw Error("Authenticator setup could not start. Try again.");
  let appLink = "";
  try {
    const uri = new URL(setup.otpauthUri);
    if (uri.protocol === "otpauth:" && uri.host === "totp" && uri.searchParams.get("secret") === setup.secret) {
      appLink = `<a class="smallbtn secondary" href="${esc(uri.href)}">Open authenticator app</a>`;
    }
  } catch { /* Manual setup remains available. */ }
  openDialog("Connect your authenticator",
    `<form id="mfa-confirm" class="form">
      <div data-qr-wrap hidden><p class="panelintro">Open the scanner in your authenticator app and scan this code.</p><canvas class="auth-qr" role="img" aria-label="Scan with your authenticator app"></canvas></div>
      <p class="panelintro">For manual setup, add a time-based account named PennyKeel and enter this key.</p>
      <div class="auth-key"><code data-setup-key>${esc(setup.secret)}</code><div class="actions">${action("copy-setup-key", "Copy setup key")}${appLink}</div><p class="small" role="status" data-copy-status></p></div>
      ${factorField()}${btns("Turn on two-step verification")}
    </form>`);
  if (!appLink) return;
  const wrapper = editor.querySelector("[data-qr-wrap]");
  import("/authenticator-qr.mjs").then(({drawAuthenticatorQr}) => {
    if (!wrapper.isConnected || !editor.open) return;
    drawAuthenticatorQr(wrapper.querySelector("canvas"), setup.otpauthUri);
    wrapper.hidden = false;
  }).catch(() => { /* The same secret is available for manual setup. */ });
}

function showRecoveryCodes(codes) {
  if (!Array.isArray(codes) || !codes.length) throw Error("Your authenticator is enabled. Recheck security settings before signing out.");
  openDialog("Save your recovery codes",
    `<div class="recovery-content"><p>Two-step verification is on. Each code can sign you in once if you lose access to your authenticator. Save them in your password manager or another secure place before closing.</p>
      <ul class="recovery-list">${codes.map(code => `<li><code data-recovery-code>${esc(code)}</code></li>`).join("")}</ul>
      <div class="actions">${action("copy-recovery", "Copy codes", "smallbtn secondary")}${action("download-recovery", "Download codes", "smallbtn secondary")}</div>
      <p class="small" role="status" data-copy-status></p>${action("close", "I’ve saved my codes", "btn")}</div>`,
    {showClose:false});
}

function recoveryText() {
  return Array.from(editor.querySelectorAll("[data-recovery-code]"), el => el.textContent).join("\n");
}
async function copySecurityText(text, success) {
  const status = editor.querySelector("[data-copy-status]");
  try {
    await navigator.clipboard.writeText(text);
    if (status) status.textContent = success;
  } catch {
    if (status) status.textContent = "Select the text and copy it manually.";
  }
}
function downloadRecovery() {
  const content = recoveryText();
  if (!content) return;
  const url = URL.createObjectURL(new Blob(["PennyKeel recovery codes\n\n" + content + "\n"], {type:"text/plain;charset=utf-8"}));
  const link = document.createElement("a");
  link.href = url;
  link.download = "PennyKeel-recovery-codes.txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function accountsPage() {
  const real = plaid?.environment === "production";
  const live = livePanel(pilot,user,{esc,action,nav,note,usd,mfaStatus});
  if (pilot?.live?.phase || source()==="live") return intro("Accounts") +
    `<div class="panels"><div class="stack">${live || note("Reload to check your private review.")}</div><div class="stack">${accountSettingsPanel()}${billingPanel()}
    ${source()==="live" ? section("Your plan",note("Your private plan uses only your selected accounts. Check your next payday, bills and checking cushion.") + action("settings","Plan settings","smallbtn secondary")+coachButton("about","About me")) : ""}</div></div>`;
  const bankAccounts = plaid?.accounts || [];
  const linkContent = plaid?.connected
    ? note(
        (plaid.institution || "Linked bank") +
          " · Last balance check " +
          when(plaid.asOf),
      ) +
      list(
        bankAccounts.map(
          (a) =>
            `<li class="row"><div><h3>${esc(a.label)}</h3><span class="small">${esc(a.subtype)} · ${esc(a.currency || "Unknown currency")}</span></div><strong>${usd(a.availableCents)}</strong></li>`,
        ),
        "Waiting for eligible account balances.",
      ) +
      '<div class="actions h-space">' +
      action(
        "choose-account",
        "Choose planning accounts",
        "smallbtn secondary",
      ) +
      action("plaid-disconnect", "Disconnect bank", "quiet danger") +
      "</div>"
    : note(
        plaid?.configured
          ? real
            ? "Authorize read-only access to checking and savings in Plaid Link."
            : "This installation supports fictional institutions through Plaid Sandbox."
          : "A production bank connection needs provider credentials and approval for this installation.",
      ) +
      (plaid?.configured
        ? action(
            "plaid-link",
            real ? "Connect with Plaid" : "Connect Plaid Sandbox",
            "btn",
          )
        : '<p class="availability">Bank enrollment is unavailable here.</p>');
  const bankPanel = plaid?.connected || (!temporarySampleLogin() && !pilot?.live?.enabled && (plaid?.configured || !live))
    ? section(real ? "Bank connection" : "Plaid Sandbox", linkContent) : "";
  const sampleAccounts = (state.accounts || []).filter((a) =>
    ["checking", "savings"].includes(a.kind),
  );
  const sampleContent = isSample()
    ? list(
        sampleAccounts.map(
          (a) =>
            `<li class="row"><div><h3>${esc(a.label)}</h3><span class="small">Fictional ${esc(a.kind)}</span></div><strong>${usd(a.availableCents)}</strong></li>`,
        ),
        "No sample accounts.",
      ) + action("sample-disconnect", "Disconnect sample", "quiet foot-action")
    : note("Use an example household to test the planner.") +
      action("sample", "Choose a sample household", "smallbtn secondary");
  return (
    intro(
      "Accounts",
      action("settings", "Plan settings", "smallbtn secondary"),
    ) +
    `<div class="panels"><div class="stack">${accountSettingsPanel()}${live}${bankPanel}${section("Sample accounts", sampleContent)}</div><div class="stack">${section("Planning account", note(source() === "plaid" ? "Recommendations use your selected checking account." : isSample() ? "Recommendations use the fictional household’s checking account." : "Choose a checking account to start your plan."))}${section("Credit connection", note(credit?.connected ? (credit.mode === "demo" ? "Fictional credit file connected." : "Credit monitoring connected.") : "Credit access is optional and requires separate consent.") + nav("credit", "Open credit →"))}${billingPanel()}</div></div>`
  );
}
function render() {
  document.title = user
    ? views[view] + " · " + brandName
    : brandName + " · Household cash planner";
  if (!user) {
    app.innerHTML = login();
    return;
  }
  if (!state) {
    app.innerHTML =
      '<header class="app-top"><div class="bar">' +
      mark +
      action("signout", "Sign out") +
      '</div></header><main class="shell h-space" id="main">' +
      (billing?.required ? billingPanel() + accountSettingsPanel() + expiredConnections() : note("Loading your workspace…")) +
      "</main>";
    return;
  }
  if (Date.now()>=expiresAt) expirePlan();
  const queryField=view==="penney" ? ".pn-form input" : view==="plan" ? "#ask-penney input" : null;
  const priorInput=queryField && penneyOwner===accountKey() && app.querySelector(queryField);
  const draft=priorInput && {text:priorInput.value,focused:document.activeElement===priorInput,
    start:priorInput.selectionStart,end:priorInput.selectionEnd};
  penneyOwner=queryField?accountKey():null;
  const previous = app.querySelector("[data-forecast]");
  const keep = previous && previous.dataset.account===accountKey();
  const simulation = keep ? captureForecast(previous) : null;
  const focus = keep && ["[data-pay]","[data-pay-date]","[data-purchase]","[data-purchase-date]","[data-frequency]","#fc-date"].find(s=>document.activeElement?.matches(s));
  const spendingSelection = view === "spending" ? {
    mode: app.querySelector('[data-mode][aria-pressed="true"]')?.dataset.mode,
    month: app.querySelector('[data-month][aria-pressed="true"]')?.dataset.month,
  } : null;
  const activity=view==="activity" && app.querySelector("[data-activity]");
  const filters=activity && activity.dataset.account===activityKey() ? {
    mode:activity.querySelector('[data-tx-filter][aria-pressed="true"]')?.dataset.txFilter,
    query:activity.querySelector("input")?.value
  } : null;
  app.innerHTML = shell({
      plan: today,
      details: planPage,
      more: () => morePage(state,{...coachUI,demo:temporarySampleLogin()}),
      budget: () => budgetPage(plan,state,{intro,action,nav,esc,when,usd,bank,
        refreshing:waiting && mayRetry() && !failures,
        payForecast:monthlyForecast(monthlyPayHistory(planningContext()),coachUI)}),
      outlook: () => outlookPage(planningContext(),coachUI),
      roadmap: () => roadmapPage(planningContext(),coachUI),
      penney: () => penneyPage(penneyContext()),
      privacy: () => privacyPage(state.analyst,coachUI),
      autopay: () => autopayPage(coachUI),
      alerts: () => alertsPage(state.alerts,source(),waiting,{intro,action,nav,section,note,esc}),
      payday: () => paydayPage(plan,bank,state,{intro,action,nav,section,note,when,usd,esc,line,err,actionRow}),
      forecast: () => forecastPage(plan,{intro,action,nav,section,note,entries,when,usd,esc}),
      bills: billPage,
      pilot: () => pilotPage(pilot,{intro,action,nav,section,note,entries,when,usd,esc,line}),
      spending: () => spendingPage(bank,bankError,spendingContext()),
      activity: txPage,
      credit: creditPage,
      collections: creditPage,
      monitor: monitorPage,
      accounts: accountsPage,
    }[view](),
  );
  updateStatus();
  if(view==="activity") wireActivity(app,bank,spendingContext(),activityKey(),filters);
  if(view==="budget") wireBudget(app,plan,{esc,when,usd});
  if(view==="outlook") wireOutlook(app);
  if(view==="penney") wirePenney(app,penneyContext);
  const input=draft && app.querySelector(queryField);
  if(input) {
    input.value=draft.text;
    if(draft.focused){
      input.focus({preventScroll:true});
      input.setSelectionRange(draft.start,draft.end);
    }
  }
  if(view==="autopay") wireAutopay(app,api,coachUI);
  const forecast = app.querySelector("[data-forecast]");
  if (forecast) {
    forecast.dataset.account=accountKey();
    wireForecast(forecast,plan,{usd,when,line,esc});
    restoreForecast(forecast,simulation);
    if (focus) forecast.querySelector(focus)?.focus({preventScroll:true});
  }
  const spending = app.querySelector("[data-spending]");
  if (view==="alerts") void deviceStatus(app,state.alerts).catch(()=>{});
  if (spending) wireSpending(spending,bank,spendingContext(),spendingSelection);
}
function sampleDialog() {
  if (state.connection?.enabled && !isSample()) {
    confirmAction(
      "Switch to your sample household?",
      "Your planner will use the fictional account balances and bills.",
      "choose-existing-sample",
    );
    return;
  }
  openDialog(
    "Choose a sample household",
    note(
      "Choosing a scenario loads fictional checking, savings and bills into this planner.",
    ) +
      `<form class="form" id="sample"><label>Sample household<select name="scenario">${entries(state.connection?.scenario ? { [state.connection.scenario]: scenarios[state.connection.scenario] } : scenarios, state.connection?.scenario || "steady")}</select></label>${check("sample", "Use fictional data for this plan.", false, true)}${btns("Load sample household")}</form>`,
  );
}
function chooseAccounts() {
  const list = plaid?.accounts || [],
    checking = list.filter(
      (a) => a.subtype === "checking" && a.currency === "USD",
    ),
    savings = list.filter(
      (a) => a.subtype === "savings" && a.currency === "USD",
    );
  if (!checking.length) {
    announce("No supported USD checking account is available.");
    return;
  }
  openDialog(
    "Choose planning accounts",
    `<form id="planning" class="form"><label>Checking account<select name="checking">${entries(Object.fromEntries(checking.map((a) => [a.id, a.label])), state.planning?.primaryAccountId)}</select></label>${savings.length ? "<h3>Include savings balances</h3>" + savings.map((a) => `<label class="check"><input name="savings" type="checkbox" value="${esc(a.id)}"${(state.planning?.savingsAccountIds || []).includes(a.id) ? " checked" : ""}>${esc(a.label)}</label>`).join("") : ""}${check("consent", "I reviewed the bills and expenses for these accounts and want to use them for planning.", false, true)}${btns("Use selected accounts")}</form>`,
  );
}
async function showLiveAccounts() {
  const {accounts}=await api("pilot/accounts",{});
  openDialog("Select your accounts",picker(accounts,{esc,usd}));
}
async function openPlaid(live=false) {
  const { linkToken } = live ? await api("pilot/link",{consent:true}) : await api("plaid/link-token", {});
  if (!linkToken) throw Error("Bank enrollment could not start.");
  if (!window.Plaid)
    await new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
      s.onload = resolve;
      s.onerror = () => {
        s.remove();
        reject(Error("Plaid Link could not load."));
      };
      document.head.append(s);
    });
  const handler = window.Plaid.create({
    token: linkToken,
    onSuccess: async (token) => {
      try {
        await api(live ? "pilot/exchange" : "plaid/exchange", { publicToken: token });
        await load();
        render();
        if(live) await showLiveAccounts();
        else chooseAccounts();
      } catch (e) {
        announce(e.message);
      } finally {
        handler.destroy();
      }
    },
    onExit: async () => {
      handler.destroy();
      if(live && user) try { await load(); render(); } catch (error) { announce(error.message); }
    },
  });
  handler.open();
}
function confirmAction(title, message, key, attrs = "") {
  openDialog(
    title,
    note(message) +
      '<div class="actions">' +
      action("close", "Cancel", "smallbtn secondary") +
      action(key, "Confirm", "btn", attrs) +
      "</div>",
  );
}
async function authenticate(credentials, create, initializingDemo=false) {
  const session = await api(
    "auth/" + (create ? "signup" : "signin"),
    credentials,
  );
  if (session.mfaRequired) {
    if (!session.challenge) throw Error("Two-step verification could not start. Sign in again.");
    signInChallenge = session.challenge;
    useRecoveryCode = false;
    auth = "signin";
    render();
    app.querySelector('[name="code"]')?.focus();
    return;
  }
  user = session.user || (await api("session")).user;
  if (!user) throw Error("Your session could not be opened.");
  if (!initializingDemo || !temporarySampleLogin()) await load();
}
async function demo() {
  const password = crypto.randomUUID() + "aA1!";
  await authenticate(
    { email: "sample-" + crypto.randomUUID() + "@example.invalid", password },
    true, true,
  );
  // Initialize the sample before fetching the full workspace for the first time.
  if (!temporarySampleLogin()) throw Error("Please reopen the demo.");
  try {
    await api("profile", {
      name: "Sample household",
      essentialsCents: 62000,
      cushionCents: 40000,
      horizonDays: 14,
      goal: "balanced",
      nextPayday: firstOfNextMonth(),
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
    });
    await api("connect", { scenario: "steady", consent: true });
  } finally {
    await load();
    navigate("plan");
  }
}
async function stripe(path) {
  const result = await api(path, {}),
    url = new URL(result.url);
  if (
    url.protocol !== "https:" ||
    !["billing.stripe.com", "checkout.stripe.com"].includes(url.hostname)
  )
    throw Error("A valid billing link is unavailable.");
  location.assign(url.href);
}
const requestAlert = fields => api("alerts",{
  source:source(),primaryAccountId:state.planning.primaryAccountId,deviceId:state.alerts.deviceId,...fields,
});
async function changeAlert(fields,message) {
  const result=await requestAlert(fields);
  await load();
  if(editor.open) closeEditor();
  render();
  announce(result.cleanupPending?"Push is off. PennyKeel will ignore further bank notices.":message);
}
function clearUser() {
  penneyOwner=null;
  clearPenney();
  clearTimeout(noticeTimer);
  notice.hidden = true;
  notice.textContent = "";
  user = null;
  state = null;
  plan = null;
  ++loadVersion;
  resetUpdates();
  credit = null;
  plaid = null;
  pilot = null;
  bank = null;
  billing = null;
  sampleEventKey = null;
  signInChallenge = null;
  useRecoveryCode = false;
  mfaStatus = null;
  view = "plan";
  auth = "signin";
  if (editor.open) closeEditor();
  render();
}
const commands = {
  "open-outlook": b=>{
    const mode=b.dataset.mode;
    navigate("outlook");
    for(const tab of app.querySelectorAll("[data-ol-test]"))if(tab.dataset.olTest===mode)tab.click();
  },
  "goal-edit": b=>{
    if(!state.planning?.confirmed)return navigate("accounts");
    let goal=b.dataset.id?state.goals?.items.find(g=>g.id===b.dataset.id):undefined;
    if(b.dataset.id&&!goal)return announce("Reopen Goals & savings to review this goal.");
    if(b.dataset.draft) {
      const draft=JSON.parse(b.dataset.draft);
      goal={...goal,label:draft.label,targetCents:draft.targetCents,savedCents:draft.savedCents,dueDate:draft.dueDate};
    }
    openDialog(goal?.id?"Edit goal":"New savings goal",goalEditor(state,goal,coachUI));
    wireGoalEditor(editor.querySelector("#saving-goal"),coachUI);
  },
  "goal-remove": b=>{
    const form=b.form;
    form.innerHTML=note("Remove this goal from your plan? Your bank balance will stay the same.")+btns("Remove goal");
    form.dataset.remove="yes";
    form.querySelector("button").focus();
  },
  "reserve-settings": ()=>{
    if(!state.planning?.confirmed)return navigate("accounts");
    openDialog("Recovery targets",reserveEditor(state,coachUI));
  },
  coach: b => {
    if (!state?.planning?.confirmed) return;
    const demo=temporarySampleLogin();
    const tab=demo && !["essentials","income"].includes(b.dataset.tab)?"essentials":b.dataset.tab;
    const reminder=demo?note("Use fictional amounts. Create a personal account to add profile details or import a paycheck."):"";
    openDialog(demo?"Practice budget":"Personalize your plan", reminder+coachEditor(state,plan,bank,tab,coachUI));
    const form=editor.querySelector("#coach");
    if(demo) {
      form.querySelector('[data-section="about"]')?.remove();
      form.querySelector('#ce-about')?.remove();
      form.querySelector('[data-pay-file]')?.parentElement.remove();
      const label=form.querySelector('#ce-income [name="label"]');
      if(label) {
        label.defaultValue="";
        label.disabled=true;
        label.parentElement.hidden=true;
      }
    }
    if(b.closest(".pn-turn:last-child")) form.dataset.recheck="yes";
    if(b.dataset.estimate && !state.coach?.income && b.dataset.tab==="income" && currentBank()) {
      const fields=form.querySelector("#ce-income").elements;
      const trial=Number(b.dataset.estimate);
      if(Number.isSafeInteger(trial) && trial>0 && trial<=1e10 && fields.date.value===plan.forecast?.nextPayday)
        fields.baseCents.defaultValue=dollars(trial);
    }
    wireCoachEditor(form);
    if(b.dataset.importPay) form.querySelector('[data-pay-file]:not(:disabled)')?.click();
  },
  ask: b=>talkToPenney(b.textContent),
  privacy: ()=>navigate("privacy"),
  analyst: briefingDialog,
  "account-profile": openContactProfile,
  "budget-export": () => confirmAction("Download your budget?",
    "This file includes private amounts, bill names and goal names. Keep it somewhere secure. It omits bank activity, account identifiers, contact details and review history.",
    "confirm-budget-export"),
  "confirm-budget-export": downloadBudget,
  "account-close": openAccountClosure,
  "withdraw-ai": () => withdrawPermission("ai"),
  "withdraw-push": () => withdrawPermission("push"),
  "password-manage": ()=>passwordDialog(),
  "password-issue": ()=>passwordDialog(false,true),
  "password-reset": ()=>passwordDialog(true),
  "copy-reset-key": ()=>copySecurityText(recoveryText(),"Reset key copied."),
  "security-settings": openSecuritySettings,
  "copy-setup-key": () => copySecurityText(editor.querySelector("[data-setup-key]").textContent, "Setup key copied."),
  "copy-recovery": () => copySecurityText(recoveryText(), "Recovery codes copied."),
  "download-recovery": downloadRecovery,
  "use-verified-signin": () => {
    useRecoveryCode = !useRecoveryCode;
    render();
    app.querySelector('[name="code"]')?.focus();
  },
  "back-to-signin": () => {
    signInChallenge = null;
    useRecoveryCode = false;
    auth = "signin";
    render();
    app.querySelector('[name="email"]')?.focus();
  },
  "signup-tab": () => {
    auth = "signup";
    render();
  },
  "signin-tab": () => {
    auth = "signin";
    render();
  },
  demo,
  signout: async () => {
    await api("auth/signout", {});
    notifyTabs("signed-out");
    clearUser();
  },
  'purchase-forecast': b=>{
    if(!currentBank() || !plan?.forecast)return;
    const {amount,date,scenario,testPay,testPayDate}=b.dataset;
    navigate('forecast');
    const root=app.querySelector('[data-forecast]');
    if(!root || !applyPurchase(root,{amount:Number(amount),date,scenario,testPay:testPay?Number(testPay):undefined,testPayDate:testPayDate||undefined}))
      announce('Recheck the purchase date and amount in this forecast.');
  },
  nav: (b) => navigate(b.dataset.view),
  "alert-settings": () => openDialog("Alert preferences",alertPrefs(state.alerts,{esc,check,btns})),
  "alert-preview": () => openDialog("Notification preview",alertPreview({action})),
  "alert-read": (b) => changeAlert({action:"read",ids:b.dataset.id?[b.dataset.id]:
    state.alerts.items.filter(a=>!a.read).map(a=>a.id)},"Marked as read."),
  "push-start": () => setupPush(state.alerts,requestAlert,{action,openDialog,note,esc,err}),
  "push-enable": async b => {
    const publicKey=b.dataset.key;
    try {
      const endpoint=await subscribePush(publicKey);
      await changeAlert({action:"enable",consent:true,publicKey,endpoint},"Notifications enabled. Send a test to check delivery.");
    } catch(e) {
      const field=editor.querySelector("[data-form-error]");
      if (!field || e.status===401) throw e;
      field.textContent=e.message;
      if(e.code==="old-subscription") {
        b.hidden=true;
        b.insertAdjacentHTML("afterend",action("push-reset","Remove old subscription","smallbtn secondary"));
      }
    }
  },
  "push-reset": async b => {
    const field=editor.querySelector("[data-form-error]");
    try {
      await unsubscribePush();
      editor.querySelector('[data-action="push-enable"]').hidden=false;
      b.remove();
      field.textContent="Old subscription removed. Tap Enable notifications to continue.";
    } catch {
      field.textContent="Could not reset notifications. Check your browser settings and try again.";
    }
  },
  "push-test": () => changeAlert({action:"test",confirm:true},"Test accepted. Check your enrolled device for a PennyKeel notification."),
  "push-retry": () => changeAlert({action:"retry-hook"},"Bank alert status updated."),
  "push-stop": async () => {
    const local=await sameDevice(state.alerts.deviceId).catch(()=>false);
    await changeAlert({action:"disable"},"Device notifications turned off.");
    if(local) await unsubscribePush().catch(()=>announce("Push is off. You can also remove browser permission in device settings."));
  },
  close: () => closeEditor(),
  "go-accounts": () => {
    closeEditor();
    navigate("accounts");
  },
  settings: settingsDialog,
  "new-bill": () => showBill(),
  "reload-bill": reloadBill,
  "due-now": ()=>{
    if(!planReady())return navigate('bills');
    const rows=dueNow(checkingBillRows(),plan.forecast.days[0].date);
    if(rows.length===1)return showBill(rows[0].bill.id);
    if(!rows.length)return navigate('bills');
    openDialog('Bills to check',dueSheet(rows,coachUI));
  },
  bill: (b) => showBill(b.dataset.id),
  "delete-bill": () => toggleBillDeletion(true),
  "keep-bill": () => toggleBillDeletion(false),
  template: (b) => templateDialog(b.dataset.id),
  candidate: (b) => {
    const c = bank?.candidates?.find((x) => x.id === b.dataset.id);
    if (c) showBill(null, c);
  },
  "pattern-bill": (b) => {
    const {primary,tracked} = spendingContext();
    const item = bank?.spending?.patterns?.find(p => p.id === b.dataset.id && p.accountId === primary);
    if (item && !alreadyTracked(item,tracked,primary)) showBill(null, item);
  },
  event: eventDialog,
  sample: sampleDialog,
  "choose-existing-sample": async () => {
    await api("disconnect", {});
    await mutate(
      "connect",
      { scenario: state.connection.scenario, consent: true },
      "Sample accounts selected.",
    );
    navigate("plan");
  },
  "use-pay-date": (b) => {
    const date=bank?.payday?.sources[Number(b.dataset.index)]?.nextDate;
    const input=app.querySelector('#payday [name="nextPayday"]');
    if(date && input) {
      input.value=date;
      input.focus();
      announce("Date filled in. Confirm to update your plan.");
    }
  },
  "test-pay": (b) => {
    const field=b.dataset.estimate;
    const calendar=plan?.forecast ?? plan?.previewForecast;
    if(!["medianCents","lowCents"].includes(field) || !calendar || plan.paydayReview) return;
    const amount=bank?.payday?.sources[Number(b.dataset.index)]?.[field];
    if(!Number.isSafeInteger(amount) || amount<=0) return;
    navigate("forecast");
    const form=app.querySelector("[data-forecast]");
    if(!form) return;
    form.querySelector("[data-frequency]").value="once";
    const input=form.querySelector("[data-pay]");
    input.value=dollars(amount);
    input.dispatchEvent(new Event("input",{bubbles:true}));
    announce("Testing one check of "+usd(amount)+" on "+when(calendar.nextPayday)+". Your saved plan is unchanged.");
  },
  sync: async () => {
    if (inFlight) return;
    const before=bank, key=activityKey();
    clearTimeout(updateTimer);
    // Discard any older inbox read, even if the manual refresh fails.
    const version=++loadVersion;
    const task=inFlight={};
    try {
      await api("run", {});
      notifyTabs("changed");
      if (task!==inFlight || version!==loadVersion) return;
      if (!(await load())) return;
      render();
      if (task!==inFlight) return;
    } catch (error) {
      if (task!==inFlight) return;
      // The server may have invalidated our balance even if reloading failed.
      if (error.status!==401) {
        reloadSaved=true;
        holdPlan(false);
        render();
      }
      throw error;
    } finally {
      if (task===inFlight) {
        inFlight=null;
        if (waiting) retryAt=Date.now()+(reloadSaved ? 1500 : retryDelay(failures++));
        updateStatus();
        scheduleUpdate();
      }
    }
    if(!waiting) announce(planReady() ? bankCheckMessage(key===activityKey()?before:null,bank,state.profile?.timeZone) :
      plan?.paycheckHold || (plan?.paydayReview ? "Review the latest deposit in Payday manager." :
      plan?.issues?.[0] || plan?.creditHoldReasons?.[0] || "Check the full cash plan before spending."));
  },
  "ledger-edit": b=>{
    const {title,body}=ledgerEditor(b.dataset.kind,b.dataset.id||"",state,creditDay(state),coachUI);
    openDialog(title,body);
    wireLedgerEditor(editor);
  },
  "ledger-remove": b=>ledgerConfirm("remove",b.dataset),
  "ledger-clear": ()=>ledgerConfirm("clear"),
  "ledger-example": ()=>ledgerConfirm("example"),
  "ledger-bill": b=>{
    const {ranked}=creditSummary(state.ledger,creditDay(state),{
      bills:visibleBills(),bank,checking:state.planning.primaryAccountId,now:Date.now()});
    const first=ranked[0];
    if(!planReady() || !first || first.id!==b.dataset.id || first.payoffCents>payoffRoom(plan))
      return announce("Review your updated plan before adding a payoff.");
    showBill(null,null,{...first,id:billKey(first.id)});
  },
  "credit-bill": (b) => {
    const a = credit.accounts.find((a) => a.id === b.dataset.id);
    if (a) showBill(null, null, a);
  },
  "credit-sent": (b) => {
    const flag = credit.flags.find(
      (f) => f.accountId === b.dataset.id && f.status === "verified",
    );
    if (!flag) return;
    openDialog(
      "Record a sent payment",
      note(
        "Use this after sending money to the collector. Your planner will protect the amount in checking while you verify settlement.",
      ) +
        `<form id="credit-sent" class="form" ${idAttr(flag.accountId)}>${moneyField("amount", "Actual amount sent ($)", flag.amountCents)}${check("confirm", "I checked this amount against the payment I sent.", false, true)}${btns("Record payment sent")}</form>`,
    );
  },
  "dispute-credit": (b) =>
    confirmAction(
      "Mark this collection disputed?",
      "A disputed collection is excluded from extra payment recommendations.",
      "confirm-dispute",
      idAttr(b.dataset.id),
    ),
  "confirm-dispute": (b) =>
    mutate(
      "credit/verify",
      { accountId: b.dataset.id, disputed: true },
      "This collection is marked disputed.",
    ),
  match: (b) =>
    confirmAction(
      "Confirm this match?",
      "This will count the selected bank transaction toward this bill in the register.",
      "confirm-match",
      idAttr(b.dataset.id) + ' data-bill="' + esc(b.dataset.bill) + '"',
    ),
  "confirm-match": (b) =>
    mutate(
      "bank/match",
      { source: source(), billId: b.dataset.bill, transactionId: b.dataset.id },
      "Bank match recorded.",
    ),
  "undo-match": (b) => confirmAction(
    "Undo this match?",
    "This removes your confirmation and checks the bill against the bank activity again. No payment or bank transaction changes.",
    "confirm-undo-match",
    idAttr(b.dataset.id) + ' data-bill="' + esc(b.dataset.bill) + '"',
  ),
  "confirm-undo-match": (b) => mutate(
    "bank/match",
    {source:source(), billId:b.dataset.bill, transactionId:b.dataset.id, undo:true},
    "Match confirmation removed.",
  ),
  "plaid-link": () => openPlaid(false),
  "practice-start": () => confirmAction("Start a practice review?",
    "Save daily summaries for this fictional household for up to 60 calendar days. Temporary demos expire earlier. You can erase practice at any time.",
    "confirm-practice"),
  "confirm-practice": () => mutate("pilot/start",{consent:true,source:"sample"},"Practice started. Your bank is still disconnected."),
  "live-link": () => confirmAction("Connect for a private review?",
    "Share only the accounts you want reviewed at the bank. PennyKeel can read balances for all shared accounts. It uses only your selected balances and up to 120 days of selected transactions in the plan. Setup expires in 24 hours. The review starts only after you confirm your plan. No payments or trades.",
    "confirm-live-link"),
  "confirm-live-link": async () => { closeEditor(); await openPlaid(true); },
  "live-accounts": showLiveAccounts,
  "live-start": () => confirmAction("Start your 60-day review?",
    "Confirm your bills, expected payday and essential costs are complete. PennyKeel will check your bank daily and update stale data while you use the app, keep recent transactions and save daily summaries. After day 60 it stops reading, requests disconnection and keeps only the report. You can stop and erase it earlier. Check every payment yourself.",
    "confirm-live"),
  "confirm-live": async () => {
    await mutate("pilot/start",{consent:true,source:"live"},"Your 60-day review started.");
    navigate("pilot");
  },
  "pilot-erase": () => confirmAction(pilot?.mode==="live" ? "Disconnect and erase?" : "Erase practice review?",
    pilot?.mode==="live" ? "Stop reviews, remove the bank connection and erase your private plan and review history. This cannot be undone." :
      "Erase all saved practice days. Your sample plan will stay available.",
    "confirm-erase"),
  "confirm-erase": async () => {
    try { await mutate("pilot/erase",{confirm:true},"Review removed."); }
    catch(error) {
      closeEditor();
      await load();
      navigate("accounts");
      throw error;
    }
  },
  "choose-account": chooseAccounts,
  "plaid-disconnect": () =>
    confirmAction(
      "Disconnect bank?",
      "Bank updates will stop for this connection.",
      "confirm-plaid-disconnect",
    ),
  "confirm-plaid-disconnect": () =>
    mutate("plaid/disconnect", {}, "Bank disconnected."),
  "sample-disconnect": () =>
    confirmAction(
      "Disconnect sample household?",
      "The planner will stop reading the fictional accounts and erase any practice review.",
      "confirm-sample-disconnect",
    ),
  "confirm-sample-disconnect": () =>
    mutate("disconnect", {}, "Sample household disconnected."),
  "credit-demo": creditConsent,
  "credit-update": () =>
    mutate("credit/demo-update", {}, "Sample report updated."),
  "credit-refresh": () =>
    mutate("credit/refresh", {}, "Credit file refreshed."),
  "credit-alerts": () =>
    mutate(
      "credit/alerts",
      { enabled: !credit.alertsEnabled },
      "Credit alert settings saved.",
    ),
  "verify-credit": (b) => verifyCredit(b.dataset.id),
  "credit-disconnect": () =>
    confirmAction(
      "Disconnect credit?",
      "Credit updates will stop and the saved credit data for this connection will be removed.",
      "confirm-credit-disconnect",
    ),
  "confirm-credit-disconnect": () =>
    mutate("credit/disconnect", {}, "Credit disconnected."),
  checkout: () => stripe("billing/checkout"),
  portal: () => stripe("billing/portal"),
  retry: start,
};
async function saveForm(form) {
  const data = new FormData(form),
    get = (k) => String(data.get(k) || ""),
    yes = (k) => data.has(k),
    id = form.dataset.id;
  switch (form.id) {
    case "credit-entry": {
      const payload=ledgerFields(form);
      await mutate("credit-plan",payload,payload.status==="sent"?
        "Tracker updated. Check the payment in Bills to protect cash in transit.":
        "Tracker saved. Your cash plan is unchanged.");
      break;
    }
    case "ledger-confirm": {
      const {source,checking,version,group,operation}=form.dataset;
      const payload={source,checking,version:Number(version),action:operation,confirmed:true};
      if(operation==="remove")Object.assign(payload,{group,id});
      await mutate("credit-plan",payload,operation==="example"?"Fictional example loaded.":"Credit tracker updated.");
      break;
    }
    case "saving-goal":
    case "reserve-targets": {
      const payload=goalFields(form,cents,form.dataset.remove==="yes");
      await mutate("goals",payload);
      if(view!=="roadmap")navigate("roadmap");
      announce(payload.action==="remove"?"Savings goal removed.":payload.action==="reserves"?"Savings targets updated.":payload.protect?"Budget protection on. No money moved.":"Goal saved. No money moved.");
      break;
    }
    case "coach": {
      const payload=coachValues(form);
      const recheck=payload.income && form.dataset.recheck && view==="penney" ? recheckAfterPay(penneyContext()) : null;
      await mutate("coach",payload,payload.tab==="about"?"Personal details saved.":
        payload.tab==="essentials"?"Essentials budget updated.":payload.income?"Paycheck estimate saved.":"Paycheck estimate removed.");
      if (payload.income && plan?.paydayReview) announce("Estimate saved. Review recent deposits in Payday manager.");
      else if (payload.income && plan?.paycheckHold) announce(plan.paycheckHold);
      else if (recheck && state && view==="penney") recheck(penneyContext());
      break;
    }
    case "ask-penney":
      talkToPenney(get("question"),true);
      break;
    case "ai-privacy": {
      const choice=get("mode");
      try {
        const enabled=choice!=='off' && yes('chatEnabled');
        const include=enabled && yes('planChatEnabled');
        if(choice!==state.analyst.mode || enabled!==!!state.analyst.chatEnabled || include!==!!state.analyst.planChatEnabled)
          await savePrivacy(choice,form.dataset.scope,enabled,include);
        render();
        announce(choice==="off"?"AI sharing is off.":"AI privacy saved.");
      } catch(e) {
        if(e.status!==409) throw e;
        await load();
        render();
        announce("Your plan changed. Check your AI privacy setting and try again.");
      }
      break;
    }
    case "analyst":
      await requestBriefing(form);
      break;
    case "alerts-prefs":
      await changeAlert({action:"settings",prefs:{kinds:data.getAll("kind"),quiet:yes("quiet"),
        start:get("start"),end:get("end")}},"Alert preferences saved.");
      break;
    case "auth":
      await authenticate(
        { email: get("email"), password: get("password") },
        auth === "signup",
      );
      if (user) navigate(location.hash.slice(1));
      break;
    case "signin-factor": {
      const result = await api("auth/mfa", {challenge: signInChallenge, code: get("code").trim()});
      if (!result.user) throw Error("Sign in again to start a new verification.");
      signInChallenge = null;
      useRecoveryCode = false;
      user = result.user;
      await load();
      navigate(location.hash.slice(1));
      break;
    }
    case "account-close": {
      const demo=form.dataset.demo==="true";
      await api("account/close",{confirm:true,proof:form.dataset.proof,expiresAt:Number(form.dataset.expires),
        ...(demo?{}:{phrase:get("phrase"),password:get("password"),code:get("code").trim()})});
      notifyTabs("signed-out");
      clearUser();
      announce(demo?"Demo deleted.":"Your account and household have been deleted.");
      break;
    }
    case "contact-profile":
      await api("account/profile", {
        revision: Number(form.dataset.revision),
        fullName: get("fullName").trim(), phone: get("phone").trim(),
        address: Object.fromEntries(["line1", "line2", "city", "state", "zip"].map(k => [k, get(k).trim()])),
      });
      closeEditor();
      announce("Contact profile saved.");
      break;
    case "password-reset":
    case "password-manage": {
      const reset=form.id==="password-reset", issue=form.dataset.mode==="issue";
      if (!issue && get("next")!==get("repeat")) throw Error("The new passwords don’t match.");
      if (reset) {
        await api("auth/reset",{email:get("email"),key:get("key"),next:get("next")});
        clearUser();
        announce("Password reset. Sign in again and save a new reset key.");
      } else {
        const result=await api("security/password",{action:form.dataset.mode,password:get("password"),code:get("code"),next:get("next")});
        if (issue) showResetKey(result);
        else {
          closeEditor();
          announce("Password changed. Create a new reset key in Accounts.");
        }
      }
      break;
    }
    case "mfa-start": {
      const setup = await api("security/mfa/start", {password: get("password")});
      form.reset();
      showMfaConfirmation(setup);
      break;
    }
    case "mfa-confirm": {
      const result = await api("security/mfa/confirm", {code: get("code").trim()});
      mfaStatus = {enabled: true, available: true};
      render();
      showRecoveryCodes(result.recoveryCodes);
      // Never delay or replace the recovery dialog if the eligibility request fails.
      await refreshEnrollment();
      break;
    }
    case "mfa-disable":
      await api("security/mfa/disable", {password: get("password"), code: get("code").trim()});
      mfaStatus = {enabled: false, available: true};
      closeEditor();
      await refreshEnrollment();
      announce("Two-step verification turned off.");
      break;
    case "payday":
      if (form.elements.separatePay && !yes("separatePay") && get("nextPayday")===state.profile.nextPayday)
        throw Error("Check the box only if these are different checks. Otherwise choose the next date you expect or review your transactions.");
      await mutate("payday", {
        source:source(), primaryAccountId:state.planning.primaryAccountId,
        asOf:bank.asOf, expectedPayday:state.profile.nextPayday??null,
        reviewIds:bank.payday.newIds, nextPayday:get("nextPayday"), coachVersion:state.coach?.version??0,
        ...(plan?.paydayOverlap && yes("separatePay") && get("nextPayday")===state.profile.nextPayday ?
          {separatePay:true,previousDepositId:bank.payday.sources[0]?.deposits[0]?.id,
           previousDate:plan.paydayOverlap.lastDate}:{}),
      });
      announce(plan?.paydayReview ? "Date saved. Extras are still on hold because pay dates overlap." :
        plan?.status==="ready" && !plan.creditHoldReasons?.length ? "Payday confirmed. Your plan has been recalculated." :
        "Date saved. Open Plan to review the remaining items.");
      if(view==="payday") app.querySelector(plan?.paydayReview?".pd-next":".pd-cash")?.scrollIntoView({block:"start"});
      break;
    case "settings":
      await mutate(
        "profile",
        {
          name: get("name"),
          timeZone:
            (state.profile?.timeZone==="UTC" && !pilot?.history ? Intl.DateTimeFormat().resolvedOptions().timeZone : state.profile?.timeZone) ||
            Intl.DateTimeFormat().resolvedOptions().timeZone ||
            "UTC",
          horizonDays: state.profile?.horizonDays || 14,
          goal: get("goal"),
          essentialsCents: cents(get("essentials")),
          cushionCents: cents(get("cushion")),
          nextPayday: get("nextPayday"),
          ...settingsSnapshots.get(form),
          expectedPayday: form.dataset.payday || null,
          expectedSource: form.dataset.source || null,
          expectedChecking: form.dataset.checking || null,
        },
        "Plan settings saved.",
      );
      break;
    case "delete-bill": {
      const saved = billSnapshots.get(form);
      if (!saved) throw Error("This bill changed. Reload the register and check it again.");
      const {label, dueDate} = saved;
      await saveBillChange(form, "bills", {id, remove:true, expected:saved});
      // A one-time entry can have masked an installment with the same name and date.
      const replacement = !saved.templateId && visibleBills().some(b => b.templateId && b.dueDate === dueDate &&
        b.label.trim().toLowerCase() === label.trim().toLowerCase());
      announce(replacement
        ? "One-time bill deleted. Your monthly schedule still has a bill for that date."
        : `Deleted ${label} due ${billDate(saved)}.`);
      break;
    }
    case "bill": {
      const old = billSnapshots.get(form);
      if (id && !old) throw Error("Reload Bills to edit this bill.");
      const monthly = !old && get("recurrence") === "monthly";
      const bill = {
        label: get("label"),
        amountCents: cents(get("amount")),
        dueDate: get("dueDate"),
        priority: get("priority"),
        provider: old?.provider || "portal",
        status: monthly || form.dataset.creditVersion ? "open" : get("status"),
        reflected: monthly ? false : yes("reflected"),
        verified: yes("verified"),
        bankSource: source(),
        bankMerchant: get("merchant"),
        bankAccountId:
          get("account") || (old?.creditAccountId?.startsWith("ledger-") && old.bankAccountId) || state.planning.primaryAccountId || null,
        ...(form.dataset.credit
          ? { creditAccountId: form.dataset.credit }
          : {}),
      };
      if (old) Object.assign(bill, {id, expected:old});
      if(form.dataset.creditVersion)bill.creditVersion=Number(form.dataset.creditVersion);
      if (monthly) {
        bill.recurrence = "monthly";
        bill.amountMode = get("amountMode");
      }
      await saveBillChange(form, "bills", bill);
      const saved = visibleBills().find(b=>old ? b.id===id : b.label===bill.label.trim() && b.dueDate===bill.dueDate);
      revealBill(saved);
      const reserved = plan?.actions?.find(a=>a.billId===saved?.id)?.reservedCents;
      announce(!saved && monthly ? "Schedule saved. This date is beyond your current bill list." :
        saved && saved.bankAccountId!==state.planning.primaryAccountId ? "Bill saved outside your checking plan." :
        monthly && bill.amountMode==="variable" ? "Estimate saved. Open the bill to confirm this month’s amount." :
        bill.status==="paid" && reserved>0 ? "Marked paid. Money stays reserved until checking reflects the payment." :
        bill.status==="paid" ? "Marked paid. Check the bank match in Bills." : "Bill register updated.");
      break;
    }
    case "template": {
      const t = billSnapshots.get(form);
      if (!t) throw Error("Reload Bills to edit this schedule.");
      await saveBillChange(
        form,
        "templates",
        {
          id, expectedRevision:t.revision,
          label: get("label"),
          amountCents: cents(get("amount")),
          firstDueDate: get("firstDueDate"),
          priority: get("priority"),
          verified: yes("verified"),
          enabled: yes("enabled"),
          amountMode: get("amountMode"),
          provider: t.provider || "portal",
          bankSource: t.bankSource || source(),
          bankMerchant: t.bankMerchant || "",
          bankAccountId:
            t.bankAccountId || state.planning.primaryAccountId || null,
        },
        yes("enabled") ? "Monthly schedule updated." : "Schedule edits saved. Future bills are paused.",
      );
      const button = Array.from(app.querySelectorAll('[data-action="template"]')).find(b=>b.dataset.id===id);
      if (button && button.closest("details")) {
        button.closest("details").open = true;
        button.scrollIntoView({block:"center"});
      }
      break;
    }
    case "sample":
      await mutate(
        "connect",
        { scenario: get("scenario"), consent: yes("sample") },
        "Sample accounts connected.",
      );
      navigate("plan");
      break;
    case "pilot-selection":
      await mutate("pilot/select",{checking:get("checking"),savings:data.getAll("savings"),consent:yes("consent")},
        "Accounts selected. Bank activity will load automatically.");
      navigate("accounts");
      break;
    case "planning":
      await mutate(
        "planning",
        {
          source: "plaid",
          primaryAccountId: get("checking"),
          savingsAccountIds: data.getAll("savings"),
          confirmed: yes("consent"),
        },
        "Planning accounts selected.",
      );
      navigate("plan");
      break;
    case "credit-consent":
      await mutate(
        "credit/enroll",
        { mode: "demo", consent: yes("consent"), alertsEnabled: yes("alerts") },
        "Sample credit file connected.",
      );
      break;
    case "credit-sent":
      await mutate(
        "credit/payment-sent",
        { accountId: id, sentAmountCents: cents(get("amount")) },
        "Payment marked sent. Check settlement with your bank and collector.",
      );
      break;
    case "credit-verify":
      await mutate(
        "credit/verify",
        {
          accountId: id,
          verifiedCreditor: yes("creditor"),
          verifiedBalanceCents: cents(get("amount")),
          disputed: !yes("undisputed"),
          paymentDidNotSettle: yes("notSettled"),
        },
        "Verification saved.",
      );
      break;
    case "sample-event": {
      const payload = {
        billId: get("billId"),
        kind: get("kind"),
        ...(get("amount") ? { amountCents: cents(get("amount")) } : {}),
      };
      const signature = JSON.stringify(payload);
      if (sampleEventKey?.signature !== signature)
        sampleEventKey = { signature, id: crypto.randomUUID() };
      await mutate(
        "bank/sample-event",
        { ...payload, eventId: sampleEventKey.id },
        "Sample event observed. The register and plan have been updated.",
      );
      sampleEventKey = null;
      break;
    }
  }
}
async function guard(button, fn, form) {
  if (busy) return;
  busy = true;
  if (button) button.disabled = true;
  try {
    await fn();
  } catch (e) {
    const reauthentication = ["account-close", "password-manage", "mfa-start", "mfa-confirm", "mfa-disable"].includes(form?.id);
    let signedOut = e.status === 401 && !!user;
    if (signedOut && reauthentication) {
      try { signedOut = !(await api("session")).user; } catch { signedOut = false; }
    }
    if (signedOut) {
      clearUser();
      announce("Your session ended. Please sign in again.");
    } else if (e.status === 409 && form?.id === "contact-profile") {
      form.querySelector("[data-reload-profile]").hidden = false;
      form.querySelector("[data-form-error]").textContent = "Your saved profile changed. Reload it to edit the latest version.";
    } else if (form?.querySelector("[data-form-error]"))
      form.querySelector("[data-form-error]").textContent = e.message;
    else announce(e.message);
  } finally {
    busy = false;
    if (button) button.disabled = false;
  }
}
editor.addEventListener("cancel", (e) => {
  e.preventDefault();
  if (editor.querySelector("[data-recovery-code]") || (busy && editor.querySelector("#mfa-confirm, #password-manage, #password-reset, #analyst, #coach"))) return;
  closeEditor();
});
editor.addEventListener("close", () => {
  if (!editor.open) editor.replaceChildren();
});
document.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-action]");
  if (b && commands[b.dataset.action])
    guard(b, () => commands[b.dataset.action](b));
});
document.addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target,
    errNode = f.querySelector("[data-form-error]");
  if (errNode) errNode.textContent = "";
  guard(f.querySelector('button[type="submit"]'), () => saveForm(f), f);
});
document.addEventListener("input", (e) => {
  if(e.target.id==="cr-percent" && state?.ledger)
    document.getElementById("cr-reductions").innerHTML=targetResult(state.ledger.cards,e.target.value,coachUI);
});
document.addEventListener("change", (e) => {
  const f = e.target.form;
  if (!f) return;
  if(f.id==="ai-privacy" && ["mode","chatEnabled"].includes(e.target.name)) {
    const off=f.elements.mode.value==='off';
    const chat=f.elements.chatEnabled;
    if(off) chat.checked=false;
    chat.disabled=off || (state.analyst.status!=='ready' && !state.analyst.chatEnabled);
    const summary=f.elements.planChatEnabled;
    if(!chat.checked)summary.checked=false;
    summary.disabled=off || !chat.checked || (state.analyst.status!=="ready"&&!state.analyst.planChatEnabled);
  }
  if(f.id==="analyst" && e.target.name==="remember")
    f.querySelector('[type="submit"]').textContent=e.target.checked?"Remember & get briefing":"Share once & get briefing";
  if (f.id === "bill" || f.id === "template") {
    if (e.target.name==="status" && e.target.value==="open") f.elements.reflected.checked=false;
    setBillFields(f);
  }
  if (f.id === "sample-event" && e.target.name === "billId") {
    const b = visibleBills().find((b) => b.id === e.target.value);
    if (b) f.elements.amount.placeholder = dollars(b.amountCents);
  }
});
window.addEventListener("hashchange", () => {
  if (user && state) navigate(location.hash.slice(1));
});
async function start() {
  try {
    user = (await api("session")).user;
    if (user) {
      await load();
      const v = location.hash.slice(1);
      view = Object.hasOwn(views, v) ? v : "plan";
      if(!v)history.replaceState(null,"","#plan");
    }
    render();
  } catch {
    app.innerHTML =
      '<main class="loading" id="main">' +
      mark +
      "<h1>Planner unavailable</h1>" +
      note("Your planner could not reach its server.") +
      action("retry", "Try again", "btn") +
      "</main>";
  }
}
start();
