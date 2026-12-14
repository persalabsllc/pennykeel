import {spendingStatus} from "./plan-status.mjs";
import {paycheckPanel} from "./paycheck.mjs";
import {monthlyPayHistory,PAY_HISTORY_DAYS} from "./pay-history.mjs";
const cadence = {weekly:"Weekly",biweekly:"Every two weeks",semimonthly:"Twice a month",monthly:"Monthly"};
const plus = (date,days) => new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
const full = {month:"short",day:"numeric",year:"numeric"};

// A failed live refresh can still return the authenticated household's last
// feed. Never mix it with another account's plan or enable cash decisions.
function paySnapshot(p,bank,state) {
  const {source,primaryAccountId}=state.planning;
  const pay=bank?.payday;
  if(!primaryAccountId || pay?.accountId!==primaryAccountId || !pay.through ||
    source!==bank.source || p?.source!==source || !bank.asOf || (!bank.connected && source!=="live") ||
    !Array.isArray(pay.newIds) || !Array.isArray(pay.sources) ||
    !pay.sources.every(s=>Array.isArray(s?.deposits) && s.deposits.length))return null;
  const partial=source!=="sample" && bank.historyStatus!=="HISTORICAL_UPDATE_COMPLETE";
  const calendar=p.forecast || p.previewForecast;
  const status=spendingStatus({plan:p,bank,state});
  const aligned=p.transactionsSyncedAt===bank.asOf && p.providerUpdatedAt===bank.providerUpdatedAt &&
    (!calendar || pay.through===calendar.days?.[0]?.date);
  const saved=!!(p.previewForecast || !aligned || status==="bank");
  const testable=aligned && bank.connected && !partial && !p.paydayReview && !p.paycheckHold && !calendar?.incomeHold &&
    !pay.newIds.length && !p.creditHoldReasons?.length && (saved ? p.previewForecast : status==="ready" && p.forecast);
  return {pay,saved,partial,testable,status};
}

export function paydayPreview(p,bank,state,{nav,when,esc}) {
  const snapshot=paySnapshot(p,bank,state);
  const n=snapshot?.pay.newIds.length||0;
  const due=snapshot && state.profile.nextPayday && state.profile.nextPayday<=snapshot.pay.through;
  const review=p.paydayReview || due || n;
  const hint=n ? (n===1 ? "One new payroll deposit to review" : n+" new payroll deposits to review") :
    p.paydayReview ? "Check whether your expected pay arrived early" :
    due ? "Pay expected "+when(state.profile.nextPayday)+" · check for a posted deposit" :
    state.profile.nextPayday ? "Next expected pay · "+when(state.profile.nextPayday) :
    snapshot?.saved ? "Next payday not set" : "Confirm your next payday";
  return `<section class="panel between pd-preview${review?' pd-alert':''}">
    <div><h3>Payday manager</h3><span class="small">${esc(hint)}</span></div>
    ${nav("payday",review?"Review payday →":"Open payday manager →")}
  </section>`;
}

// The latest payday can be split across several deposits. During review show
// only the new evidence, since other parts may already be acknowledged.
function latestDeposits(pay,review) {
  const latest=pay.sources[0]?.deposits[0]?.date;
  return pay.sources.flatMap(s=>s.deposits
    .filter(d=>review?.size ? review.has(d.id) : d.date===latest)
    .map(d=>({...d,label:s.label}))).sort((a,b)=>b.date.localeCompare(a.date));
}

function posted({pay,saved,partial},bank,{esc,usd,when,nav},timeZone) {
  const latest = pay.sources[0];
  const stamp=when(bank.providerUpdatedAt || bank.asOf,{...full,timeZone:timeZone || "UTC",hour:"numeric",minute:"2-digit"});
  const coverage=partial ? "More transactions may arrive. " : !bank.connected ? "The last update failed. " : "";
  const foot=saved ? '<div class="source-stamp">'+esc(coverage+"Saved activity as of "+stamp)+'.</div>' : "";
  if(!latest) return `<section class="hero pd-post"><span class="eyebrow">Pay history</span>
    <h2>Watching for pay</h2><p>${saved ? "No payroll identified in the saved activity yet." : "No posted payroll identified in checking yet. You can still set the next date."}</p>
    ${nav("activity","Check transactions →")}${foot}</section>`;
  const pending = new Set(saved ? [] : pay.newIds);
  const checks=latestDeposits(pay,pending);
  if(!checks.length)return nav("activity","Review payroll activity →");
  const first=checks[0], multi=checks.length>1;
  const title=multi ? pending.size ? checks.length+" new payroll deposits" : "Latest posted pay · "+checks.length+" deposits"
    : pending.size ? "New payroll deposit" : "Latest posted paycheck";
  const compare=!multi && latest.deposits[0].id===first.id && latest.deposits[1]?.date!==first.date &&
    latest.deposits.length>1 && latest.deposits[1].date!==latest.deposits[2]?.date;
  const delta=compare ? first.amountCents-latest.deposits[1].amountCents : 0;
  return `<section class="hero pd-post">
    <span class="eyebrow">${esc(title)}</span>
    <h2 class="numeral">${usd(checks.reduce((sum,d)=>sum+d.amountCents,0))}</h2>
    ${multi ? checks.map(d=>`<div class="between pd-credit"><span>${esc(d.label)} · ${when(d.date)}</span><b>${usd(d.amountCents)}</b></div>`).join("") :
      `<p>${esc(first.label)} · ${when(first.date,full)}</p>`}
    ${compare ? `<p class="pd-compare">${delta ? usd(Math.abs(delta))+(delta>0?" more":" less")+" than the last check from this payer." : "Same amount as the last check from this payer."}</p>` : ""}
    ${foot || '<div class="source-stamp">Your plan starts with available checking. Posted pay is never added a second time.</div>'}
  </section>`;
}

// Only use a report aligned with the exact checking feed on this screen.
// The bank can change between the state, plan and history requests.
function reportCard(report,{pay,saved,status:allocation},bank,p,{esc,usd,when,nav,action}) {
  if(!report || saved || report.accountId!==pay.accountId || report.asOf!==bank.asOf ||
      report.through!==pay.through || (report.status==='review')!==!!pay.newIds.length)return '';
  const {status,expectedDate,expectedCents,deltaCents,deposits,postedCents,parts,daysFromExpected,upcoming}=report;
  const current=status==='review'||status==='confirmed';
  const date=d=>d?esc(when(d)):'Date needed';
  const amt=c=>Number.isSafeInteger(c)?esc(usd(c)):'No estimate';
  const cell=(name,money,small)=>`<div><span>${name}</span><strong>${money}</strong><span>${small}</span></div>`;
  const row=(name,value)=>`<div class="pr-row"><span>${name}</span><b>${value}</b></div>`;
  const dates=deposits.length && deposits[0].date!==deposits.at(-1).date ?
    date(deposits[0].date)+' – '+date(deposits.at(-1).date) : date(deposits[0]?.date);
  const timing=daysFromExpected===0?'On time':daysFromExpected==null?'':Math.abs(daysFromExpected)+
    (Math.abs(daysFromExpected)===1?' day':' days')+(daysFromExpected<0?' early':' late');
  const variance=deltaCents===0?'Right on estimate':deltaCents==null?'':
    amt(Math.abs(deltaCents))+(deltaCents>0?' above estimate':' below estimate');
  const due=upcoming.date && upcoming.date<=pay.through;
  const heading=({review:'Review pay',confirmed:'Reviewed',changed:'Check activity',check:'Check activity',watching:'Watching'})[status];
  const cmp=deposits.length && deposits[0].date!==deposits.at(-1).date?'Last deposit '+timing.toLowerCase():timing;
  const insights=[variance,timing?cmp:''].filter(Boolean).join(' · ');
  // Resolve the displayed payer only from the independently loaded feed.
  // Two indistinguishable credits are never attributed by guesswork.
  const payer=d=>{
    const matches=pay.sources.filter(s=>s.deposits.some(x=>x.date===d.date && x.amountCents===d.amountCents));
    return matches.length===1 ? esc(matches[0].label) : 'Posted';
  };
  const previous=current ? [] : latestDeposits(pay);
  const details=current?`<details><summary>${deposits.length===1?'Deposit details':deposits.length+' deposits'}</summary>
    ${deposits.map(d=>row(payer(d)+' · '+date(d.date),amt(d.amountCents))).join('')}
    ${parts?.map((a,i)=>a?row('Planned '+['base / draw','commission','other'][i],amt(a)):'').join('')||''}
    ${nav('activity','View transactions →')}</details>`:
    previous.length && status!=='changed'?row('Last posted · '+date(previous[0].date),amt(previous.reduce((sum,d)=>sum+d.amountCents,0))):'';
  const statusText=status==='changed'?'The bank activity for your last report changed. Review it before relying on that check.':
    status==='check'?'I haven’t identified this check yet. Look for a pending deposit or a different bank description.':
    !current?(p.paycheckHold?'A deposit needs a closer look. Check your transactions before counting new pay.':
      bank.source!=='live'?'This is a preview. A live bank review compares new payroll with the plan.':
      'I’ll compare this with new payroll when it posts in checking.'):
    !report.comparable?'I can’t reliably match this payroll with the expected check. Check the dates and payer.':
    deltaCents===null?'There was no take-home estimate to compare.':
    deltaCents<0?'If your pay comes in parts, check for another deposit.':'';
  const reviewed=status==='confirmed' && !due;
  const balanced=reviewed && allocation==='ready';
  const label=report.estimateSource==='history'||(!current && upcoming.source==='history')?'Estimated':'Expected';
  const postLabel=current?amt(postedCents):status==='changed'?'Recheck':'Waiting';
  return `<section class="panel pr-card">
    <div class="pr-header"><h2>Payday report</h2><span class="pr-tag pr-${esc(status)}">${esc(heading)}</span></div>
    <div class="pr-compare">${cell(label,amt(expectedCents),date(expectedDate))}
      ${cell('Posted',postLabel,current?dates:'As of '+date(pay.through))}</div>
    ${insights?`<div class="pr-delta${deltaCents<0?' pr-short':''}">${insights}</div>`:''}
    ${statusText?`<p>${statusText}</p>`:''}${details}
    ${balanced?row('Extras through '+date(p.periodEnd),amt(p.safeToSpendCents)):
      reviewed && allocation==='inconsistent'?'<p>Check the breakdown. The plan totals don’t match the available balance.</p>':''}
    ${current?'<p>The plan starts with '+(balanced?amt(p.availableCents)+' in checking':'available checking')+'. Posted pay is never added a second time.</p>':''}
    ${status==='confirmed' && upcoming.date?`<p>${due?'Check for new payroll':'Next expected pay'} · ${date(upcoming.date)}${upcoming.cents?' · '+amt(upcoming.cents):''}</p>`:''}
    ${!current && (status!=='watching'||p.paycheckHold)?nav('activity','Check transactions →'):
      !current && expectedCents===null && p.status==='ready' && !p.paydayReview?action('coach','Add take-home estimate','quiet','data-tab="income"'):''}
  </section>`;
}

function paydayForm(p,pay,saved,{esc,when,action,err},hasEstimate) {
  const earliest=plus(pay.through,1), latest=plus(pay.through,365);
  const overlap=hasEstimate && !pay.newIds.length && p.paydayOverlap?.date===saved && saved>=earliest;
  const date=(!p.paydayReview || overlap) && saved>=earliest && saved<=latest ? saved : "";
  const prompt=pay.newIds.length ? "Check the deposits above and confirm the next check you still expect. Extras are paused until you review." :
    overlap ? "Your saved check is close to a previous deposit. If these checks are for different pay periods, confirm that below. Your estimate will stay separate from available cash." :
    p.paydayOverlap ? "Your saved payday is close to an earlier deposit. To distinguish them, enter the expected check amount in Paycheck preview." :
    p.paydayReview ? "The saved date is close to a posted check. Extras stay paused while those dates overlap. Keep the correct date even if you changed jobs." :
    saved && saved<=pay.through ? "Your expected payday has arrived. Check your transactions before moving the date forward. If pay is late, confirm the new date with your employer." :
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
      ${overlap?`<label class="check"><input type="checkbox" name="separatePay">My ${when(saved,full)} check is separate from the ${when(p.paydayOverlap.lastDate,full)} deposit.</label>`:""}
      ${err}
      <button class="btn" type="submit">Confirm next payday</button>
    </form>
    <p class="small">${hasEstimate?"Changing the date clears this estimate. Confirming pay also clears it unless the deposits match a prior payday. ":"Confirming saves the date only. "}Future income only counts as available cash once it posts.</p>
    ${!hasEstimate && date && p.status==="ready" && !p.paydayReview && !pay.newIds.length && !p.paycheckHold && !p.creditHoldReasons?.length?
      action("coach","Import paycheck","quiet",'data-tab="income" data-import-pay="1"'):""}
  </section>`;
}

function cash(p,{esc,when,usd,nav,line,note,action,actionRow},status) {
  const problem=p.issues?.[0] || p.creditHoldReasons?.[0] || p.paycheckHold ||
    (status==="inconsistent" ? "The plan totals don’t match checking. Reload your plan before spending." :
      status==="plan" ? "Confirm the accounts and plan settings before using the allowance." : "");
  if(status!=="ready") {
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
      ${p.goalFunding?.protectedCents?line("Protected for goals",usd(p.goalFunding.protectedCents))+
        line("Other savings",usd(p.savingsCents-p.goalFunding.protectedCents)):line("Savings",usd(p.savingsCents))}${line("Investing",usd(p.investingCents))}
      ${line("Extra debt payment",usd(p.debtCents))}${line("Fun left this month",usd(p.monthlyFunRemainingCents))}`:""}
    <div class="pd-allowance">
      <span class="eyebrow">Safe to spend through ${esc(when(p.periodEnd))}</span>
      <div class="month-value">${usd(p.safeToSpendCents)}</div>
      ${free?'<p class="small">Included in your monthly fun money.</p>':""}
    </div>
    ${nav("details","See the full payment plan →")}
    <p class="small">Balance as of ${when(p.observedAt,{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"})}</p>
    <p class="small">Read-only. You make all payments and transfers.</p>
  </section>`;
}

export function monthlyForecast(pay,{esc,when,usd}) {
  if(!pay) return "";
  const month=when(pay.month,{month:"long",year:"numeric"});
  const count=(n,word)=>esc(n)+" "+word+(n===1?"":"s");
  const row=(label,n)=>`<div><dt>${label}</dt><dd>${esc(usd(n))}</dd></div>`;
  return `<section class="panel pd-month">
    <h2>${esc(month)} pay forecast</h2>
    <dl>
      ${row("Conservative",pay.conservative)}
      ${row("Typical",pay.typical)}
      ${row("Optimistic",pay.optimistic)}
    </dl>
    <p>These are monthly take-home estimates. Pay stays out of your spending limit until it posts.</p>
    ${pay.warning?`<p class="pd-caution">${esc(pay.warning)}</p>`:""}
    <details><summary>How Penney estimated pay</summary>
      <p>${esc(when(pay.start,full))} – ${esc(when(pay.end,full))}</p>
      <p>You received ${esc(usd(pay.totalCents))} in ${count(pay.depositCount,"payroll deposit")} on ${count(pay.dayCount,"date")}.</p>
      <p>Penney groups same-day deposits and compares rolling one-month totals. These estimates mark the 25th, 50th and 75th percentiles. Actual pay and timing can vary.</p>
    </details>
  </section>`;
}

function history({pay,saved,testable:calendar},{esc,when,usd,action,line,nav}) {
  const testable=calendar && calendar.nextPayday<=calendar.days.at(-1).date;
  const dates=pay.sources.map(s=>new Set(s.deposits.map(d=>d.date)).size);
  const canTest=(s,i)=>testable && dates[i]>1 && s.medianCents<=1e11;
  const rows=pay.sources.map((s,i)=>{
    const test=(label,field)=>action("test-pay",label+" "+usd(s[field]),"smallbtn secondary",'data-index="'+i+'" data-estimate="'+field+'"');
    const count=s.deposits.length, dayCount=dates[i];
    const split=dayCount<count;
    const detail=split ? count+" posted deposits on "+dayCount+" "+(dayCount===1?"date":"dates") : count+" posted "+(count===1?"check":"checks");
    return `<article class="pd-source">
      <div class="between"><h3>${esc(s.label)}</h3><span class="pill">${esc(cadence[s.cadence]||"No clear schedule")}</span></div>
      ${dayCount>1 ? line(split?"Median payday":"Median check",usd(s.medianCents))+ (s.lowCents!==s.highCents ? line("Range",usd(s.lowCents)+" – "+usd(s.highCents)):"") : ""}
      <details><summary>${detail} · last ${when(s.deposits[0].date)}</summary>
        ${s.deposits.map(d=>line(when(d.date,full),usd(d.amountCents))).join("")}</details>
      ${canTest(s,i) ? `<div class="actions">${s.lowCents<s.medianCents ? test("Test low","lowCents"):""}${test("Test median","medianCents")}</div>`:""}
    </article>`;
  }).join("");
  return `<details class="panel pd-history"${pay.hasReversal||pay.newIds.length?" open":""}><summary>Pay by source · ${pay.sources.length===1?"1 source":pay.sources.length+" sources"}</summary>
    <p class="panelintro">Up to ${PAY_HISTORY_DAYS} days of posted payroll in checking. Predicting a payday requires at least three checks on a regular schedule. We add same-day deposits from each source before comparing paydays.</p>
    ${pay.hasReversal?'<p class="issues">A possible payroll reversal was excluded. Check the original transactions.</p>':""}
    ${pay.sources.some(canTest)?`<p class="small">${saved?"Preview only · using your saved balance. ":""}Test one check on ${when(calendar.nextPayday)} in Forecast. Tests never change your plan.</p>`:""}
    ${rows}${nav("activity","View transactions →")}
  </details>`;
}

export function paydayPage(p,bank,state,ui) {
  const {intro,action,nav,section,note}=ui;
  if(!state.planning.source) return intro("Payday manager")+section("Start with checking",nav("accounts","Set up accounts →"));
  const title=intro("Payday manager",action("sync","Refresh bank data","smallbtn secondary")+nav("plan","Back to plan"));
  const snapshot=paySnapshot(p,bank,state);
  if(!snapshot) return title+section("Pay history",note("Posted pay will appear here once checking activity is available.")+nav("accounts","Review accounts →"));
  const {pay,saved}=snapshot, date=state.profile.nextPayday;
  const personal=state.coach?.personal;
  const manual=personal?.changingJobs || (personal?.payType && personal.payType!=="regular") || state.coach?.income;
  const next=saved ? `<section class="panel pd-next"><h2>Next payday</h2>
    ${ui.line("Saved date",date ? ui.when(date,full) : "Not set")}
    ${pay.newIds.length ? note("You have posted pay to review once the bank update is complete.") : ""}
  </section>` : paydayForm(p,manual?{...pay,sources:[]}:pay,date,ui,!!state.coach?.income);
  const split=saved ? `<section class="panel pd-cash"><h2>Allocation on hold</h2>
    ${note("Payday confirmation and spending amounts will be available once your balance and activity are up to date.")}
    ${nav("plan","Review your plan →")}</section>` : cash(p,ui,snapshot.status);
  const compact=date>pay.through && !p.paydayReview && !p.paycheckHold && !pay.newIds.length && !saved;
  const schedule=compact?`<details class="panel pd-schedule"><summary>Next payday · ${ui.when(date,full)} · Edit</summary>${next}</details>`:next;
  const outlook=saved ? null : monthlyPayHistory({plan:p,bank,state});
  const preview=!saved && snapshot.status==="ready" ? p : {...p,paycheck:null,previewOnly:true};
  return title+`<div class="pd-grid">
    <div class="stack pd-main">${reportCard(state.paydayReport,snapshot,bank,p,ui)||posted(snapshot,bank,ui,state.profile.timeZone)}${schedule}
      ${monthlyForecast(outlook,ui)}${paycheckPanel(preview,state,ui)}</div>
    ${split}${pay.sources.length||pay.hasReversal ? history(snapshot,ui):""}
  </div>`;
}
