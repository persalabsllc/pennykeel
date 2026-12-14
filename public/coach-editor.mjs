import {bankLifetime} from "./bank-refresh.mjs";

const tabs = {about:"About me", income:"Income", essentials:"Essentials"};
const saves = {about:"Save profile", income:"Save estimate", essentials:"Save essentials"};
const money = new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"});
const usd = n => money.format(n/100);
const plus = (day,n) => new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);

const payFileLimit=65536;
const isoDay=s=>typeof s==="string" && /^\d{4}-\d\d-\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s)) && plus(s,0)===s;

// Whitelist a single net check and two dates. Never forward the original
// file, free-form notes, or unrelated bills from a Payday Desk export.
export function parsePaycheckFile(text,{today,expectedDate}) {
  const invalid=()=>Error("Choose a PennyKeel paycheck or Payday Desk JSON file with one expected check.");
  let row;
  if(typeof text!=="string" || text.length>payFileLimit)throw invalid();
  try {row=JSON.parse(text);} catch {throw invalid();}
  let date,followingDate,netCents;
  if(row?.format==="pennykeel-paycheck-v1") {
    if(Object.keys(row).length!==4)throw invalid();
    ({date,followingDate,netCents}=row);
  } else if(row?.version===1 && row.decision?.payrollStatus==="expected" &&
    typeof row.decision.expectedPayroll==="string" && /^\d{1,9}(\.\d{1,2})?$/.test(row.decision.expectedPayroll)) {
    date=row.decision.payrollDate===""?expectedDate:row.decision.payrollDate;
    followingDate=row.payday;
    if(!isoDay(row.asOf) || row.asOf>today || row.asOf>date || plus(row.asOf,89)<followingDate)throw invalid();
    netCents=Math.round(Number(row.decision.expectedPayroll)*100);
  } else throw invalid();
  if(!Number.isSafeInteger(netCents) || netCents<=0 || netCents>1e10 ||
    !isoDay(today) || !isoDay(date) || !isoDay(followingDate))throw invalid();
  if(date<today || date>=followingDate || followingDate>plus(today,89))
    throw Error("Check both dates. The paycheck must still be expected and both dates must fit in your 90-day forecast.");
  if(expectedDate && date!==expectedDate)
    throw Error("This check doesn’t match your saved payday. Review your next payday first.");
  return {date,followingDate,netCents};
}

function personalFields(p,{esc,entries,check}) {
  const text = (key,title,max,example="") =>
    `<label>${title}<input name="${key}" maxlength="${max}" value="${esc(p[key])}" placeholder="${esc(example)}"></label>`;
  return `<p class="small muted">Share only what you want. Names and notes stay in PennyKeel.</p>
    <div class="ce-pair">
      ${text("nickname","Call me",32,"First name or nickname")}
      <label>Briefing style<select name="tone">${entries({casual:"Casual",warm:"Warm",direct:"Direct"},p.tone||"casual")}</select></label>
    </div>
    <p class="ce-preview" data-greeting aria-live="polite"></p>
    <div class="ce-pair">
      ${text("employer","Employer",70)}
      <label>How I’m paid<select name="payType">${entries({regular:"Regular pay",draw:"Draw + commission",variable:"Variable income",multiple:"Multiple sources"},p.payType||"regular")}</select></label>
    </div>
    ${check("changingJobs","I’m changing jobs",!!p.changingJobs)}
    <fieldset class="ce-pair" data-transition ${p.changingJobs?"":"hidden disabled"}>
      ${text("nextEmployer","New employer",70)}
      <label>Start date<input type="date" name="changeDate" value="${esc(p.changeDate)}"></label>
      <p class="small muted">Set your next check in Income during the transition.</p>
    </fieldset>
    <label>One-way commute (miles)<input type="number" name="commuteMiles" inputmode="numeric" min="0" max="1000" step="1" value="${esc(p.commuteMiles)}"></label>
    ${text("priority","What comes first?",140,"Keep enough gas for work")}
    ${text("commitments","Other commitments",140,"Family expenses, business costs…")}
    <p class="small muted">Notes help personalize your plan. Enter bills in the bill register to include them in your budget.</p>`;
}

function incomeFields(state,plan,bank,{esc,check,when}) {
  const saved=state.coach?.income, p=saved||{};
  const today=plan?.forecast?.days?.[0]?.date ||
    new Date(plan?.asOf||Date.now()).toLocaleDateString("sv-SE",{timeZone:state.profile.timeZone||"UTC"});
  const last=plus(today,89), date=p.date||state.profile.nextPayday;
  const hold=(plan?.paydayReview && !plan.paydayOverlap) || bank?.payday?.newIds?.length
    ? "Review your posted pay in Payday manager before adding another check."
    : plan?.creditHoldReasons?.length ? "Resolve the credit hold on your plan before estimating pay."
    : !state.planning?.confirmed || !bank?.connected || !bank.asOf || !bankLifetime(plan,bank) ||
      !bank.payday?.newIds || bank.payday.accountId!==state.planning.primaryAccountId
      ? "Close this window and refresh your bank data before estimating pay." : "";
  const amount=(key,title)=>`<label>${title} ($)<input name="${key}" type="number" min="0" max="100000000" step=".01" inputmode="decimal" value="${Number.isSafeInteger(p[key])?(p[key]/100).toFixed(2):""}" placeholder="0.00"></label>`;
  return `${hold?`<p class="ce-warning">${hold}</p>`:""}
    ${saved?`<div>${check("clearIncome","Remove my estimate for "+when(p.date,{month:"short",day:"numeric",year:"numeric"}))}
      <p class="fieldnote">Removing the estimate keeps your payday date.</p></div>`:""}
    <fieldset class="ce-fields" data-pay-fields data-held="${!!hold}" ${hold?"hidden disabled":""}>
      <p class="small muted">Enter take-home pay for one payday. Only posted money counts toward what you can spend.</p>
      ${!saved && !hold?`<div>
        <button type="button" data-choose-pay class="quiet">Import paycheck</button>
        <input type="file" data-pay-file hidden accept=".json,application/json" aria-label="Choose paycheck file">
        <p class="fieldnote" data-pay-status role="status">Choose a PennyKeel or Payday Desk JSON file. Review the amount and dates before saving.</p>
      </div>`:""}
      <div class="ce-pair ce-dates">
        <label>Next payday<input name="date" type="date" value="${esc(date>=today && date<last?date:"")}" min="${today}" max="${plus(last,-1)}" required></label>
        <label>Following payday<input name="followingDate" type="date" value="${esc(p.followingDate)}" min="${plus(today,1)}" max="${last}" required></label>
      </div>
      <p class="fieldnote">Saving sets the next payday for your plan. The following date is how far this check needs to stretch.</p>
      <label>Pay source (optional)<input name="label" maxlength="70" value="${esc(p.label)}" placeholder="Employer or paycheck label"></label>
      <div class="ce-pair">${amount("baseCents","Take-home pay or draw")}${amount("commissionCents","Commission")}</div>
      <p class="fieldnote">If you entered the full take-home amount, leave commission and other pay blank.</p>
      ${amount("otherCents","Other pay on this date")}
      <div class="ce-totals"><div><span>Expected deposit</span><strong data-total aria-live="polite"></strong></div></div>
      <details class="more" ${p.lowCents!=null||p.highCents!=null?"open":""}><summary>Pay range (optional)</summary>
        <p class="fieldnote">How low or high could your total take-home pay be?</p>
        <div class="ce-pair">${amount("lowCents","Low")}${amount("highCents","High")}</div>
      </details>
    </fieldset>`;
}

function essentialsFields({profile,coach},{moneyField}) {
  const current=profile.essentialsCents, split=coach?.essentials;
  const old=current==null?"No saved total":usd(current);
  return `<div><h3>Every ${profile.horizonDays} days</h3>
      <p class="fieldnote">These amounts replace your living expenses total. Leave out anything already in Bills.</p></div>
    <div class="ce-pair">
      ${moneyField("gasCents","Gas ($)",split?.gasCents??0)}
      ${moneyField("groceriesCents","Groceries ($)",split?.groceriesCents??0)}
    </div>
    ${moneyField("otherCents","Other essentials ($)",split?.otherCents??current??0)}
    ${!split && current?`<p class="fieldnote">Your full budget starts in Other essentials. Subtract gas and groceries there if you already budgeted for them.</p>`:""}
    ${current!=null?'<button type="button" class="quiet" data-rebalance hidden></button>':""}
    <div class="ce-totals">
      <div class="small muted"><span>Current total</span><strong>${old}</strong></div>
      <div><span>New total</span><strong data-total aria-live="polite"></strong></div>
    </div>`;
}

export function coachEditor(state,plan,bank,tab,ui) {
  const {coach,planning,profile}=state, {esc,btns}=ui;
  if(!Object.hasOwn(tabs,tab)) tab="about";
  const keys=Object.keys(tabs);
  const sections={about:personalFields(coach?.personal||{},ui),income:incomeFields(state,plan,bank,ui),essentials:essentialsFields(state,ui)};
  return `<form class="form" id="coach" autocomplete="off" data-tab="${tab}" data-version="${esc(coach?.version??0)}"
      data-source="${esc(planning?.source)}" data-checking="${esc(planning?.primaryAccountId)}" data-payday="${esc(profile.nextPayday)}"
      data-as-of="${esc(bank?.asOf)}" data-essentials="${esc(profile.essentialsCents)}">
    <div class="ce-tabs" role="group" aria-label="Plan sections">
      ${keys.map(k=>`<button type="button" class="tab" data-section="${k}" aria-current="${k===tab}" aria-controls="ce-${k}">${tabs[k]}</button>`).join("")}
    </div>
    ${keys.map(k=>`<fieldset class="ce-fields" id="ce-${k}" aria-label="${tabs[k]}" ${k===tab?"":"hidden disabled"}>${sections[k]}</fieldset>`).join("")}
    ${btns(saves[tab])}
  </form>`;
}

const amount = (f,key) => Math.round((f[key].valueAsNumber||0)*100);
// Each section has its own "otherCents" field.
const controlsFor = form => form.querySelector("#ce-"+form.dataset.tab).elements;
const payTotal = f => amount(f,"baseCents")+amount(f,"commissionCents")+amount(f,"otherCents");
const essentialTotal = f => amount(f,"gasCents")+amount(f,"groceriesCents")+amount(f,"otherCents");

export function wireCoachEditor(form) {
  const find=selector=>form.querySelector(selector);
  const save=find('[type="submit"]'), editor=form.closest("dialog");
  const controls=form.querySelectorAll("[data-section]");
  const snapshot=()=>JSON.stringify([...new FormData(form)]);
  const picker=find("[data-pay-file]"), status=find("[data-pay-status]");
  const hint=status?.textContent;
  let original;
  function refresh() {
    const tab=form.dataset.tab, f=controlsFor(form);
    save.textContent=saves[tab];
    save.hidden=false;
    if(tab==="about") {
      const who=f.nickname.value.trim();
      const phrase=f.tone.value==="casual" ? "Hey "+(who||"bro")+", let’s work through this together."
        : f.tone.value==="warm" ? "Hi"+(who?" "+who:"")+", let’s look at the days ahead."
        : (who?who+", here":"Here")+"’s your plan through payday.";
      find("[data-greeting]").textContent=phrase;
      const job=find("[data-transition]");
      job.disabled=job.hidden=!f.changingJobs.checked;
    } else if(tab==="income") {
      const fields=find("[data-pay-fields]"), clear=f.clearIncome?.checked;
      fields.disabled=fields.hidden=clear || fields.dataset.held==="true";
      save.hidden=!clear && fields.disabled;
      if(clear) save.textContent="Remove estimate";
      if(fields.disabled) return;
      f.followingDate.min=plus(f.date.validity.valid?f.date.value:f.date.min,1);
      find("#ce-income [data-total]").textContent=usd(payTotal(f));
    } else {
      const old=Number(form.dataset.essentials), total=essentialTotal(f);
      const other=old-amount(f,"gasCents")-amount(f,"groceriesCents");
      const balance=find("[data-rebalance]");
      if(balance) {
        balance.hidden=other<0 || total===old;
        balance.textContent="Keep my current total · Set other to "+usd(other);
      }
      find("#ce-essentials [data-total]").textContent=usd(total);
    }
  }
  function show(tab) {
    form.dataset.tab=tab;
    form.reset();
    if(status)status.textContent=hint;
    for(const button of controls) {
      const active=button.dataset.section===tab;
      button.setAttribute("aria-current",String(active));
      const panel=find("#ce-"+button.dataset.section);
      panel.hidden=panel.disabled=!active;
    }
    find("[data-form-error]").textContent="";
    refresh();
    original=snapshot();
    if(editor) editor.scrollTop=0;
  }
  const discard=()=>snapshot()===original || window.confirm("Discard your unsaved changes to "+tabs[form.dataset.tab]+"?");
  find("[data-choose-pay]")?.addEventListener("click",()=>picker.click());
  picker?.addEventListener("change",async()=>{
    const file=picker.files?.[0];
    picker.value="";
    if(!file || save.disabled || picker.matches(":disabled"))return;
    if(snapshot()!==original && !window.confirm("Replace your unsaved income entries with the imported check?"))return;
    const before=snapshot(), f=controlsFor(form);
    save.disabled=picker.disabled=true;
    try {
      if(file.size>payFileLimit)throw Error("Choose a paycheck JSON file smaller than 64 KB.");
      const text=await file.text().catch(()=>{throw Error("Couldn’t read this file. Choose a local JSON file.");});
      if(!form.isConnected || form.dataset.tab!=="income")return;
      if(before!==snapshot())throw Error("You edited the estimate. Choose the file again to replace it.");
      const check=parsePaycheckFile(text,{today:f.date.min,expectedDate:form.dataset.payday});
      f.date.value=check.date;
      f.followingDate.value=check.followingDate;
      f.baseCents.value=(check.netCents/100).toFixed(2);
      for(const key of ["label","commissionCents","otherCents","lowCents","highCents"])f[key].value="";
      refresh();
      status.textContent=usd(check.netCents)+" imported for review. Check both dates and tap Save estimate to use this check once in forecasts.";
    } catch(error) {
      status.textContent=error.message;
    } finally {
      save.disabled=picker.disabled=false;
    }
  });
  for(const button of controls) button.addEventListener("click",()=>{
    if(button.dataset.section===form.dataset.tab || save.disabled) return;
    if(discard()) show(button.dataset.section);
  });
  if(editor) {
    // The application reuses this dialog and normally handles Escape and Close.
    const controller=new AbortController();
    function beforeClose(event) {
      if(!form.isConnected || (event.type==="click" && !event.target.closest('[data-action="close"]'))) return;
      if(save.disabled || !discard()) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    }
    for(const type of ["click","cancel"]) editor.addEventListener(type,beforeClose,{capture:true,signal:controller.signal});
    editor.addEventListener("close",()=>controller.abort(),{once:true});
  }
  find("[data-rebalance]")?.addEventListener("click",()=>{
    const f=controlsFor(form);
    const other=Number(form.dataset.essentials)-amount(f,"gasCents")-amount(f,"groceriesCents");
    if(other>=0) f.otherCents.value=(other/100).toFixed(2);
    refresh();
    f.otherCents.focus();
  });
  form.addEventListener("input",refresh);
  form.addEventListener("change",refresh);
  show(form.dataset.tab);
}

export function coachValues(form) {
  const {tab,version,source,checking,payday,asOf,essentials}=form.dataset, f=controlsFor(form);
  const payload={tab,version:Number(version),expectedSource:source||null,expectedChecking:checking||null,expectedPayday:payday||null};
  const text=k=>f[k].value.trim();
  if(tab==="about") {
    const changingJobs=f.changingJobs.checked;
    payload.personal={nickname:text("nickname"),tone:text("tone"),employer:text("employer"),payType:text("payType"),
      commuteMiles:text("commuteMiles")?f.commuteMiles.valueAsNumber:null,priority:text("priority"),commitments:text("commitments"),
      changingJobs,nextEmployer:changingJobs?text("nextEmployer"):"",changeDate:changingJobs?text("changeDate")||null:null};
  } else if(tab==="income") {
    payload.expectedAsOf=asOf||null;
    payload.income=null;
    if(!f.clearIncome?.checked) {
      if(form.querySelector("[data-pay-fields]").disabled) throw Error("Check your plan before saving an estimate.");
      const total=payTotal(f);
      if(total<=0) throw Error("Enter a positive take-home amount for this payday.");
      const lowCents=text("lowCents")?amount(f,"lowCents"):null;
      const highCents=text("highCents")?amount(f,"highCents"):null;
      if(lowCents>total || highCents!=null && highCents<total) {
        form.querySelector("#ce-income details").open=true;
        throw Error("The expected deposit must fit within the pay range.");
      }
      payload.income={date:text("date"),followingDate:text("followingDate"),label:text("label"),
        baseCents:amount(f,"baseCents"),commissionCents:amount(f,"commissionCents"),otherCents:amount(f,"otherCents"),lowCents,highCents};
    }
  } else if(tab==="essentials") {
    payload.expectedEssentials=essentials===""?null:Number(essentials);
    payload.essentials={gasCents:amount(f,"gasCents"),groceriesCents:amount(f,"groceriesCents"),otherCents:amount(f,"otherCents")};
  } else throw Error("Reopen your plan to choose a section.");
  return payload;
}
