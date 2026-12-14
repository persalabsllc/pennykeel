// A user's entry, a matching bank debit and a biller's receipt are distinct facts.
// All surfaces take their headline from this function. Keep the entry in the timeline.
const status = (key, label, group, detail, rank) => ({key, label, group, detail, rank});
const entries = {
  scheduled: ["Scheduled by you", "You marked it scheduled. Check for a posted debit before sending another payment."],
  issued: ["Check issued", "You recorded a check. There’s no matching posted debit here yet."],
  submitted: ["Submitted by you", "You marked it submitted. Check for a posted debit before sending another payment."],
  paid: ["Marked paid by you", "Your entry says paid. I don’t have a matching posted debit to confirm that."],
};

export function billStatus(bill, match, action) {
  const evidence = match?.status ?? action?.status;
  const posted = match?.postedCents ?? action?.postedCents ?? 0;
  const pending = match?.pendingCents ?? action?.pendingCents ?? 0;
  const returned = match?.matches?.some(t => !t.pending && t.amountCents < 0);
  const verify = !bill?.verified || bill?.requiresReview || action?.decision === "verify";
  if (evidence === "reversed")
    return status("reversed", "Reversed", "review", "The payment was reversed. Check with your biller before paying again.", 0);
  if (evidence === "returned" || (returned && evidence !== "matched"))
    return status("returned", "Returned", "review", "A payment came back. Check with your biller before paying again.", 0);
  if (match?.staleAssignment)
    return status("review", "Recheck saved match", "review", "A transaction you confirmed no longer matches the bill details. Check the transaction before counting it as paid.", 1);
  if (evidence === "review" || match?.reviewIds?.length)
    return status("review", "Check bank match", "review", "The bank activity needs your review. Check which transactions belong to this bill before paying again.", 1);
  if (evidence === "matched") {
    if (pending > 0 || (posted > 0 && posted !== bill?.amountCents))
      return status("review", "Check extra debit", "review", "There may be an extra debit. Compare these transactions with your biller’s statement.", 1);
    return status("matched", "Posted at bank", "posted", "A matching debit posted at the bank. Check with the biller to confirm they credited it.", 6);
  }
  if (evidence === "partial" || posted > 0)
    return status("partial", pending > 0 ? "Partial + pending" : "Partially posted", "review", pending > 0
      ? "Part of the amount posted and another debit is pending. Check both before paying more."
      : "Only part of the bill matches posted activity. Verify the remaining amount with your biller.", 2);
  if (evidence === "pending" || pending > 0)
    return status("pending", "Pending at bank", verify ? "review" : "pending", verify
      ? "A debit is pending. Check your statement amount and due date before taking any action."
      : "The bank shows a pending debit. Wait for it to post before considering another payment.", 4);
  if (bill?.status === "open" && bill.reflected)
    return status("review", "Check payment status", "review", "You marked this bill unpaid and already reflected in checking. Review your bank activity and correct the entry before paying.", 1);
  const entry = action?.status === "user_confirmed" ? "paid" : bill?.status;
  if (Object.hasOwn(entries, entry)) {
    const [label, detail] = entries[entry];
    // A manual entry never earns the bank's Posted status.
    return status(entry, label, verify || entry === "paid" ? "review" : "pending", detail, 4);
  }
  if (action?.inFlight)
    return status("submitted", "Payment in progress", "pending", "Your plan shows a payment in progress. Confirm it before paying again.", 4);
  if (verify)
    return status("unverified", "Check statement", "review", "Verify the amount, due date and payment status on the current statement.", 3);
  return status("open", "Open", "upcoming", match
    ? "There’s no matching debit here yet. Check with the biller if you’ve already paid."
    : "I don’t have bank evidence for this bill. Check your records before paying.", 5);
}

const groups = {
  review: ["Review", "Check first", "No bills need review.", "M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0"],
  upcoming: ["Open", "Open bills", "There are no open bills here.", "M4 5h16v15H4zM8 3v4m8-4v4M4 10h16m-12 5h3"],
  pending: ["Waiting", "In progress", "No payments in progress.", "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0"],
  posted: ["Posted", "Posted at bank", "No full bank matches yet.", "M5 12l4 4L19 6"],
};
function billEntry({bill, match, state}, {esc, usd, when, primary}) {
  const date = when(bill.dueDate, {month:"short", day:"numeric", year:"numeric"});
  const outside = primary && bill.bankAccountId && primary!==bill.bankAccountId;
  const remainder = state.key === "partial" && Number.isSafeInteger(match?.remainingCents)
    ? '<small>' + usd(match.remainingCents) + ' unmatched</small>' : "";
  const path = groups[state.group][3];
  return `<li><button data-action="bill" data-id="${esc(bill.id)}" type="button" class="bill-entry">
    <span class="bill-symbol" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22"><path d="${path}"/></svg></span>
    <span class="bill-name"><b>${esc(bill.label)}</b><small>Due ${esc(date)}${bill.templateId ? " · Monthly" : ""}</small>${outside ? "<small>Outside checking plan</small>" : ""}</span>
    <span class="bill-value"><b>${usd(bill.amountCents)}</b>${remainder}</span>
    <span class="bill-state">${state.label}</span>
    <svg class="bill-arrow" aria-hidden="true" viewBox="0 0 20 20" width="16" height="16"><path d="M7 4l6 6-6 6"/></svg>
  </button></li>`;
}

export function billRegister(bills, matches, actions, selected, ui) {
  if (!bills.length) return '<p class="bill-empty">Add your first bill to track due dates and payments.</p>';
  const byId = new Map((actions || []).map(a => [a.billId, a]));
  const lists = {review: [], upcoming: [], pending: [], posted: []};
  for (const bill of bills) {
    const match = matches.get(bill.id);
    const state = billStatus(bill, match, byId.get(bill.id));
    lists[state.group].push({bill, match, state});
  }
  const active = Object.hasOwn(groups, selected) ? selected : "all";
  const filters = ["all", ...Object.keys(groups)].map(key => {
    const label = groups[key]?.[0] ?? "All";
    const count = lists[key]?.length ?? bills.length;
    return `<input class="bill-filter" type="radio" value="${key}" name="bill-filter" id="bills-${key}"
      aria-label="${label}, ${count} ${count === 1 ? "bill" : "bills"}" ${active === key ? "checked" : ""}>
      <label for="bills-${key}">${label}</label>`;
  }).join("");
  const sections = Object.entries(lists).map(([key, items]) => {
    const [, heading, empty] = groups[key];
    const compare = (a,b) => String(a.bill.dueDate).localeCompare(b.bill.dueDate);
    items.sort((a,b) => key === "posted" ? compare(b,a) :
      key === "review" ? a.state.rank - b.state.rank || compare(a,b) : compare(a,b));
    const rows = items.map(item => billEntry(item, ui));
    const limit = key === "posted" ? 3 : 6;
    const extra = rows.length > limit ? `<details class="bill-more"><summary>Show ${rows.length-limit} more</summary><ul>${rows.slice(limit).join("")}</ul></details>` : "";
    return `<section class="bill-group bill-${key}${!items.length?" bill-none":""}">
      <h2>${heading} <span>${items.length}</span></h2>
      ${rows.length ? '<div class="bill-card"><ul>'+rows.slice(0,limit).join("")+'</ul>'+extra+'</div>' : '<p class="bill-empty">'+empty+'</p>'}
    </section>`;
  }).join("");
  return `<div class="bill-register" role="group" aria-label="Filter bills by payment status">
    ${filters}<div class="bill-groups">${sections}</div></div>`;
}

export function billTimeline(bill, match, action, {esc, usd, when, accountName}) {
  const result = billStatus(bill, match, action);
  const personal = entries[bill.status]?.[0] || "No payment marked";
  const rows = [...(match?.matches || [])].sort((a,b) => String(a.date).localeCompare(b.date));
  const bank = rows.map(t => {
    const credit = t.amountCents < 0;
    const label = t.pending ? "Pending" : credit ? "Money returned" : "Debit posted";
    return `<li class="${t.pending ? "waiting" : credit ? "returned" : "posted"}">
      <b>${label} · ${usd(Math.abs(t.amountCents))}</b>
      <small>${esc(when(t.date, {month:"short", day:"numeric", year:"numeric"}))} · ${esc(t.merchant)} · ${esc(accountName(t.accountId))}</small></li>`;
  }).join("");
  const noDebit = match ? (match.reviewIds?.length ? "Possible matches below" : "No matching debit yet") : "Bank activity unavailable";
  return `<section class="bill-timeline bill-${result.group}">
    <h3>${esc(bill.label)}</h3><b class="bill-state">${result.label}</b>
    <p>${result.detail}</p>
    <ol><li><b>Your entry · ${personal}</b>
      <small>${bill.verified && !bill.requiresReview ? "Statement details checked" : "Statement details unverified"}${bill.reflected ? " · Marked reflected in balance" : ""}</small></li>
      ${bank || '<li class="waiting"><b>'+noDebit+'</b></li>'}</ol>
  </section>`;
}
