// All projected amounts come from the checked plan. A saved estimate on its
// own is never enough to show a result, especially after a tab goes stale.
export function paycheckPanel(plan,state,ui) {
  const {esc,usd,when,action,line}=ui;
  if(!state?.planning?.source || plan?.source!==state.planning.source) return "";
  const coach=state.coach;
  const edit=(tab,label)=>action("coach",label,"quiet",'data-tab="'+tab+'"');
  const essentials=edit("essentials",coach?.essentials?"Edit essentials":"Set gas & groceries");
  const review=plan.paydayReview || plan.forecast?.confirmPayday;
  const age=Date.parse(plan.asOf)-Date.parse(plan.observedAt);
  const paused=plan.status!=="ready" || plan.previewOnly || !plan.forecast ||
    plan.creditHoldReasons?.length || !(age>=-1000 && age<900000);
  const p=plan.paycheck;
  if(review || paused || !p || p.date!==state.profile?.nextPayday) {
    const reason=plan.paydayOverlap && !coach?.income ? "Add your expected take-home pay, then confirm whether it’s separate from the earlier deposit." :
      review ? "Review posted pay in Payday manager before counting another check." :
      plan.paycheckHold || (paused ? "Your preview will appear once your bank data and plan are current." :
      coach?.personal?.changingJobs ? "Changing jobs can shift payday. Enter the take-home pay and dates you expect." :
      "Add your expected take-home pay to see how far it could stretch after bills and essentials.");
    return `<section class="panel pc-preview pc-setup">
      <h3>Paycheck preview</h3><p class="small muted">${esc(reason)}</p>
      <div class="actions">${review&&!plan.paydayOverlap?"":edit("income",coach?.income?"Edit paycheck":"Plan paycheck")}${essentials}</div>
    </section>`;
  }

  const history=p.source==="history";
  const longDate={month:"short",day:"numeric",year:"numeric"};
  const day=d=>esc(when(d,d.slice(0,4)===plan.asOf.slice(0,4)?undefined:longDate));
  const margin=n=>p.cushionCents===0 ? (n<0?"Shortfall":"Projected balance")
    : n<0?"Short of cushion":n>0?"Above cushion":"At cushion";
  const debit=(label,n)=>line(label,(n?"−":"")+usd(n));
  const split=[p.gasCents,p.groceriesCents,p.otherCents].every(Number.isSafeInteger);
  const early=p.lowDate<=p.date;
  const risk=p.lowBalanceCents<p.cushionCents;
  const late=p.stressDate>p.followingDate;
  const range=Number.isSafeInteger(p.lowCents) && Number.isSafeInteger(p.highCents)
    ? (history?"Past checks":"Estimated range")+" · "+usd(p.lowCents)+(p.lowCents===p.highCents?"":" – "+usd(p.highCents))
    : Number.isSafeInteger(p.lowCents) ? "Low estimate · "+usd(p.lowCents)
    : Number.isSafeInteger(p.highCents) ? "High estimate · "+usd(p.highCents) : "";
  return `<section class="panel pc-preview">
    <div class="between"><h2>Paycheck preview</h2>${edit("income",history?"Set estimate":"Edit paycheck")}</div>
    <p class="small muted">${history?"Based on posted pay":"Your take-home estimate"}</p>
    <div class="pc-totals">
      <div><span>Expected pay</span><strong>${usd(p.incomeCents)}</strong><time datetime="${esc(p.date)}">${day(p.date)}</time></div>
      <div class="${p.marginCents<0?"pc-gap":""}"><span>${margin(p.marginCents)}</span><strong>${usd(Math.abs(p.marginCents))}</strong><time datetime="${esc(p.followingDate)}">${day(p.followingDate)}</time></div>
    </div>
    ${risk?`<p class="pc-warning">On ${day(p.lowDate)}, checking could ${p.lowBalanceCents<0?"fall "+usd(-p.lowBalanceCents)+" below zero":"dip to "+usd(p.lowBalanceCents)}${early?" before pay arrives":""}.${p.lowBalanceCents<0?"":" That’s below your cushion."}</p>`:""}
    <p class="small muted">Expected pay stays out of today’s spending allowance.</p>
    <details>
      <summary>Breakdown and late pay scenario</summary>
      <p class="small muted">From today through ${esc(when(p.followingDate,longDate))}, before the following paycheck arrives. Bills and essentials come out before pay on the same day.</p>
      ${line("Checking after pending costs",usd(p.openingCents))}
      ${line("Expected pay · "+when(p.date),"+"+usd(p.incomeCents))}
      ${range?`<p class="small muted pc-range">${esc(range)}</p>`:""}
      ${debit("Bills to cover",p.billsCents)}
      ${split ? debit("Gas",p.gasCents)+debit("Groceries",p.groceriesCents)+debit("Other essentials",p.otherCents) : debit("Living costs",p.essentialsCents)}
      ${debit("Checking cushion",p.cushionCents)}
      <div class="pc-outcome${p.marginCents<0?" pc-gap":""}">${line(margin(p.marginCents),usd(Math.abs(p.marginCents)))}</div>
      <div class="between">${essentials}</div>
      <div class="pc-stress">
        <h3>If the check is smaller and late</h3>
        <p class="small">What if ${usd(p.stressIncomeCents)} arrives on ${day(p.stressDate)} instead?${late?" That’s after this window, so this scenario counts no deposit.":""}</p>
        ${line("Lowest balance · "+when(p.stressLowDate),usd(p.stressLowCents))}
        ${line(margin(p.stressMarginCents)+" · "+when(p.followingDate),usd(Math.abs(p.stressMarginCents)))}
      </div>
    </details>
  </section>`;
}
