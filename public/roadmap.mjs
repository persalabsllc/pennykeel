import {bankAligned} from './bank-refresh.mjs';
import {simulate} from './projection.mjs';
import {goalPace,localDate} from './saving.mjs';

const money=n=>Number.isSafeInteger(n) && n>=0;
const sum=(items,key)=>items.reduce((n,item)=>n+item[key],0);
const longDate={month:'short',day:'numeric',year:'numeric'};
const step=(id,label,targetCents,currentCents)=>{
  const remainingCents=money(currentCents) && money(targetCents)?Math.max(0,targetCents-currentCents):null;
  return {id,label,targetCents,currentCents,remainingCents,complete:remainingCents===0,date:null};
};

// Require every selected savings account. A missing or old balance is unknown,
// never zero. Any user earmarks come out of the shared reserve exactly once.
function savingsBalance(state,now){
  const ids=state.planning.savingsAccountIds;
  if(!ids?.length || ids.length!==new Set(ids).size)return null;
  const rows=ids.map(id=>state.accounts?.find(a=>a.kind==='savings' && a.id===id));
  if(rows.some(a=>{
    const age=Date.parse(now)-Date.parse(a?.observedAt);
    return !money(a?.availableCents) || !Number.isFinite(age) || age< -1000 || age>=900000;
  }))return null;
  const total=sum(rows,'availableCents');
  return money(total)?total:null;
}

// Stress the *lowest* observed check using the existing late/smaller scenario.
// Keep three complete 30-day blocks. A manual or irregular check can't support
// recurring savings estimates. A forecast never adds to today's savings.
function projectPace(plan,data){
  const f=plan.forecast, pattern=f.pattern;
  if(!data.saveNowCents || data.reserveCents===null || data.overcommitted || plan.paycheckHold ||
      plan.paycheck?.source!=='history' || !pattern || f.manualPay || !(pattern.count>=3) ||
      !money(pattern.lowCents) || !pattern.lowCents || !['weekly','biweekly','semimonthly','monthly'].includes(pattern.cadence) ||
      plan.actions?.some(a=>a.decision==='verify') || data.goals.some(g=>g.overdue))return null;
  const stress=simulate(f,{amountCents:pattern.lowCents,cadence:pattern.cadence,scenario:'stress'});
  const reserved=plan.monthlyFunRemainingCents+plan.debtCents+plan.investingCents;
  if(!money(reserved) || stress.headroomCents<reserved+data.saveNowCents)return null;
  const totals=[0,30,60].map(i=>sum(stress.series.slice(i,i+30),'payCents'));
  const available=Math.min(...totals)-data.monthlyCostCents-reserved;
  // A month's deposits might arrive after its bills. Check each daily low
  // with this and all earlier contributions set aside at the block starts.
  const timing=Math.min(...stress.series.map((day,i)=>
    Math.floor((day.lowCents-f.cushionCents)/(1+Math.floor(i/30)))))-reserved;
  const pace=Math.min(available,timing,data.saveNowCents)-data.goalPaceCents;
  if(pace<=0)return null;
  // Project a single contribution stream toward nested reserve targets.
  // Do not extrapolate beyond the current plan's 90 days.
  for(const s of data.steps){
    if(!s.remainingCents || s.id==='checking')continue;
    const n=Math.ceil(s.remainingCents/pace);
    if(n<=3) s.date=f.days[30*n-1].date;
  }
  return pace;
}

export function roadmapData({state,plan:p,bank,ready}){
  const configured=!!(state.planning?.confirmed && state.planning.primaryAccountId);
  const review=!!(p?.paycheckHold || p?.paydayReview || p?.forecast?.confirmPayday || bank?.payday?.newIds?.length);
  const f=p?.forecast;
  const active=!!(ready && configured && !review && p?.status==='ready' && !p.creditHoldReasons?.length &&
    !p.issues?.length && bankAligned(p,bank,state.planning) && f?.days?.length===90 &&
    f.days.every(d=>money(d.billsCents) && money(d.essentialsCents)) &&
    [p.cushionCents,p.shortfallCents,p.savingsCents].every(money));
  const today=active?f.days[0].date:localDate(state.profile,Number.isFinite(Date.parse(p?.asOf))?new Date(p.asOf):new Date());
  const {emergencyCents=100000,months=3,items=[]}=state.goals||{};
  const goals=items.map(g=>({...g,...goalPace(g,today),funding:active?p.goalFunding?.rows.find(r=>r.id===g.id):undefined}));
  const goalPaceCents=sum(goals.filter(g=>!g.overdue),'monthlyCents');
  const data={ready:active,today,configured,review,months,emergencyCents,goals,goalPaceCents,
    savingsCents:null,reserveCents:null,saveNowCents:null,monthlyCostCents:null,
    monthlyPaceCents:null,steps:[],next:null,earmarkedCents:sum(goals,'savedCents'),overcommitted:false};
  if(!active)return data;
  data.savingsCents=savingsBalance(state,p.asOf);
  if(data.savingsCents!==null){
    data.overcommitted=data.earmarkedCents>data.savingsCents;
    data.reserveCents=Math.max(0,data.savingsCents-data.earmarkedCents);
  }
  data.saveNowCents=p.shortfallCents?0:p.savingsCents;
  // The cushion is funded only from checking left after the protected costs.
  const protectedCents=Math.max(0,p.cushionCents-p.shortfallCents);
  const costs=[0,30,60].map(i=>f.days.slice(i,i+30).reduce((n,d)=>n+d.billsCents+d.essentialsCents,0));
  const cost=Math.max(...costs);
  data.monthlyCostCents=cost;
  // A custom emergency target can exceed one or more months of expenses.
  // Keep the shared savings milestones in the order they would be reached.
  const savingsSteps=[
    step('emergency','Emergency fund',emergencyCents,data.reserveCents),
    step('month','One month of expenses',cost,data.reserveCents),
    step('reserve',months+' months of expenses',cost*months,data.reserveCents)
  ];
  savingsSteps.sort((a,b)=>a.targetCents-b.targetCents);
  data.steps=[step('checking','Checking cushion',p.cushionCents,protectedCents),...savingsSteps];
  data.next=data.steps.find(s=>!s.complete) || null;
  data.monthlyPaceCents=projectPace(p,data);
  return data;
}

const percent=(value,target)=>Math.min(100,target?Math.floor(100*value/target):100);

function headline(d,p,{nav,usd,when}){
  if(!d.ready){
    const target=!d.configured?'accounts':d.review?'payday':'budget';
    const text=!d.configured?'Choose a checking account to start your plan.':d.review?'Review your latest pay before setting money aside.':'Your plan needs a current balance and a budget review.';
    return `<section class="rm-hero"><h2>Progress on hold</h2><p>${text}</p>
      ${nav(target,!d.configured?'Open Accounts':d.review?'Review payday':'Check budget','rm-link')}</section>`;
  }
  const s=d.next;
  const gap=p.shortfallCents;
  const missing=s && s.currentCents===null;
  const status=gap?'Close the gap':!s?'Reserves covered':s.label;
  const n=gap || s?.remainingCents;
  const caption=gap?'to cover bills, essentials and your cushion through '+when(p.protectThrough):
    missing?'Check your selected savings accounts to see progress.':
    !s?'Your current balances cover each reserve target.':
    'to go'+(s.date?' · estimated by '+when(s.date,longDate):'');
  const pct=gap>p.cushionCents?null:!s?100:missing?null:percent(s.currentCents,s.targetCents);
  const ring=pct===null?'':`<div class="rm-ring" role="img" aria-label="${pct}% of ${s?.label||'targets'} covered">
    <svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44"/>
    <circle class="rm-done" cx="50" cy="50" r="44" pathLength="100" stroke-dasharray="${pct} 100" transform="rotate(-90 50 50)"/></svg>
    <b>${pct}%</b></div>`;
  return `<section class="rm-hero"><div class="rm-pair">
    <div><h2>${status}</h2>${n?'<strong>'+usd(n)+'</strong>':''}<p>${caption}</p></div>${ring}</div>
    <div class="rm-base">${missing?nav('accounts','Review savings','rm-link'):nav('outlook','See breathing room','rm-link')}
    </div></section>`;
}

function milestone(s,next,ui){
  const {usd,when}=ui;
  const unknown=s.currentCents===null;
  return `<li class="${s.complete?'rm-met':s===next?'rm-next':''}">
    <div class="rm-dot">${s.complete?'<svg width="14" height="14" viewBox="0 0 16 16" aria-label="Covered"><path d="M3 8.5l3.2 3.2L13 4.5" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>':''}</div>
    <div><div class="rm-pair"><b>${s.label}</b><b>${usd(s.targetCents)}</b></div>
    <p>${unknown?'Savings balance needed':s.complete?'Covered':usd(s.remainingCents)+' to go'+(s.date?' · Est. '+when(s.date,longDate):'')}</p></div></li>`;
}

function reserves(d,p,ui){
  const {action,usd,nav}=ui;
  const explanation=d.monthlyPaceCents?
    'The dates assume you save '+usd(d.monthlyPaceCents)+' every 30 days. I tested your lowest recent check with the first one smaller and late. The estimate allows for your savings goals and stops at 90 days.':
    d.savingsCents===null?'I need current savings balances to estimate dates.':
    d.overcommitted?'Review your saved amounts before relying on this timeline.':
    p.paycheck?.source!=='history'?'I’ll estimate dates once regular deposits show a consistent pattern and your plan has room to save.':
    'I’ll show dates when reliable pay covers your spending and goals, even if a check arrives late and smaller.';
  const save=d.saveNowCents?'The plan suggests '+usd(d.saveNowCents)+' for savings now.':
    'Your plan has no extra cash for savings right now.';
  return `<section class="rm-card">
    <div class="rm-pair"><h2>Your milestones</h2>${action('reserve-settings','Edit targets','rm-link')}</div>
    <ol>${d.steps.map(s=>milestone(s,d.next,ui)).join('')}</ol>
    <div class="rm-tip">${save} ${d.monthlyPaceCents?'Estimated reserve pace · '+usd(d.monthlyPaceCents)+' per 30 days.':''}</div>
    <details><summary>How the targets work</summary>
      <p>Checking covers expenses first. The emergency fund and month targets share the same reserve. Each month uses the highest bills and essentials total across three 30-day periods.</p>
      ${d.savingsCents===null?'':`<p>Selected savings · ${usd(d.savingsCents)}<br>Marked for goals · ${usd(d.earmarkedCents)}<br>Available for reserves · ${usd(d.reserveCents)}</p>`}
      <p>${explanation}</p></details>
    </section>
    <section class="rm-card rm-later"><h2>Debt & investing</h2>
    <p>${!d.next && !p.shortfallCents?'Your reserve targets are covered. Review your remaining priorities.':'Check your reserves before making additional commitments.'}</p>
    ${p.debtCents?'<p>Suggested extra debt payment · '+usd(p.debtCents)+'</p>':''}
    ${p.investingCents?'<p>Suggested investment · '+usd(p.investingCents)+'</p>':''}
    <div class="rm-pair">${nav('credit','Review debt','rm-link')}${nav('details','See set-asides','rm-link')}</div></section>`;
}

function targets(d,ui){
  const {action,esc,usd,when}=ui;
  const rows=d.goals.map(g=>{
    const detail=g.complete?'Target marked complete':g.overdue?'Past your date · '+usd(g.remainingCents)+' to go':
      g.days===0?usd(g.remainingCents)+' due today':g.days<7?usd(g.remainingCents)+' to go':g.days<30?usd(g.weeklyCents)+' per week':usd(g.monthlyCents)+' per month';
    return `<div class="rm-goal">
      <div class="rm-pair"><h3>${esc(g.label)}</h3>${action('goal-edit','Edit','rm-link','data-id="'+esc(g.id)+'" aria-label="Edit '+esc(g.label)+'"')}</div>
      <p>${usd(g.savedCents)} of ${usd(g.targetCents)} · ${when(g.dueDate,longDate)}</p>
      <progress aria-label="${esc(g.label)} progress" max="${g.targetCents}" value="${g.savedCents}"></progress>
      <b>${detail}</b>
      ${g.budget&&!g.complete?`<p class="rm-tip">${g.funding?
        (g.funding.requestedCents===0?'You’re caught up for this period.':
          usd(g.funding.protectedCents)+' reserved in your savings plan.'+
          (g.funding.requestedCents>g.funding.protectedCents?' Still need '+usd(g.funding.requestedCents-g.funding.protectedCents)+' for this period.':''))
        :'Budget protection on. Waiting for a current plan.'}</p>`:''}</div>`;
  }).join('');
  return `<section class="rm-card rm-goals">
    <div class="rm-pair"><h2>Savings goals</h2>${action('goal-edit','+ Add goal','rm-link')}</div>
    ${rows||'<p>Planning a vacation or a big purchase? Add a price and a date to see how much to set aside.</p>'}
    ${d.goals.filter(g=>!g.complete && !g.overdue).length>1?'<p><b>'+usd(d.goalPaceCents)+'</b> needed in the next month across upcoming goals.</p>':''}
    ${!d.ready?action('reserve-settings','Edit targets','rm-link'):''}
    ${d.overcommitted?'<p class="rm-warning">Your goals show more saved than your selected savings balance. Check the amounts before counting on them.</p>':''}
    ${d.goals.length?'<p class="rm-foot">Only protected goals affect your budget. Earlier deadlines come first. Update progress once you transfer money.</p>':''}
    </section>`;
}

export function roadmapPage(context,ui){
  const d=roadmapData(context), p=context.plan;
  return `<div class="rm-page">
    <div class="rm-pair"><h1>Goals &amp; savings</h1>${ui.nav('budget','Budget','rm-link')}</div>
    <div class="rm-grid">
      <div>${headline(d,p,ui)}${d.configured?targets(d,ui):''}</div>
      ${d.ready?'<div>'+reserves(d,p,ui)+'</div>':''}
    </div></div>`;
}
