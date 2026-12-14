import {transactionTiming} from './bank-refresh.mjs';

// Turn bank labels into household categories for display only. Charges remain
// in the category assigned by the feed, including any matching refund.
const categories = [
  [/\bgrocer/, "Groceries"],
  [/\b(coffee|restaurant|fast food|dining|eating out|food delivery)|^food and drink/, "Dining & drinks"],
  [/^transportation gas\b|^gas( station)?$|\bfuel\b/, "Fuel"],
  [/^transportation|^transit|^parking/, "Transportation"],
  [/\binsurance\b/, "Insurance"],
  [/\bmortgage\b|^rent and utilities rent\b|^rent$/, "Housing"],
  [/^rent and utilities|^utilities|^telecom|^internet/, "Utilities & phone"],
  [/\bcredit card payment/, "Card payments"],
  [/\bbnpl\b|buy now pay later/, "Buy now, pay later"],
  [/^loan|\bcar payment/, "Loans"],
  [/^bank fees|^fees/, "Bank fees"],
  [/\batm\b|cash withdrawal/, "Cash withdrawals"],
  [/^general merchandise|^shopping|^retail|^superstores/, "Shopping"],
  [/\b(memberships?|subscriptions?|gyms?|fitness centers?)\b/, "Memberships & subscriptions"],
  [/^entertainment|^recreation/, "Entertainment"],
  [/^medical|^health|\bpharmacies\b/, "Health"],
  [/^personal care/, "Personal care"],
  [/^travel/, "Travel"],
  [/^home improvement/, "Home improvement"],
  [/^government|^tax/, "Government & taxes"],
  [/^general services/, "Services"],
  [/^bills/, "Bills"],
  [/^uncategorized|^other|^$/, "Other"],
];

export function categoryLabel(value) {
  const name = String(value || "").replace(/[_\s]+/g," ").trim().toLowerCase();
  return categories.find(([pattern]) => pattern.test(name))?.[1] || name[0].toUpperCase() + name.slice(1);
}

export function categoryGroups(month) {
  const groups = new Map();
  for (const [raw, amount] of Object.entries(month.byCategory)) {
    const label = categoryLabel(raw);
    if (!groups.has(label)) groups.set(label, {label, amountCents:0, ids:[]});
    const row = groups.get(label);
    row.amountCents += amount;
    row.ids.push(...(month.categoryIds?.[raw] || []));
  }
  return [...groups.values()].sort((a,b) => b.amountCents - a.amountCents || a.label.localeCompare(b.label));
}

const fullDate = {month:"short", day:"numeric", year:"numeric"};
const monthName = {month:"long", year:"numeric"};
const clock = {month:"short", day:"numeric", hour:"numeric", minute:"2-digit"};
const countText = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const normalize = value => String(value || "").normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu," ").trim();

export function alreadyTracked(pattern, bills, primary) {
  const name = normalize(pattern.merchant);
  return bills.some(b => (b.bankAccountId || primary) === pattern.accountId &&
    [b.label,b.bankMerchant].some(alias => name && normalize(alias) === name));
}

function charges(ids, context, pattern = false) {
  const {index, usd, when, esc, accountName, dates} = context;
  const rows = ids.map(id => index.get(id)).filter(Boolean).sort((a,b) => b.date.localeCompare(a.date));
  return '<ul class="sp-charges">' + rows.map(tx => {
    const refund = tx.amountCents < 0;
    if (!dates.has(tx.date)) dates.set(tx.date,when(tx.date,fullDate));
    const date = dates.get(tx.date);
    const description = pattern ? date : esc(tx.merchant || "Bank transaction");
    const detail = pattern ? "" : '<small>' + (refund ? "Refund · " : "") + date + ' · ' + esc(accountName(tx.accountId)) + '</small>';
    return `<li><span>${description}${detail}</span><strong>${usd(tx.amountCents)}</strong></li>`;
  }).join("") + '</ul>';
}

function breakdown(month, context) {
  const {usd, when, esc, spending} = context;
  const groups = categoryGroups(month);
  const isCurrent = month.month === spending.currentMonth;
  const name = when(month.month + "-01",monthName);
  const count = groups.reduce((n,g) => n+g.ids.length,0);
  const peak = Math.max(1,...groups.map(g=>Math.abs(g.amountCents)));
  const rows = groups.map(g => {
    const width = (100 * Math.abs(g.amountCents) / peak).toFixed(2);
    return `<details class="sp-item">
      <summary><span class="sp-row"><strong>${esc(g.label)}</strong><b>${usd(g.amountCents)}</b></span>
        <span class="sp-rail" aria-hidden="true"><i class="${g.amountCents < 0 ? "sp-refund" : ""}" style="width:${width}%"></i></span>
      </summary>${charges(g.ids, context)}
    </details>`;
  }).join("");
  const scale=Math.max(1,month.incomeCents,Math.abs(month.spendingCents));
  const strip=n=>'<div class="bp-spend-strip" aria-hidden="true"><i style="width:'+(100*Math.abs(n)/scale).toFixed(3)+'%"></i></div>';
  const summary = `<section class="hero">
      <span class="eyebrow">${name} · ${isCurrent ? "Month to date" : "Posted activity"}</span>
      ${month.transactionCount?`<div class="bp-spend-compare">
        <span>${month.spendingCents<0?'Net refunds':'Net spending'}</span>
        <strong>${usd(Math.abs(month.spendingCents))}</strong>
        ${strip(month.spendingCents)}
        <span>Identified income</span>
        <strong>${usd(month.incomeCents)}</strong>
        ${strip(month.incomeCents)}
      </div>`:'<h2>No activity</h2>'}
      <p class="small">${month.transactionCount ? countText(count,"spending transaction") : "No eligible posted transactions for this month."}</p>
    </section>`;
  return `<div class="sp-grid"><div class="stack">${summary}
    <p class="small muted sp-method">Includes bills across the selected accounts. Recognized refunds reduce spending when received. Transfers and pending charges are excluded.</p></div>
    <section class="panel"><h2>By category</h2>
      ${rows ? '<p class="small muted">Open a category to see its transactions.</p>' + rows :
       '<p class="panelintro">No posted spending to break down for this month.</p>'}
    </section></div>`;
}

function patternDetails(item, context) {
  const {esc, usd, when, action, nav, primary, tracked, accountName, spending} = context;
  const saved = alreadyTracked(item, tracked, primary);
  const past = item.predictedDate < spending.through;
  const review = saved ? nav("bills","View in Bills →") :
    item.accountId === primary ? action("pattern-bill","Review as bill","quiet",'data-id="' + esc(item.id) + '"') : "";
  return `<details class="sp-item">
    <summary><span class="sp-row"><strong>${esc(item.merchant)}</strong><b>${usd(item.amountCents)}</b></span>
      <span class="small muted">${past ? "Expected around " : "Next estimate · "}${when(item.predictedDate, fullDate)}${saved ? " · In Bills" : ""}</span></summary>
    <div class="sp-history">
      <p class="small muted">${esc(accountName(item.accountId))} · ${countText(item.count,"posted charge")}</p>
      ${charges(item.transactionIds,context,true)}
      ${past ? '<p class="small muted">This estimate has passed. Check the latest activity with the provider.</p>' : ""}
      ${review}
    </div></details>`;
}

function subscriptions(context) {
  const {spending, usd, section, note} = context;
  const possible = spending.patterns.filter(p => p.kind === "subscription");
  const other = spending.patterns.filter(p => p.kind === "other");
  const monthly = possible.reduce((n,p)=>n + p.amountCents,0);
  const summary = possible.length ? `<section class="hero"><span class="eyebrow">Estimated monthly cost</span>
      <h2>${usd(monthly)}</h2>
      <p>${usd(monthly * 12)} per year if these prices continue.</p></section>` : "";
  const explanation = '<p class="small muted sp-method">Estimates use the median charge for each service across recent months. Posted charges already count in your categories. Nothing is added to your bills automatically.</p>';
  const rows = list => list.map(p => patternDetails(p,context)).join("");
  return `<div class="sp-grid"><div class="stack">
    ${summary}${section("Possible subscriptions", possible.length
      ? '<p class="small muted">Open a service to review the charges.</p>' + rows(possible)
      : note("No clear monthly subscriptions yet. A service can go undetected if the charge varies or renews annually."))}
    ${possible.length ? explanation : ""}
    </div><div class="stack">
    ${section("Other recurring charges", other.length
      ? '<p class="small muted">These are separate from the subscription estimate.</p>' + rows(other)
      : note("No other consistent monthly charges found yet."))}
    <p class="small muted sp-method">PennyKeel looks for three consecutive months of similar posted charges to the same merchant on one account. A subscription also needs a service or membership indicator. Verify renewal dates with the provider.</p>
    </div></div>`;
}

export function spendingPage(bank, error, ui) {
  const {intro, section, action, nav, note, when, esc} = ui;
  const title = intro("Spending",ui.source ? action("sync","Refresh bank data","smallbtn secondary") : "");
  if (!ui.source) return title + section("Choose your accounts",note("Connect a bank or try a sample household to see spending by category.") + nav("accounts","Open Accounts →"));
  if (!bank || error) return title + section("Activity unavailable",note(error || "Bank activity hasn’t loaded yet."));
  const {spending, transactions, asOf, providerUpdatedAt, historyStatus} = bank;
  const time = {...clock,timeZone:ui.timeZone || 'UTC'};
  const stamps = [providerUpdatedAt && "Plaid transaction update " + when(providerUpdatedAt,time),
    asOf && "PennyKeel checked " + when(asOf,time)].filter(Boolean).join(" · ");
  if (!asOf || !spending?.patterns || !transactions?.length) {
    return title + section("Waiting for activity", note(!bank.connected ? "Check your bank connection in Accounts." :
      "Spending categories will appear as your bank provides activity.") +
      nav("activity","View transactions →"));
  }
  const warning = !bank.connected ? "Refresh failed. These are previously synced charges." :
    !["fictional","HISTORICAL_UPDATE_COMPLETE"].includes(historyStatus) ? "The bank is still providing history. Some charges may be missing." :
    ui.source !== "sample" && Date.now()-Date.parse(providerUpdatedAt || asOf)>48*3600000 ? "Your bank’s latest update is over two days old. Newer charges may be missing." :
    ui.source === "live" && transactionTiming(bank,ui.timeZone).previousDay ? "Today’s transactions may be missing from these totals." : "";
  const months = spending.months.map(m =>
    `<button type="button" data-month="${esc(m.month)}" aria-pressed="${m.month===spending.currentMonth}">${when(m.month+"-01",{month:"short",year:"numeric"})}</button>`).join("");
  return title + `<div class="spending" data-spending>
    <div class="sp-switch" role="group" aria-label="Spending view">
      <button type="button" data-mode="categories" aria-pressed="true">Categories</button>
      <button type="button" data-mode="subscriptions" aria-pressed="false">Subscriptions</button>
    </div>
    ${warning ? '<p class="sp-warning" role="status">' + warning + '</p>' : ""}
    <div class="sp-months" role="group" aria-label="Spending month">${months}</div>
    <div data-breakdown></div>
    <div class="sp-foot"><span class="small muted">${esc(stamps)}</span>${nav("activity","All transactions →")}</div>
  </div>`;
}

export function wireSpending(root, bank, ui, selection = {}) {
  const spending = bank.spending;
  const context = {...ui, spending, dates:new Map(), index:new Map(bank.transactions.map(t=>[t.id,t]))};
  const content = root.querySelector("[data-breakdown]");
  const months = root.querySelector(".sp-months");
  let selected = spending.months.some(m => m.month === selection.month) ? selection.month : spending.currentMonth;
  months.hidden = selection.mode === "subscriptions";
  function draw() {
    const mode = months.hidden ? "subscriptions" : "categories";
    for (const option of root.querySelectorAll("[data-mode],[data-month]")) {
      option.setAttribute("aria-pressed",String(option.dataset.mode === mode || option.dataset.month === selected));
    }
    content.innerHTML = months.hidden ? subscriptions(context) :
      breakdown(spending.months.find(m=>m.month===selected),context);
  }
  root.addEventListener("click", event => {
    const button = event.target.closest("button[data-month],button[data-mode]");
    if (!button) return;
    if (button.dataset.month) selected = button.dataset.month;
    else months.hidden = button.dataset.mode === "subscriptions";
    draw();
  });
  draw();
}
