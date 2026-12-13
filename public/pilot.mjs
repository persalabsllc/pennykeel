function setup(status, {section, note, action, nav}) {
  const practice = status.available && status.sample && status.ready && !status.disconnectPending;
  const next = practice
    ? action("practice-start", "Start practice review", "btn")
    : status.sample && !status.ready && !status.disconnectPending
      ? nav("plan", "Review your plan", "btn")
      : nav("accounts", "Open accounts", "btn");
  const help = status.mode==="live" ? "Complete bank setup and confirm your plan under Accounts to start the 60-day clock." : status.sample
    ? "Practice uses your fictional household. It won’t connect a bank or start a live review."
    : "Start with a sample household in Accounts. Real bank data requires a separate connection and consent.";
  return `<div class="plan-columns">
    <section class="hero">
      <span class="eyebrow">${status.sample ? "Sample household" : "Read-only review"}</span>
      <h2>How close was the plan?</h2>
      <p>Compare each day’s forecast with the next day’s checking balance. See how your allowance changes and which bills match posted transactions.</p>
      <div class="actions">${next}</div>
      <p class="pilot-fine small">${help}</p>
    </section>
    ${section("What gets saved", note("For 60 days, PennyKeel records daily balances, forecasts, suggested amounts and bill counts. You can stop and erase the review at any time.") +
      note("You still make every payment and transfer. No money moves here.") +
      (practice && !status.disposable ? nav("accounts", "Bank connection options →") : ""))}
  </div>`;
}

// Calendar dates in the report already use the household's time zone. Keep the
// date labels stable across devices, including days with an offset change.
function progress(report, {when, esc}) {
  const {firstDay, lastDay, dayNumber, daysReviewed, daysOnHold, daysMissed, active, source} = report;
  const days = new Map(report.reviews.map(row => [row.date, row]));
  const gaps = [];
  const ticks = Array.from({length:60}, (_,i) => {
    const date = new Date(Date.parse(firstDay + "T00:00:00Z") + i * 86400000).toISOString().slice(0,10);
    const row = days.get(date);
    const missed = !row && (i+1 < dayNumber || !active);
    if (missed) gaps.push(when(date));
    const state = row ? row.holdReasons.length ? "held" : "done" : missed ? "missed" : "empty";
    return `<i class="${state}"></i>`;
  }).join("");
  const full = {month:"short", day:"numeric", year:"numeric"};
  return `<section class="hero">
    <span class="eyebrow">${source === "sample" ? "Practice · Sample household" : "Read-only · Linked bank"}</span>
    <h2>${active ? "Day " + esc(dayNumber) + " of 60" : "Review complete"}</h2>
    <p>${when(firstDay,full)} – ${when(lastDay,full)} · ${esc(report.zone)}</p>
    <div class="pilot-days" aria-hidden="true">${ticks}</div>
    <div class="pilot-key">
      <span><i class="done"></i>${esc(daysReviewed-daysOnHold)} ready</span>
      <span><i class="held"></i>${esc(daysOnHold)} on hold</span>
      <span><i class="missed"></i>${esc(daysMissed)} missed</span>
    </div>
    ${gaps.length ? `<details class="pilot-gaps"><summary>Days without a review</summary><p>${gaps.join(", ")}</p></details>` : ""}
  </section>`;
}

function accuracy(report, {section, usd, line, when, note, esc}) {
  const {comparisonCount, meanAbsoluteErrorCents} = report;
  const last = report.reviews.find(row => Number.isSafeInteger(row.errorCents));
  if (!last) {
    return section("Forecast accuracy", note(report.active
      ? "The first comparison needs a forecast and a fresh checking balance the following day."
      : "No forecast had a fresh checking balance the following day."));
  }
  const count = comparisonCount === 1 ? "one comparison" : esc(comparisonCount) + " comparisons";
  return section("Forecast accuracy",
    `<div class="month-value">${usd(meanAbsoluteErrorCents)}</div>
     <p class="muted small">Average absolute difference across ${count}</p>` +
    line(when(last.date) + " projected close", usd(last.expectedCloseCents)) +
    line("Next day’s first balance", usd(last.observedNextCents)) +
    line("Actual minus forecast", signed(last.errorCents,usd)) +
    note("The next reading can include overnight deposits and charges. Days without a comparable reading are excluded."));
}

function signed(value, usd) {
  return (value > 0 ? "+" : "") + usd(value);
}

function messages(items,esc) {
  return items.length ? '<ul class="steps pilot-messages">' +
    items.map(text => "<li>" + esc(text) + "</li>").join("") + "</ul>" : "";
}

function changes(report, {section, when, esc, note, nav}) {
  const {latest, previous} = report;
  if (!latest) return section("Recent changes",note("No saved reviews yet."));
  const time = {month:"short",day:"numeric",hour:"numeric",minute:"2-digit",timeZone:report.zone};
  const caption = previous
    ? when(previous.asOf,time) + " → " + when(latest.asOf,time)
    : "First review · " + when(latest.asOf,time);
  const holds = latest.holdReasons.length
    ? '<div class="pilot-warning"><h3>Plan on hold</h3>' + messages(latest.holdReasons,esc) + "</div>" : "";
  const deltas = report.changes.filter(text => !latest.holdReasons.includes(text));
  const content = deltas.length ? messages(deltas,esc) : previous
    ? note("No changes since the previous review.")
    : note("The first reading sets the baseline for future changes.");
  return section("Recent changes",note(caption) + holds + content +
    (report.active ? '<div class="actions">'+nav("plan","View current plan →","quiet foot-action")+
      nav("payday","Review payday →","quiet foot-action")+'</div>' : ""));
}

function bills(row, {line}) {
  return line("Matched to posted debits", row.matched) + line("Pending", row.pending) +
    line("Returned", row.returned);
}

function amounts(row, {line,usd}) {
  return line("Available checking", usd(row.availableCents)) +
    line("Reserved for bills", usd(row.billsReservedCents)) +
    line("Spending allowance", usd(row.allowanceCents)) +
    line("Suggested savings", usd(row.savingsCents)) +
    line("Suggested investing", usd(row.investingCents));
}

function history(report, helpers) {
  const {section, line, usd, esc, when, note} = helpers;
  const rows = report.reviews.map(row => {
    const held = row.holdReasons.length > 0;
    const comparison = Number.isSafeInteger(row.errorCents)
      ? line("Next day’s first balance",usd(row.observedNextCents)) + line("Actual minus forecast",signed(row.errorCents,usd))
      : line("Next-day comparison","Unavailable");
    return `<details class="pilot-row">
      <summary><span>${when(row.date,{weekday:"short",month:"short",day:"numeric"})}</span>
        <strong>${held ? "On hold" : usd(row.allowanceCents)}</strong>
      </summary>
      ${messages(row.holdReasons,esc)}
      <div class="pilot-pair">
        <div>${amounts(row,helpers)}</div>
        <div>${bills(row,helpers)}${line("Projected close",usd(row.expectedCloseCents))}${comparison}</div>
      </div>
    </details>`;
  }).join("");
  return section("Daily history",
    note("Open a date to see its last recorded plan and allowance. Each comparison uses the first valid closing forecast saved that day.") + rows);
}

export function pilotPage(status, helpers) {
  const {intro, action, section, note, esc, nav, when} = helpers;
  if (!status) return intro("60-day review") + section("Review unavailable",note("Reload PennyKeel to try again."));
  const report = status.history;
  const refresh = report?.active && !status.disconnectPending && status.available
    ? action("sync","Refresh bank data","smallbtn secondary") : "";
  const heading = intro("60-day review",refresh);
  const issue = status.issue || (status.disconnectPending ? "Finish disconnecting your bank in Accounts." : "");
  const alert = issue ? `<p class="pilot-warning" role="status">${esc(issue)}</p>` : "";
  if (!report) return heading + `<div class="pilot stack">${alert}${setup(status,helpers)}</div>`;
  const {active, latest} = report;
  const snapshot = latest ? section("Recorded plan · " + when(latest.date),amounts(latest,helpers)) : "";
  const outcomes = latest ? section("Bill outcomes · " + when(latest.date),bills(latest,helpers) +
    note("These counts reflect the last review on this date. A bank match alone can’t confirm when a biller credited the payment.") +
    (active ? nav("bills","Review bills →") : "")) : "";
  const retention = active
    ? "This review records recommendations. Payments and transfers stay in your hands."
    : "The review has ended. This history stays available until you erase it.";
  return heading + `<div class="pilot stack">
    ${alert}
    <div class="plan-columns">
      <div class="stack">${progress(report,helpers)}${changes(report,helpers)}${outcomes}</div>
      <div class="stack">${accuracy(report,helpers)}${snapshot}</div>
    </div>
    ${latest ? history(report,helpers) : ""}
    <div class="between pilot-controls"><p class="small muted">${retention}</p>
      ${action("pilot-erase",active ? "Stop and erase review" : "Erase review","quiet danger")}
    </div>
  </div>`;
}
