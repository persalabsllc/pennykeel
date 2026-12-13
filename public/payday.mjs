const cadence = {weekly:"Weekly",biweekly:"Every two weeks",semimonthly:"Twice a month",monthly:"Monthly"};
const plus = (date,days) => new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
const full = {month:"short",day:"numeric",year:"numeric"};

function current(p,bank,state) {
  return !!(bank?.connected && bank.payday && bank.asOf && bank.source===state.planning.source &&
    bank.source===p?.source && p.transactionsSyncedAt===bank.asOf && bank.payday.accountId===state.planning.primaryAccountId &&
    bank.payday.through && (!p.forecast || bank.payday.through===p.forecast.days[0].date));
}

export function paydayPreview(p,bank,state,{nav,when,esc}) {
  const matched=current(p,bank,state);
  const n=matched ? bank.payday.newIds.length : 0;
  const due=matched && state.profile.nextPayday && state.profile.nextPayday<=bank.payday.through;
  const review=p.paydayReview || due;
  const hint=n ? (n===1 ? "One new payroll deposit to review" : n+" new payroll deposits to review") :
    p.paydayReview ? "Check whether your expected pay arrived early" :
    due ? "Pay expected "+when(state.profile.nextPayday)+" · check for a posted deposit" :
    state.profile.nextPayday ? "Next expected pay · "+when(state.profile.nextPayday) : "Confirm your next payday";
  return `<section class="panel between pd-preview${review?' pd-alert':''}">
    <div><h3>Payday manager</h3><span class="small">${esc(hint)}</span></div>
    ${nav("payday",review?"Review payday →":"Open payday manager →")}
  </section>`;
}

function posted(pay,{esc,usd,when,nav}) {
  const latest = pay.sources[0];
  if(!latest) return `<section class="hero pd-post"><span class="eyebrow">Pay history</span>
    <h2>Watching for pay</h2><p>No posted payroll identified in checking yet. You can still set the next date.</p>
    ${nav("activity","Check transactions →")}</section>`;
  const pending = new Set(pay.newIds);
  const checks = pending.size ? pay.sources.flatMap(s=>s.deposits.filter(d=>pending.has(d.id)).map(d=>({...d,label:s.label})))
    .sort((a,b)=>b.date.localeCompare(a.date)) : [{...latest.deposits[0],label:latest.label}];
  const first=checks[0], multi=checks.length>1;
  const title=multi ? checks.length+" new payroll deposits" : pending.size ? "New payroll deposit" : "Latest posted paycheck";
  const compare=!multi && latest.deposits.length>1 && latest.deposits[0].id===first.id;
  const delta=compare ? first.amountCents-latest.deposits[1].amountCents : 0;
  return `<section class="hero pd-post">
    <span class="eyebrow">${esc(title)}</span>
    <h2 class="numeral">${usd(checks.reduce((sum,d)=>sum+d.amountCents,0))}</h2>
    ${multi ? checks.map(d=>`<div class="between pd-credit"><span>${esc(d.label)} · ${when(d.date)}</span><b>${usd(d.amountCents)}</b></div>`).join("") :
      `<p>${esc(first.label)} · ${when(first.date,full)}</p>`}
    ${compare ? `<p class="pd-compare">${delta ? usd(Math.abs(delta))+(delta>0?" more":" less")+" than the last check from this payer." : "Same amount as the last check from this payer."}</p>` : ""}
    <div class="source-stamp">Your plan starts with available checking. Posted pay is never added a second time.</div>
  </section>`;
}

function paydayForm(p,pay,saved,{esc,when,action,err}) {
  const earliest=plus(pay.through,1), latest=plus(pay.through,365);
  const date=!p.paydayReview && saved>=earliest && saved<=latest ? saved : "";
  const prompt=pay.newIds.length ? "Check the deposits above and confirm the next check you still expect. Extras are paused until you review." :
    p.paydayReview ? "The saved date is close to a posted check. Extras stay paused while those dates overlap. Keep the correct date even if you changed jobs." :
    saved && saved<=pay.through ? "Your expected payday has arrived. Refresh and check your transactions before moving the date forward. If pay is late, confirm the new date with your employer." :
    "Use the next check you expect, even if it comes from a different employer.";
  const options=pay.sources.map((s,i)=>s.nextDate ?
    `<div class="between pd-estimate"><span>${esc(s.label)}<small>${esc(cadence[s.cadence])} · estimated</small></span>
      ${action("use-pay-date","Use "+when(s.nextDate),"smallbtn secondary",'data-index="'+i+'"')}</div>`:"").join("");
  return `<section class="panel pd-next">
    <h2>Next payday</h2><p class="panelintro">${esc(prompt)}</p>
    ${options}
    <form id="payday" class="form">
      <label>Expected date${saved?' · saved '+when(saved,full):''}
        <input type="date" name="nextPayday" required min="${earliest}" max="${latest}" value="${esc(date)}">
      </label>
      ${err}
      <button class="btn" type="submit">Confirm next payday</button>
    </form>
    <p class="small">Updates your plan’s date. Future income only counts as available cash once it posts.</p>
  </section>`;
}

function cash(p,{esc,when,usd,nav,line,note,action,actionRow}) {
  const problem=p.issues?.[0] || p.creditHoldReasons?.[0];
  if(p.status!=="ready" || problem || p.paydayReview) {
    return `<section class="panel pd-cash"><h2>Allocation on hold</h2>
      ${note(problem || (p.forecast?.confirmPayday ? "Confirm the next expected date to recalculate your plan." : "Your next check may already be in checking. The allowance stays on hold until the dates are clear."))}
      <div class="actions">${nav("plan","Review your plan →")}${action("settings","Plan settings","smallbtn secondary")}</div></section>`;
  }
  const reserve=(label,n)=>line(label,(n?"−":"")+usd(n));
  const free=p.savingsCents+p.investingCents+p.debtCents+p.monthlyFunRemainingCents;
  const bills=p.actions.filter(a=>a.reservedCents>0 && (a.inFlight || a.dueDate<=p.protectThrough));
  const next=p.billsReservedCents ? `<details class="pd-bills"><summary>See reserved bills and timing</summary>
    <ul class="list">${bills.map(a=>actionRow({...a,remainingCents:a.reservedCents})).join("")}</ul>
    ${bills.reduce((n,a)=>n+a.reservedCents,0)<p.billsReservedCents?note("The reserve also covers upcoming monthly repeats."):""}</details>`:"";
  return `<section class="panel pd-cash">
    <h2>Where your money goes</h2>
    ${note("Costs and reserves through "+when(p.protectThrough,full)+".")}
    ${line("Available checking",usd(p.availableCents))}
    ${p.pendingOutflowCents?reserve("Pending debits",p.pendingOutflowCents):""}
    ${p.creditPaymentsReservedCents?reserve("Payments in transit",p.creditPaymentsReservedCents):""}
    ${reserve("Bills",p.billsReservedCents)}${next}
    ${reserve("Living costs",p.essentialsCents)}${reserve("Checking cushion",p.cushionCents)}
    ${p.futureReserveCents?reserve("Forecast reserve",p.futureReserveCents):""}
    <div class="pd-result${p.shortfallCents?" pd-alert":""}">
      ${line(p.shortfallCents?"Shortfall including cushion":"Left to allocate",usd(p.shortfallCents||free))}
      ${p.shortfallCents?"<p>Extras are paused. Check upcoming bills and deposits.</p>":
        p.futureReserveCents?"<p>We held extra cash for a smaller, delayed paycheck.</p>":""}
    </div>
    ${free ? `<h3>Suggested split</h3>
      ${line("Savings",usd(p.savingsCents))}${line("Investing",usd(p.investingCents))}
      ${line("Extra debt payment",usd(p.debtCents))}${line("Fun left this month",usd(p.monthlyFunRemainingCents))}`:""}
    <div class="pd-allowance">
      <span class="eyebrow">Safe to spend through ${esc(when(p.periodEnd))}</span>
      <div class="month-value">${usd(p.safeToSpendCents)}</div>
      ${free?'<p class="small">Included in your monthly fun money.</p>':""}
    </div>
    ${nav("plan","See the full payment plan →")}
    <p class="small">Balance as of ${when(p.observedAt,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}</p>
    <p class="small">Read-only. You make all payments and transfers.</p>
  </section>`;
}

function history(pay,p,{esc,when,usd,action,line,nav}) {
  const testable=p.forecast && p.status==="ready" && !p.paydayReview && !p.creditHoldReasons?.length &&
    p.forecast.nextPayday<=p.forecast.days.at(-1).date;
  const rows=pay.sources.map((s,i)=>{
    const test=(label,field)=>action("test-pay",label+" "+usd(s[field]),"smallbtn secondary",'data-index="'+i+'" data-estimate="'+field+'"');
    const count=s.deposits.length;
    return `<article class="pd-source">
      <div class="between"><h3>${esc(s.label)}</h3><span class="pill">${esc(cadence[s.cadence]||"No clear schedule")}</span></div>
      ${count>1 ? line("Median check",usd(s.medianCents))+ (s.lowCents!==s.highCents ? line("Range",usd(s.lowCents)+" – "+usd(s.highCents)):"") : ""}
      <details><summary>${count} posted ${count===1?"check":"checks"} · last ${when(s.deposits[0].date)}</summary>
        ${s.deposits.map(d=>line(when(d.date,full),usd(d.amountCents))).join("")}</details>
      ${testable && count>1 ? `<div class="actions">${s.lowCents<s.medianCents ? test("Test low","lowCents"):""}${test("Test median","medianCents")}</div>`:""}
    </article>`;
  }).join("");
  return `<section class="panel pd-history"><h2>Pay by source</h2>
    <p class="panelintro">Up to 120 days of posted payroll in checking. Estimates need at least three checks on a regular schedule.</p>
    ${pay.hasReversal?'<p class="issues">A possible payroll reversal was excluded. Check the original transactions.</p>':""}
    ${testable && pay.sources.some(s=>s.deposits.length>1)?`<p class="small">Test one check on ${when(p.forecast.nextPayday)} in Forecast. Tests never change your plan.</p>`:""}
    ${rows}${nav("activity","View transactions →")}
  </section>`;
}

export function paydayPage(p,bank,state,ui) {
  const {intro,action,nav,section,note}=ui;
  if(!state.planning.source) return intro("Payday manager")+section("Start with checking",nav("accounts","Set up accounts →"));
  const title=intro("Payday manager",action("sync","Refresh bank data","smallbtn secondary")+nav("plan","Back to plan"));
  if(!current(p,bank,state)) return title+section("Refresh your plan",note("Refresh bank data to match your checking balance with your latest activity.")+nav("accounts","Review accounts →"));
  const pay=bank.payday, age=Date.parse(p.asOf)-Date.parse(bank.asOf);
  const updated=Date.parse(p.asOf)-Date.parse(bank.providerUpdatedAt);
  const stale=p.source==="live" && !(bank.historyStatus==="HISTORICAL_UPDATE_COMPLETE" &&
    age>=-1000 && age<=900000 && updated>=-60000 && updated<=48*3600000);
  if(stale) return title+section("Waiting for a current bank update",
    note("Refresh bank data before confirming payday. Your plan needs a recent balance and complete transaction history.")+nav("plan","Review your plan →"));
  return title+`<div class="pd-grid">
    <div class="stack pd-main">${posted(pay,ui)}${paydayForm(p,pay,state.profile.nextPayday,ui)}</div>
    ${cash(p,ui)}${pay.sources.length||pay.hasReversal ? history(pay,p,ui):""}
  </div>`;
}
