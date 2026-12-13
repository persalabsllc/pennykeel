export function livePanel(pilot, user, {esc, action, nav, note, usd, mfaStatus}) {
  if (!pilot || !user?.id || pilot.disposable) return "";
  const {enabled, phase, accounts = [], setupExpiresAt} = pilot.live || {};
  const setup = `<details class="h-space"><summary>Single-person setup ID</summary>
    <div class="auth-key small">
      <p>Use this PennyKeel ID to enable the private review for this login only. Keep it private.</p>
      <code>${esc(user.id)}</code>
    </div></details>`;
  const panel = (text, controls = "", extra = "") =>
    `<section class="panel pilot"><h2>Live bank review</h2>${note(text)}${extra}
      ${controls ? '<div class="actions">' + controls + '</div>' : ""}${setup}</section>`;
  const erase = label => action("pilot-erase", label, "quiet danger");
  const view = () => nav("pilot", "View 60-day review", "smallbtn secondary");
  if (phase === "revoking" || pilot.disconnectPending)
    return panel("Bank disconnection hasn’t been confirmed. Retry to finish removing access.", erase("Retry disconnect"));
  if (pilot.live?.setupIssue) {
    const duplicate = pilot.live.setupIssue.startsWith("duplicate-");
    const guidance = duplicate
      ? "Your Plaid Client ID and Production secret have the same value in Vercel. Copy each from its own Plaid field, then redeploy."
      : "Check the two Plaid credentials in Vercel, then redeploy.";
    return panel("Two-step verification is on. " + guidance,
      action("retry", "Check enrollment again", "smallbtn secondary") + (phase ? erase("Cancel setup") : ""));
  }
  if (!enabled && phase)
    return panel("Private access is locked. You can still stop this review and request disconnection.",erase("Disconnect bank"));
  if (phase === "expired")
    return panel("Setup expired before you started a review. Disconnect before trying again.",erase("Disconnect bank"));
  if (phase === "finished")
    return panel("Your 60-day review has ended. Your saved results stay available until you erase them.",
      view() + erase("Erase review"));
  if (phase === "active")
    return panel("Your 60-day review is running. PennyKeel checks your bank once a day unless today’s review is already recorded. You still make all payments and transfers.",
      view() + action("sync", "Refresh balances & activity", "smallbtn secondary") + erase("Stop and erase review"),
      note("While you’re here, PennyKeel automatically updates balances and activity after 15 minutes. Spending guidance waits for current data."));
  if (!enabled && mfaStatus?.enabled)
    return panel("Two-step verification is on. Live enrollment is still unavailable for this login. Recheck after the server setup is complete.",
      action("retry", "Check enrollment again", "smallbtn secondary"));
  if (!enabled)
    return panel("Live enrollment is off for this login. It requires two-step verification and a production Plaid connection enabled for your setup ID. Manage verification under Your account.",
      phase ? erase("Disconnect bank") : "");
  if (pilot.sample || pilot.history?.source === "sample")
    return panel("Finish with your sample household before linking a bank. Erase any practice review, then disconnect the sample in Sample accounts.",
      pilot.history ? view() : "");
  const deadline = Number.isFinite(Date.parse(setupExpiresAt))
    ? "before " + new Date(setupExpiresAt).toLocaleString("en-US", {
        month:"short", day:"numeric", hour:"numeric", minute:"2-digit", timeZoneName:"short",
      })
    : "within 24 hours of linking";
  const reminder = note("Choose “Start 60-day review” " + deadline + " to enable daily updates when the app is closed. Once you choose accounts, PennyKeel updates them automatically while you use the app.");
  if (phase === "choose")
    return panel("Bank linked. Choose the checking account you pay bills from and any savings accounts to include.",
      action("live-accounts", "Choose accounts", "btn") + erase("Disconnect bank"), reminder);
  if (phase === "selected") {
    const balances = accounts.length ? `<ul class="list">${accounts.map(a =>
      `<li class="row"><div><strong>${esc(a.label)}</strong><span class="small">${esc(a.kind || a.subtype)} · Available</span></div>
        <strong>${usd(a.availableCents)}</strong></li>`).join("")}</ul>` : "";
    return panel("Review your bills, expenses and payday in Plan before starting. PennyKeel saves daily balances, forecasts and bill counts for comparison. You can stop and erase the review at any time.",
      (pilot.ready ? action("live-start", "Start 60-day review", "btn") : "") +
      nav("plan", "Review your plan", "smallbtn secondary") +
      action("sync", "Refresh balances & activity", "smallbtn secondary") + erase("Disconnect bank"),
      balances + reminder + (pilot.ready ? "" : note("The review can start once your plan is ready.")));
  }
  return panel("Use Plaid to share US checking and savings balances and up to 120 days of transactions. Choose your planning accounts before starting the 60-day review. PennyKeel can’t move money.",
    action("live-link", phase === "link" ? "Resume Plaid setup" : "Connect with Plaid", "btn") + (phase === "link" ? erase("Cancel setup") : ""),
    note("Use two-step verification for PennyKeel. Sign in to your bank only through Plaid or your bank’s own sign-in page."));
}

export function picker(accounts, {esc, usd}) {
  const eligible = accounts.filter(a => a.id && (!a.currency || a.currency === "USD"));
  const checking = eligible.filter(a => (a.kind || a.subtype) === "checking");
  const savings = eligible.filter(a => (a.kind || a.subtype) === "savings");
  if (!checking.length)
    return '<p class="panelintro" role="status">No eligible USD checking account was found. Check which accounts you shared with Plaid before continuing.</p>';
  const options = (rows, primary) => rows.map(a => `
    <label class="check">
      <input ${primary ? 'type="radio" name="checking" required style="width:18px;height:18px;min-height:0;flex:none;accent-color:var(--green)"' : 'type="checkbox" name="savings"'} value="${esc(a.id)}">
      <span><strong>${esc(a.label)}</strong><br><span class="fieldnote">Available · ${usd(a.availableCents)}</span></span>
    </label>`).join("");
  return `<form class="form" id="pilot-selection">
    <fieldset><legend>Checking for bills</legend>${options(checking,true)}</fieldset>
    ${savings.length ? '<fieldset><legend>Savings · Optional</legend>' + options(savings,false) + '</fieldset>' : ""}
    <label class="check"><input type="checkbox" name="consent" value="yes" required>
      I authorize PennyKeel to read balances and transactions from these accounts and update them automatically while I use the app. I’ll start the 60-day review separately.</label>
    <p class="err" role="alert" data-form-error></p>
    <div class="actions"><button type="button" class="smallbtn secondary" data-action="close">Cancel</button>
      <button type="submit" class="btn">Use selected accounts</button></div>
  </form>`;
}
