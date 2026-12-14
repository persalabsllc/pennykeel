import {bankAligned} from './bank-refresh.mjs';
import {initialPay,forecastScenario} from './forecast.mjs';

const money=n=>Number.isSafeInteger(n) && n>=0;
const pct=n=>Number((100*n).toFixed(3));
const link='bp-link';
const shortTime={month:'short', day:'numeric', hour:'numeric', minute:'2-digit'};
const label=(name,value)=>`<div class="bp-line"><span>${name}</span><strong>${value}</strong></div>`;
const note=text=>`<p class="bp-note">${text}</p>`;

// The plan funds a share of this month's extras through payday. Counting
// the whole monthly amount a second time would overstate the balance.
export function budgetParts(plan) {
  const p=plan;
  const lateExtras=p.monthlyFunRemainingCents-p.safeToSpendCents;
  const payments=p.billsReservedCents+p.pendingOutflowCents+p.creditPaymentsReservedCents;
  const later=p.futureReserveCents+p.savingsCents+p.investingCents+p.debtCents+lateExtras;
  const parts=[
    {key:'payments',name:'Bills & debits',amount:payments},
    {key:'essentials',name:'Essentials',amount:p.essentialsCents},
    {key:'cushion',name:'Checking cushion',amount:p.cushionCents},
    {key:'later',name:'Goals & later costs',amount:later},
    {key:'extras',name:'Safe for extras',amount:p.safeToSpendCents}
  ];
  const total=parts.reduce((n,row)=>n+row.amount,0);
  if(!Number.isSafeInteger(p.availableCents) || !parts.every(row=>money(row.amount)) ||
    ![p.shortfallCents,p.monthlyFunCents,p.monthlyFunSpentCents,lateExtras].every(money) ||
    total!==p.availableCents+p.shortfallCents ||
    p.monthlyFunSpentCents+p.monthlyFunRemainingCents!==p.monthlyFunCents) return null;
  return {parts:parts.filter(row=>row.key!=='later'||row.amount),total,lateExtras};
}

function essentials(p,state,{usd,action,when}) {
  const split=state.coach?.essentials;
  const {horizonDays,essentialsCents}=state.profile;
  const lines=split?label('Gas',usd(split.gasCents))+label('Groceries',usd(split.groceriesCents))+
    label('Other essentials',usd(split.otherCents)):label('Living costs',usd(essentialsCents));
  return (essentialsCents==null ? note('Estimated from past spending.') :
    note(`Your plan for every ${horizonDays} days`)+lines+
    note('The total above adjusts this budget to cover you through '+when(p.protectThrough)+'.'))+
    action('coach',split?'Edit essentials':'Set gas & groceries',link,'data-tab="essentials"');
}

// Upcoming cash is an estimate. Keep the available balance, its reserves
// and the spending cap entirely separate from the projected deposits.
function payOutlook(p,{when,usd,nav,action,esc}) {
  const f=p.forecast, pay=initialPay(p,f);
  const date=when(f.nextPayday), through=when(p.protectThrough);
  if(!pay.amountCents) {
    const hold=p.paycheckHold || (pay.early?'Check whether your pay already arrived.':'');
    const reason=hold || (f.manualPay?'Past pay isn’t being repeated. ':'I don’t have a steady pay pattern yet. ')+
      'Add your take-home estimate to include it in the forecast.';
    return `<div class="bp-outlook">
      <strong>Payday · ${date}</strong>${note(esc(reason))}
      ${hold?nav('payday','Check payday',link):action('coach','Plan paycheck',link,'data-tab="income"')}
    </div>`;
  }
  const end=f.days.findIndex(d=>d.date===p.protectThrough);
  if(end<0) return `<div class="bp-outlook">
    ${label('Expected · '+date,usd(pay.amountCents))}
    ${note('The full budget period extends beyond the 90-day forecast.')}
    ${nav('payday','Review paycheck',link)}
  </div>`;
  const {result}=forecastScenario({...f,days:f.days.slice(0,end+1)},pay,{scenario:'expected'});
  const deposits=result.series.filter(d=>d.payCents);
  const total=deposits.reduce((sum,d)=>sum+d.payCents,0);
  const margin=result.closingCents-f.cushionCents;
  const timing=result.breach && margin>=0?
    ' Checking could still dip below your cushion on '+when(result.breach.date)+'.':'';
  return `<div class="bp-outlook">
    ${label('Expected · '+date,usd(pay.amountCents))}
    ${deposits.length>1?label(deposits.length+' checks through '+through,usd(total)):''}
    ${label('Projected · '+through,usd(Math.abs(margin))+(margin<0?' short':' left'))}
    ${note('After bills, essentials and your '+usd(f.cushionCents)+' cushion.'+timing)}
    ${nav('payday','Review paycheck',link)}
  </div>`;
}

function checking(p,state,breakdown,ui) {
  const {esc,when,usd,nav,action}=ui;
  const {parts,total,lateExtras}=breakdown;
  const protect=when(p.protectThrough),gap=p.shortfallCents;
  const explanations={
    payments:label('Bill reserve',usd(p.billsReservedCents))+
      (p.pendingOutflowCents?label('Other pending debits',usd(p.pendingOutflowCents)):'')+
      (p.creditPaymentsReservedCents?label('Collection payments',usd(p.creditPaymentsReservedCents)):'')+
      note('Includes amounts still in checking for bills through '+protect+' and payments in progress.')+
      nav('bills','Review bills',link),
    essentials:essentials(p,state,ui),
    cushion:note('The minimum balance you want to keep in checking.')+action('settings','Plan settings',link),
    later:(p.futureReserveCents?label('Later bills',usd(p.futureReserveCents)):'')+
      (lateExtras?label('Extras after payday',usd(lateExtras)):'')+
      (p.goalFunding?.protectedCents?label('Protected for goals',usd(p.goalFunding.protectedCents))+
        label('Other suggested savings',usd(p.savingsCents-p.goalFunding.protectedCents)):label('Suggested savings',usd(p.savingsCents)))+label('Suggested investments',usd(p.investingCents))+
      label('Suggested debt payments',usd(p.debtCents))+nav('details','See full plan',link),
    extras:note('Your share of the monthly allowance through '+when(p.periodEnd)+'. Expected pay stays out until it posts.')+
      nav('forecast','Test a purchase',link)
  };
  const segments=parts.filter(row=>row.amount).map(({key,amount})=>
    `<i class="bp-${key}" style="flex:${amount}"></i>`).join('');
  const rows=parts.map(({key,name,amount})=>
    `<details name="budget-breakdown" class="bp-part bp-${key}">
      <summary><i aria-hidden="true"></i><span>${key==='extras'?'Extras through '+when(p.periodEnd):name}</span><b>${usd(amount)}</b></summary>
      <div>${explanations[key]}</div>
    </details>`).join('');
  return `<section class="bp-card bp-checking">
    <div class="bp-top"><h2>In checking today</h2>${nav('details','Full plan',link)}</div>
    <strong class="bp-amount">${usd(p.availableCents)}</strong>
    ${note('Balance as of '+esc(when(p.observedAt,shortTime)))}
    ${payOutlook(p,ui)}
    ${gap ? `<p class="bp-note"><b>${usd(gap)} short</b> without another deposit by ${protect}, including your cushion.</p>` : ''}
    ${note('Only money already in checking funds your extras.')}
    <div class="bp-caption"><span>${gap?'Needed':'Planned'} through ${protect}</span><b>${usd(total)}</b></div>
    <div class="bp-strip" aria-hidden="true">${segments}</div>
    ${rows}
  </section>`;
}

function monthly(p,{when,usd,nav}) {
  const month=when(p.month+'-01',{month:'long'});
  const funded=p.monthlyFunCents,spent=p.monthlyFunSpentCents;
  const progress=funded?pct(spent/funded):0;
  const percent=progress>=99.5&&spent<funded?'99+':spent&&progress<.5?'&lt;1':Math.round(progress);
  return `<section class="bp-card">
    <div class="bp-top"><h2>${month} extras</h2>${nav('spending','Spending',link)}</div>
    <div class="bp-month">
      <div class="bp-ring" aria-hidden="true" style="--bp-share:${progress}%"><b>${funded?percent+'%':'—'}</b><small>${funded?'used':'unfunded'}</small></div>
      <div><strong>${usd(p.monthlyFunRemainingCents)}</strong>
        ${note('Left for the month')}
        ${note(funded?usd(spent)+' spent of '+usd(funded):'No extras funded yet.')}
      </div>
    </div>
    ${note('Based on known spending. The amount safe through payday can be lower.')}
  </section>`;
}

function forecastCard(p,{nav}) {
  const f=p.forecast;
  const pay=initialPay(p,f);
  const index=f.days.findIndex(d=>d.date===f.nextPayday);
  const scenarios=pay.amountCents>0 && index>=0 && index<31;
  const controls=scenarios?`<div class="bp-switch" role="group" aria-label="Paycheck timing">
    ${[['expected','On time'],['stress','Late & smaller'],['none','No pay']].map(([key,name])=>
      `<button type="button" data-bp-mode="${key}" aria-pressed="${key==='expected'}">${name}</button>`).join('')}
  </div>`:'';
  return `<section class="bp-card bp-forecast" data-bp-forecast>
    <div class="bp-top"><h2>Cash forecast</h2>${nav('forecast','90 days',link)}</div>
    ${controls}
    <div data-bp-plot aria-live="polite" aria-atomic="true"></div>
    ${pay.amountCents>0&&!scenarios?note('Next payday is outside this week. Open the 90-day forecast to test pay changes.') : ''}
  </section>`;
}

function chart(result,cushion,{usd,when}) {
  const {series,low}=result;
  const min=Math.min(low.lowCents,cushion),max=Math.max(cushion,...series.map(d=>d.closingCents));
  const x=i=>6+i*308/(series.length-1);
  const y=c=>max===min?54:Math.round(101-(c-min)/(max-min)*91);
  const points=series.map((d,i)=>x(i)+','+y(d.lowCents)+(d.payCents?' '+x(i)+','+y(d.closingCents):'')).join(' ');
  const last=series.length-1;
  const axis=[0,Math.floor(last/2),last].map(i=>'<span>'+when(series[i].date)+'</span>').join('');
  return `<div class="bp-graph" role="img" aria-label="Checking from ${when(series[0].date)} to ${when(series[last].date)}. Low of ${usd(low.lowCents)} on ${when(low.date)}.">
    <svg aria-hidden="true" viewBox="0 0 320 112" preserveAspectRatio="none">
      <defs><linearGradient id="bp-shade" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#0077fa" stop-opacity=".26"/><stop offset="1" stop-color="#7284ff" stop-opacity=".02"/>
      </linearGradient></defs>
      <path d="M6,10H314 M6,55H314 M6,101H314" stroke="#e6ebf3"/>
      <polygon points="6,109 ${points} 314,109" fill="url(#bp-shade)"/>
      <path d="M6,${y(cushion)}H314" stroke="#cb6718" stroke-width="1.5" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
      <polyline points="${points}" fill="none" stroke="#0067ef" stroke-linecap="round" stroke-width="2.8" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      ${series.length<=14 ? series.map((d,i)=>`<circle cx="${x(i)}" cy="${y(d.closingCents)}" r="3.1" stroke="#0067ef" stroke-width="1.7" fill="white"/>`).join(''):''}
      <circle cx="${x(series.indexOf(low))}" cy="${y(low.lowCents)}" r="5" stroke="white" stroke-width="1.8" fill="${low.lowCents<cushion?'#b94502':'#5e4bfa'}"/>
    </svg>
    <div class="bp-axis">${axis}</div></div>`;
}

export function wireBudget(root,p,ui) {
  const card=root.querySelector('[data-bp-forecast]');
  if(!card) return;
  const {when,usd}=ui;
  const f=p.forecast, pay=initialPay(p,f);
  const buttons=card.querySelectorAll('[data-bp-mode]');
  // Always include the late deposit when comparing scenarios, even if the
  // expected paycheck is at the end of this week.
  const end=buttons.length?Math.max(7,f.days.findIndex(d=>d.date===f.nextPayday)+f.delayDays+1):7;
  const calendar={...f,days:f.days.slice(0,end)};
  function draw(scenario) {
    const {result}=forecastScenario(calendar,pay,{scenario});
    const {series,low,breach,headroomCents,closingCents}=result;
    const first=series.find(d=>d.payCents);
    const caption=first?`${scenario==='stress'?'Late':'Estimated'} deposit · ${usd(first.payCents)} on ${when(first.date)}`:'No deposits counted';
    const margin=headroomCents===0?'At your cushion':usd(Math.abs(headroomCents))+(breach?' below':' above')+' your cushion';
    for(const b of buttons) b.setAttribute('aria-pressed',String(b.dataset.bpMode===scenario));
    card.querySelector('[data-bp-plot]').innerHTML=`
      <div class="bp-caption">${caption}</div>
      ${chart(result,f.cushionCents,ui)}
      <div class="bp-key"><span>Checking</span><span>Cushion ${usd(f.cushionCents)}</span></div>
      <div class="bp-pair">
        <div><span>Low · ${when(low.date)}</span><b>${usd(low.lowCents)}</b></div>
        <div><span>Close · ${when(series.at(-1).date)}</span><b>${usd(closingCents)}</b></div>
      </div>
      <p class="${breach?'bp-gap':'bp-status'}">${margin} at the low point.</p>
      ${note('Estimates exclude extras and transfers. Bills come out before pay on the same day.')}`;
  }
  for(const button of buttons) button.onclick=()=>draw(button.dataset.bpMode);
  draw(buttons.length?'expected':'none');
}

function shortcuts({nav}) {
  return `<section class="bp-card bp-links"><h2>Explore</h2>${[
    ['outlook','Breathing room'],['roadmap','Goals & savings'],['payday','Payday report card'],
    ['forecast','90-day forecast'],['spending','Spending & subscriptions'],
    ['activity','Transactions'],['details','Full cash plan']
  ].map(([dest,title])=>nav(dest,title,'bp-row')).join('')}</section>`;
}

export function budgetPage(p,state,ui) {
  const {intro,action,nav,esc}=ui;
  const heading=intro('Budget',action('settings','Plan settings','quiet'));
  const source=state?.planning?.source;
  const age=Date.parse(p?.asOf)-Date.parse(p?.observedAt);
  const bank=ui.bank;
  const review=p?.paydayReview || p?.forecast?.confirmPayday || bank?.payday?.newIds?.length;
  const aligned=!Object.hasOwn(ui,'bank') || bankAligned(p,bank,state?.planning);
  const ready=source && state.planning.confirmed && aligned && source===p?.source && p.status==='ready' && !p.previewOnly &&
    !review && !p.creditHoldReasons?.length && !p.issues?.length && p.forecast?.days?.length>=7 &&
    age>=-1000 && age<900000;
  const breakdown=ready && budgetParts(p);
  if(!breakdown) {
    const first=p?.issues?.[0] || p?.creditHoldReasons?.[0];
    const reason=!source?'Choose a checking account to see your budget.':
      first?.message || first || p?.paycheckHold || (review?'Confirm your next payday to avoid counting a deposit twice.':
        'Check your bank connection and cash plan before relying on an amount.');
    return heading+`<div class="bp-layout"><section class="bp-card bp-hold">
      <h2>${source?'Budget on hold':'Set up your budget'}</h2>
      ${note(esc(reason))}
      ${!source?nav('accounts','Set up accounts',link):review?nav('payday','Review payday',link):
        p?.creditHoldReasons?.length?nav('credit','Check credit',link):nav('details','Review cash plan',link)}
      </section>${source?shortcuts(ui):''}</div>`;
  }
  // Keep a deposit-free timeline available during a possible overlap. An
  // unresolved check must never appear as a spendable allowance.
  if(p.paycheckHold) return heading+`<div class="bp-layout">
    <section class="bp-card bp-hold"><h2>Spending on hold</h2>${payOutlook(p,ui)}</section>
    ${forecastCard(p,ui)}${shortcuts(ui)}</div>`;
  return heading+`<div class="bp-layout">
    ${checking(p,state,breakdown,ui)}
    ${forecastCard(p,ui)}
    ${monthly(p,ui)}
    ${shortcuts(ui)}
  </div>`;
}
