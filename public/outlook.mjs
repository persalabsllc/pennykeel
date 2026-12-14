import {bankAligned} from './bank-refresh.mjs';
import {initialPay,forecastScenario} from './forecast.mjs';

const modes={expected:'On time',stress:'Late & smaller',none:'No pay'};
const money=n=>Number.isSafeInteger(n) && n>=0;
const sum=(rows,key)=>rows.reduce((n,row)=>n+row[key],0);

// Keep the forecast's exact amount for this period. Distribute spare cents
// as in the paycheck preview, so the three envelopes add up to the penny.
function splitCosts(state,count,total) {
  const split=state.coach?.essentials;
  const keys=['gasCents','groceriesCents','otherCents'];
  const {horizonDays:days,essentialsCents}=state.profile||{};
  if(!days || !keys.every(k=>money(split?.[k])) ||
     keys.reduce((n,k)=>n+split[k],0)!==essentialsCents || Math.ceil(essentialsCents*count/days)!==total)
    return {gasCents:null,groceriesCents:null,otherCents:null};
  const parts=Object.fromEntries(keys.map(k=>[k,Math.floor(split[k]*count/days)]));
  const remaining=total-Object.values(parts).reduce((a,b)=>a+b,0);
  keys.sort((a,b)=>(split[b]*count)%days-(split[a]*count)%days);
  for(const k of keys.slice(0,remaining))parts[k]++;
  return parts;
}

// This is a projection of checking, before optional transfers or extras.
// Nothing in it increases the available allowance, even on a modeled payday.
export function outlookData({state,plan:p,bank,waiting,bankError,ready},scenario='expected') {
  const f=p?.forecast;
  if(ready===false || waiting || bankError || !state?.planning?.confirmed || p?.status!=='ready' ||
     !bankAligned(p,bank,state.planning) || p.paydayReview || f?.confirmPayday || bank?.payday?.newIds?.length ||
     p.issues?.length || p.creditHoldReasons?.length || !money(p.safeToSpendCents) ||
     !Array.isArray(f?.days) || !f.days.length || !Number.isSafeInteger(f.openingCents) || !money(f.cushionCents) ||
     !f.nextPayday || f.nextPayday<f.days[0].date || !Object.hasOwn(modes,scenario))return null;
  const {openingCents,cushionCents}=f;
  const pay=initialPay(p,f);
  if(pay.early)return null;
  const {result}=forecastScenario(f,pay,{scenario});
  const series=result.series.map(row=>({...row,marginCents:row.closingCents-cushionCents}));
  const today=series[0].date;
  const deposits=series.filter(d=>d.payCents>0);
  const low=series.reduce((a,b)=>a.lowCents<=b.lowCents?a:b);
  const breach=series.find(d=>d.lowCents<cushionCents);
  const reliefDate=breach?series.find(d=>d.date>=breach.date && d.marginCents>=0)?.date:null;
  // On payday, bills may clear before the check. A return to the cushion
  // starts at that day's close only if every later daily low also holds.
  const lastDip=series.findLastIndex(d=>d.lowCents<cushionCents);
  const stableDate=lastDip<0?today:series[lastDip].marginCents>=0?series[lastDip].date:null;
  const opening={date:today,closingCents:openingCents,marginCents:openingCents-cushionCents};
  const points=[opening,...[30,60,90].map(n=>series[n-1]).filter(Boolean)];
  // The no-pay view still tests the original payday window. If the first
  // check is late, include all expenses through its delayed arrival.
  const end=scenario==='stress' && pay.amountCents ? deposits[0]?.date || series.at(-1).date : f.nextPayday;
  const period=series.filter(d=>d.date<=end);
  const totalCents=sum(period,'essentialsCents'), billsCents=sum(period,'billsCents');
  const gapCents=Math.max(0,totalCents+billsCents+cushionCents-openingCents);
  const coveredCents=Math.max(0,totalCents-gapCents);
  const essentials={through:period.at(-1).date,totalCents,billsCents,gapCents,coveredCents,
    ...splitCosts(state,period.length,totalCents)};
  return {today,openingCents,cushionCents,series,low,breach,reliefDate:reliefDate??null,stableDate,pay,deposits,essentials,points};
}

function plot({openingCents,cushionCents,series,low,points},scenario,{when,usd}) {
  const max=Math.max(cushionCents,openingCents,...series.map(d=>d.closingCents));
  const min=Math.min(cushionCents,low.lowCents);
  const x=i=>Math.round(7+i*316/series.length);
  const y=c=>max===min?54:Math.round(96-(c-min)/(max-min)*86);
  const id='ol-fill-'+scenario;
  const line='M7 '+y(openingCents)+series.map((d,i)=>' L'+x(i+1)+' '+y(d.lowCents)+(d.payCents?' V'+y(d.closingCents):'')).join('');
  const axis=points.map((d,i)=>'<span>'+(i?when(d.date):'Today')+'</span>').join('');
  return `<div class="ol-plot" role="img" aria-label="Checking starts at ${usd(openingCents)}, reaches a low of ${usd(low.lowCents)} on ${when(low.date)} and ends at ${usd(series.at(-1).closingCents)}.">
    <svg aria-hidden="true" viewBox="0 0 330 108" preserveAspectRatio="none">
      <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
        <stop stop-color="#72faff" stop-opacity=".43"/><stop offset="1" stop-color="#81bfff" stop-opacity=".02"/>
      </linearGradient></defs>
      <path d="${line} L323 108 H7 Z" fill="url(#${id})"/>
      <path d="M6 ${y(cushionCents)} H324" stroke="#ffd394" stroke-width="1.6" stroke-dasharray="4 4"/>
      <path d="${line}" stroke="#a4f8ff" fill="none" stroke-width="2.25" stroke-linejoin="round"/>
      <circle cx="${x(series.indexOf(low)+1)}" cy="${y(low.lowCents)}" r="4.5" fill="#ffc776" stroke="#203d9f" stroke-width="2"/>
    </svg>
    <div class="ol-axis">${axis}</div>
  </div>`;
}

const row=(label,value)=>`<div class="ol-row"><span>${label}</span><b>${value}</b></div>`;
const link='ol-link';
function compare(data,scenario,p,ui) {
  const {when,usd,nav,action}=ui;
  const {deposits,points,series,low,breach,pay,cushionCents,stableDate,reliefDate,essentials:e}=data;
  const last=when(series.at(-1).date), single=pay.cadence==='once';
  const first=deposits[0], noCheck=!pay.amountCents;
  const heading=!breach?'Your cushion holds':stableDate?'Recovery by '+when(stableDate):
    reliefDate?'A lift on '+when(reliefDate):'Below your cushion';
  const caption=!breach?'Checking stays at or above '+usd(cushionCents)+' through '+last+'.':
    stableDate?'Checking could dip below '+usd(cushionCents)+' on '+when(breach.date)+'. After that recovery, it stays at or above your cushion through '+last+'.':
    reliefDate?'At least one more dip below your cushion is possible through '+last+'.':
    'Checking could fall below '+usd(cushionCents)+' on '+when(breach.date)+' and stay below it through '+last+'.';
  const following=pay.manual?.followingDate;
  const basis=p.paycheckHold?'Your estimate is on hold. This forecast leaves out future pay.':
    first?(scenario==='stress'?'Late check':pay.manual?'Saved estimate':'Expected')+' · '+usd(first.payCents)+' on '+when(first.date)+
    (single?'. This is the only check included.'+
      (following && following<=series.at(-1).date?' There’s no estimate for '+when(following)+' or later paydays.':''):
      '. '+deposits.length+' estimated deposits through '+last+'.'):
    noCheck?'No income estimate yet. This shows what checking alone would cover.':
    scenario==='none'?'This test leaves out all future deposits.':'No projected deposit falls in these 90 days.';
  const income=action('coach',noCheck?'Add income estimate':'Review income',link,'data-tab="income"');
  const limit=when(e.through);
  return `<div class="ol-stack">
    <section class="ol-hero">
      <span class="ol-kicker">${deposits.length===0?'No deposits counted':single?'One estimated deposit':deposits.length+' estimated deposits'}</span>
      <h2>${heading}</h2><p>${caption}</p>
      ${plot(data,scenario,ui)}
      <div class="ol-key"><span>Checking</span><span>Cushion</span></div>
      <div class="ol-low"><span>Lowest point · ${when(low.date)}</span><strong>${usd(low.lowCents)}</strong></div>
    </section>
    <section class="ol-card ol-check">
      <h2>Income in this forecast</h2><p>${basis}</p>
      ${p.paycheckHold?'<p>'+ui.esc(p.paycheckHold)+'</p>'+nav('payday','Check deposits',link):income}
    </section>
    <section class="ol-card">
      <h2>Where you could be</h2>
      <p>Projected checking after bills and essentials, before extras or transfers.</p>
      ${points.map((d,i)=>row(i?'Day '+(i*30)+' · '+when(d.date):'Today · starting cash',usd(d.closingCents))).join('')}
      <p>Starting cash reflects pending debits in your plan. Bills come out before same-day pay.</p>
      ${nav('forecast','Explore the forecast',link)}
    </section></div>
    <div class="ol-stack">
    <section class="ol-card">
      <h2>Essentials through ${limit}</h2>
      <p>${e.gapCents?'Checking is '+usd(e.gapCents)+' short of covering bills, essentials and your cushion before new pay.':'Checking covers the planned bills, essentials and cushion for this period.'}</p>
      <div class="ol-track" aria-hidden="true"><i style="width:${e.totalCents?100*e.coveredCents/e.totalCents:0}%"></i></div>
      <div class="ol-total">${usd(e.coveredCents)} of ${usd(e.totalCents)} for essentials after bills and cushion</div>
      ${e.gasCents!==null?row('Gas budget',usd(e.gasCents))+row('Grocery budget',usd(e.groceriesCents))+(e.otherCents?row('Other essentials',usd(e.otherCents)):''):row('Planned essentials',usd(e.totalCents))}
      ${row('Bills &amp; debits',usd(e.billsCents))}
      ${p.actions?.some(a=>a.decision==='verify')?'<p>Some bills still need verification.</p>':''}
      <div class="ol-actions">${nav('bills','Review bills',link)}${action('coach','Edit essentials',link,'data-tab="essentials"')}</div>
    </section>
    <section class="ol-card ol-cap"><h2>Safe for extras today</h2><strong>${usd(p.safeToSpendCents)}</strong>
      <p>Through ${when(p.periodEnd)}. Expected pay won’t raise this limit until it posts and you review it.</p>
      ${nav('budget','View budget',link)}
    </section></div>`;
}

export function outlookPage(c,ui) {
  const data=outlookData(c);
  const {nav}=ui;
  const header=`<header class="ol-head"><h1>Breathing room</h1>${nav('budget','Budget',link)}</header>`;
  if(!data){
    const payday=c.plan?.paydayReview || c.plan?.forecast?.confirmPayday || c.bank?.payday?.newIds?.length;
    return header+`<section class="ol-card"><h2>Let’s check your plan first</h2><p>${payday?'Review your latest deposit so it only counts once.':'A current checking balance and a ready plan are needed for this forecast.'}</p>
      ${payday?nav('payday','Review payday',link):nav('details','Review your plan',link)}</section>`;
  }
  const names=data.deposits.length?Object.keys(modes):['expected'];
  const controls=names.length>1?`<div class="ol-toggle" role="group" aria-label="Test a paycheck scenario">${names.map(k=>
    `<button type="button" data-ol-test="${k}" aria-pressed="${k==='expected'}">${modes[k]}</button>`).join('')}</div>`:'';
  return header+controls+`<div aria-live="polite">${names.map(k=>
    `<div class="ol-grid" data-ol-results="${k}" ${k==='expected'?'':'hidden'}>${compare(k==='expected'?data:outlookData(c,k),k,c.plan,ui)}</div>`).join('')}</div>`;
}

export function wireOutlook(root) {
  const modes=root.querySelectorAll('[data-ol-test]');
  for(const b of modes)b.onclick=()=>{
    for(const item of modes)item.setAttribute('aria-pressed',String(item===b));
    for(const panel of root.querySelectorAll('[data-ol-results]'))panel.hidden=panel.dataset.olResults!==b.dataset.olTest;
  };
}
