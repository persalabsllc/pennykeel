import {assumptions, simulate} from './projection.mjs';

const cadenceNames = {
  once: 'Next check only', weekly: 'Every week', biweekly: 'Every two weeks',
  semimonthly: 'Twice a month (est.)', monthly: 'Monthly'
};
const scenarios = {expected:'Expected', stress:'Late & smaller', missed:'Missed check', none:'No income'};
const compact = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:1});
const amount = value => (value/100).toFixed(2);
const simulations = new WeakMap();
export const captureForecast = root => simulations.get(root)?.capture() ?? null;
export function restoreForecast(root,data) {
  if(data) simulations.get(root)?.restore(data);
}
// Carry a local what-if from Penney into the active calendar only.
export function applyPurchase(root,{amount,date,scenario,testPay,testPayDate}={}) {
  return simulations.get(root)?.applyPurchase(amount,date,scenario,testPay,testPayDate) ?? false;
}

// Keep goal dollars unavailable for a discretionary purchase. Only the
// hypothetical ledger changes, never the bank reading or ordinary outlook.
export function purchaseCalendar(plan,calendar=plan.forecast) {
  const reserved=plan.goalFunding?.protectedCents;
  if(!calendar || calendar.goalReserveCents || plan.previewOnly || plan.status!=='ready' ||
    !Number.isSafeInteger(reserved) || reserved<=0) return calendar;
  return {...calendar,openingCents:calendar.openingCents-reserved,goalReserveCents:reserved};
}

// A saved check is only a starting point for the what-if calculator. Its
// following payday defines the preview window, never another deposit.
export function initialPay(plan,calendar) {
  const history=assumptions(calendar);
  const early=!!plan.paydayReview || history.early;
  const manual=plan.paycheck?.source==='manual' ? plan.paycheck : null;
  if(!early && !calendar.incomeHold && !plan.paycheckHold && !plan.previewOnly && plan.status==='ready' &&
      manual && manual.date===calendar.nextPayday)
    return {amountCents:manual.incomeCents,cadence:'once',manual};
  if(early || calendar.incomeHold || plan.paycheckHold || calendar.manualPay || manual)
    return {amountCents:0,cadence:'once',early};
  return history;
}

// Both the compact budget graph and the detailed forecast respect the
// user's lower estimate without applying the stress reduction twice.
export function forecastScenario(calendar,pay,{scenario,amountCents=pay.amountCents,cadence=pay.cadence,purchaseCents=0,purchaseDate,testPayDate}) {
  if(calendar.incomeHold || calendar.confirmPayday || pay.early)
    return {result:simulate(calendar,{amountCents:0,cadence:'once',scenario:'none',purchaseCents,purchaseDate}),useLow:false};
  // A total expected by a date replaces all projected checks for this test.
  // Count it once at the end of that day. A saved low estimate belongs to a
  // different paycheck and cannot be used for this total's stress scenario.
  if(testPayDate!==undefined) {
    if(!calendar.days.some(d=>d.date===testPayDate)) throw new RangeError('Choose an income date within the forecast.');
    return {result:simulate({...calendar,nextPayday:testPayDate},
      {amountCents,cadence:'once',purchaseCents,purchaseDate,scenario}),useLow:false};
  }
  const saved=pay.manual;
  const useLow=scenario==='stress' && saved && cadence==='once' &&
    amountCents===saved.incomeCents && saved.stressIncomeCents<Math.floor(amountCents*3/4);
  const result=useLow ? simulate({...calendar,nextPayday:saved.stressDate},
    {amountCents:saved.stressIncomeCents,purchaseCents,purchaseDate,cadence:'once'}) :
    simulate(calendar,{amountCents,purchaseCents,purchaseDate,cadence,scenario});
  return {result,useLow};
}

// A monthly range does not tell us which day a particular check will land.
// Use the same explanation in Budget and the daily cash forecast.
export function missingCheckReason(calendar) {
  if(calendar.manualPay) return 'Your plan uses individual checks instead of repeating past pay.';
  if(calendar.pattern?.nextDate && calendar.pattern.nextDate!==calendar.nextPayday)
    return 'Your saved payday differs from the date suggested by past deposits.';
  return 'There’s no reliable amount for this payday yet.';
}

function payBasis(plan,calendar,pay,usd) {
  if(calendar.confirmPayday && !calendar.manualPay)
    return 'New payroll detected. Confirm the date of your next check in Payday manager.';
  if(pay.early) return 'Payroll may have arrived early. Check your next payday in Payday manager before including another deposit.';
  if(plan.paycheckHold) return plan.paycheckHold;
  if(calendar.incomeHold) return 'Review the possible deposit in Payday manager before counting another check.';
  if(pay.manual) return 'Starts with your saved take-home estimate for one check. No later deposits are assumed.';
  const pattern=calendar.pattern;
  if(!pay.amountCents || !pattern) return missingCheckReason(calendar)+' Enter an amount to test this check.';
  return 'Based on '+pattern.count+' posted checks. Median '+usd(pattern.amountCents)+
    (pattern.lowCents!==pattern.highCents?' ('+usd(pattern.lowCents)+'–'+usd(pattern.highCents)+')':'')+'.';
}

// Use the same projection on both screens. Scenario inputs belong to this
// view only. They are never serialized into the user's plan or into storage.
export function forecastPage(plan,{intro,action,nav,section,note,entries,when,usd,esc}) {
  const title=intro('90-day forecast',action('sync',plan?.source==='live'?'Check now':'Refresh bank data','smallbtn secondary') + action('settings','Plan settings'));
  const preview=!!plan?.previewOnly || !plan?.forecast;
  const f=preview?plan?.previewForecast:plan.forecast;
  if(!f) {
    const reason=plan?.issues?.[0] || plan?.creditHoldReasons?.[0] || 'Confirm your checking account, next payday and budget first.';
    return title+section('Forecast on hold',note(reason)+nav('plan','Review your plan →')+(plan?.source ? '<div>'+nav('payday','Open payday manager →')+'</div>':''));
  }
  const pay=initialPay(plan,f);
  const extras=preview?0:plan.savingsCents+plan.investingCents+plan.debtCents;
  const goals=purchaseCalendar(plan,f).goalReserveCents??0;
  const stamp=value=>esc(when(value,{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}));
  const notice=preview?`<p class="fc-caption fc-warning" role="status"><strong>What-if preview</strong> · Saved balance as of ${stamp(plan.observedAt)}.
    Bank activity as of ${stamp(plan.providerUpdatedAt || plan.transactionsSyncedAt)}.
    Recent changes may be missing. Spending guidance will return when your plan is current.</p>`:'';
  const basis=payBasis(plan,f,pay,usd);
  const tabs=Object.entries(scenarios).map(([key,label])=>
    '<button type="button" data-scenario="'+key+'" aria-pressed="'+(key===(pay.amountCents?'expected':'none'))+'">'+label+'</button>').join('');
  return title+`<div class="fc" data-forecast>
    <div class="fc-main stack">
      <section class="panel">
        ${notice}
        <div class="fc-tabs" role="group" aria-label="Income scenarios">${tabs}</div>
        <p class="fc-caption" data-caption></p>
        <div class="fc-summary" aria-live="polite" aria-atomic="true" data-summary></div>
        <div data-plot></div>
        <div class="fc-key"><span>Checking</span><span>Cushion ${usd(f.cushionCents)}</span></div>
        <div class="fc-day">
          <label for="fc-date">Inspect a day</label>
          <output for="fc-date" data-date></output>
          <input id="fc-date" aria-label="Day in forecast" type="range" min="0" max="${f.days.length-1}" step="1" value="0">
          <div data-detail></div>
        </div>
      </section>
    </div>
    <div class="stack fc-inputs">
      <section class="panel">
        <h2>${preview?'Test a purchase':'Can I spend it?'}</h2>
        <div class="form"><label>Purchase amount ($)
          <input type="number" inputmode="decimal" data-purchase min="0" max="1000000000" step=".01" placeholder="0.00">
        </label>
        <label>Purchase date
          <input type="date" data-purchase-date required min="${f.days[0].date}" max="${f.days.at(-1).date}" value="${f.days[0].date}">
        </label>
        ${goals?'<p class="fc-foot">Purchase tests keep '+usd(goals)+' protected for your goals.</p>':''}
        ${extras?'<label class="check"><input data-include type="checkbox"> '+(goals?
          'Test all '+usd(extras)+' in planned set-asides, including protected goals':
          'Also test '+usd(extras)+' in planned set-asides today')+'</label>':''}
        </div>
        <p class="fc-check" data-check aria-live="polite"></p>
        ${preview?'':`<div class="fc-foot">Your funded allowance through ${when(plan.periodEnd)} is ${usd(plan.safeToSpendCents)}. Simulated pay can’t increase it.</div>`}
      </section>
      <section class="panel">
        <h2 data-pay-title>Paycheck estimate</h2>
        <p class="fc-caption" data-pay-basis>${esc(basis)}</p>
        <div class="form">
          <label><span data-pay-label>Take-home pay ($)</span><input type="number" inputmode="decimal" data-pay min="0" max="1000000000" step=".01" value="${pay.amountCents?amount(pay.amountCents):''}" placeholder="0.00"><span class="fc-warning" data-pay-error role="alert"></span></label>
          <label data-pay-repeat>Pay frequency<select data-frequency>${entries(cadenceNames,pay.cadence)}</select></label>
          <label data-pay-by hidden>Expected by
            <input type="date" data-pay-date disabled required min="${f.days[0].date}" max="${f.days.at(-1).date}">
          </label>
        </div>
        <div class="value-line" data-planned-payday><span>Next payday</span><strong>${when(f.nextPayday)}</strong></div>
        <button class="quiet" type="button" data-reset>Reset simulation</button>
        <p class="fc-foot">Edits here only change this simulation. Save a single check in Income to use it across your plan.</p>
        ${!preview && plan.status==='ready' && !pay.early && !pay.manual && !plan.paycheckHold &&
          !plan.paydayReview && !plan.creditHoldReasons?.length && f.nextPayday>=f.days[0].date && f.nextPayday<f.days.at(-1).date ?
          action('coach','Review & save paycheck','quiet','data-tab="income" data-use-forecast hidden'):''}
        ${nav('payday','Review pay history and next payday →')}
      </section>
    </div>
    <details class="panel fc-notes">
      <summary>What the forecast includes</summary>
      <p>Starting cash of ${usd(f.openingCents)} reflects pending debits and collection payments. We reserve outstanding checks and overdue bills immediately, then subtract scheduled bills and daily living costs before adding that day’s estimated pay.</p>
      <p>Only bills on this checking account are included. One-time bills appear once. Monthly bills repeat at their recorded amounts. Verify variable bills and any changes in pay. Pay dates follow the calendar without holiday adjustments.</p>
      <p>The test purchase comes out once on the date you choose, before any deposit that day. Other optional spending is excluded.${preview?'':' You can also test suggested set-asides today.'} No money moves.</p>
    </details>
  </div>`;
}

function chart(result,cushion,when,usd) {
  const {series,low}=result;
  const top=Math.max(cushion,...series.map(d=>d.closingCents));
  const bottom=Math.min(cushion,low.lowCents,0);
  const y=v=>10+168*(top-v)/Math.max(1,top-bottom);
  const x=i=>2+596*i/(series.length-1);
  const points=series.map((d,i)=>x(i)+','+y(d.lowCents)+' '+x(i)+','+y(d.closingCents)).join(' ');
  const guide=y(cushion);
  const color=low.lowCents<cushion?'var(--orange)':'var(--green)';
  return `<div class="fc-plot" role="img" aria-label="Checking from ${when(series[0].date)} to ${when(series.at(-1).date)}. Low of ${usd(low.lowCents)} on ${when(low.date)}.">
    <div class="fc-scale">${[top,Math.round((top+bottom)/2),bottom].map(v=>'<span>'+compact.format(v/100)+'</span>').join('')}</div>
    <div class="fc-area">
      <svg viewBox="0 0 600 188" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="pk-wash" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#0067ef" stop-opacity=".25"/><stop offset="1" stop-color="#6852ff" stop-opacity=".01"/></linearGradient></defs>
        <path d="M2,10H598 M2,94H598 M2,178H598" stroke="var(--line)" stroke-width="1"/>
        <polygon points="2,178 ${points} 598,178" fill="url(#pk-wash)"/>
        <path d="M2,${guide}H598" stroke="var(--orange)" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>
        <polyline points="${points}" stroke="var(--green)" fill="none" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      </svg>
      <i data-guide></i><i class="fc-bottom" style="left:${x(series.indexOf(low))/6}%;top:${y(low.lowCents)/1.88}%;background:${color}"></i>
      <div class="fc-axis">${[0,Math.floor(series.length/2),series.length-1].map(i=>'<span>'+when(series[i].date)+'</span>').join('')}</div>
    </div>
  </div>`;
}

export function wireForecast(root,plan,{usd,when,line,esc}) {
  const preview=!!plan.previewOnly || !plan.forecast;
  const f=preview?plan.previewForecast:plan.forecast;
  if(!f) return;
  const original=initialPay(plan,f);
  const payKey=JSON.stringify([f.nextPayday,!!f.manualPay,!!original.early,!!plan.paycheckHold,original.manual?.incomeCents]);
  const q=sel=>root.querySelector(sel), pay=q('[data-pay]'), frequency=q('[data-frequency]'),
    payDate=q('[data-pay-date]'),
    purchase=q('[data-purchase]'), purchaseDate=q('[data-purchase-date]'), include=q('[data-include]'),
    slider=q('#fc-date'), buttons=root.querySelectorAll('[data-scenario]');
  const today=f.days[0].date;
  const holdPay=!!(original.early || plan.paycheckHold || f.incomeHold);
  pay.disabled=holdPay;
  const incomeKey=JSON.stringify([today,f.openingCents,preview,plan.observedAt,plan.transactionsSyncedAt]);
  function setIncomeDate(date) {
    const total=date!==undefined;
    payDate.value=date??'';
    q('[data-pay-by]').hidden=payDate.disabled=!total;
    q('[data-pay-repeat]').hidden=q('[data-planned-payday]').hidden=total;
    frequency.disabled=total || holdPay;
    q('[data-pay-title]').textContent=total?'Income estimate':'Paycheck estimate';
    q('[data-pay-label]').textContent=total?'Total take-home income ($)':'Take-home pay ($)';
    q('[data-pay-basis]').textContent=total?
      'This test replaces all projected pay with one total. Earlier deposits could change the daily balances. Reset to use your usual pay schedule.':
      payBasis(plan,f,original,usd);
  }
  setIncomeDate();
  purchaseDate.value=today;
  const extras=preview?0:plan.savingsCents+plan.investingCents+plan.debtCents;
  let scenario=original.amountCents?'expected':'none', previousScenario='expected', result=null;
  let goals=0, otherSetAsides=0;
  function inspect() {
    if(!result) return;
    const i=Number(slider.value), d=result.series[i];
    q('[data-date]').textContent=when(d.date,{weekday:'short',month:'short',day:'numeric'});
    slider.setAttribute('aria-valuetext',when(d.date)+' · '+usd(d.closingCents)+' closing');
    q('[data-guide]').style.left=(2+596*i/(result.series.length-1))/6+'%';
    q('[data-detail]').innerHTML=
      line(i?'Previous close':'Starting cash',usd(i?result.series[i-1].closingCents:f.openingCents))+
      (!i && goals?line('Protected for goals','−'+usd(goals)):'')+
      (!i && otherSetAsides?line(goals?'Other planned set-asides':'Planned set-asides','−'+usd(otherSetAsides)):'')+
      d.bills.map(b=>line(b.label+' · '+b.kind,'−'+usd(b.amountCents))).join('')+
      line('Living expenses','−'+usd(d.essentialsCents))+
      (d.purchaseCents?line('Test purchase','−'+usd(d.purchaseCents)):'')+
      (d.payCents?line('Before payroll',usd(d.lowCents))+line(payDate.disabled?'Estimated pay':'Total estimated income','+'+usd(d.payCents)):'')+
      line('Projected close',usd(d.closingCents));
  }
  function update() {
    const amountCents=Math.round(Number(pay.value)*100), purchaseCents=Math.round(Number(purchase.value)*100);
    const index=f.days.findIndex(day=>day.date===purchaseDate.value);
    const invalidDate=purchaseCents>0 && index<0;
    const testPayDate=payDate.disabled?undefined:payDate.value;
    const invalidIncomeDate=testPayDate!==undefined && !f.days.some(d=>d.date===testPayDate);
    const invalid=!pay.validity.valid||!purchase.validity.valid||invalidDate||invalidIncomeDate;
    const save=q('[data-use-forecast]');
    if(save) {
      save.hidden=invalid || !edited.pay || amountCents<=0 || amountCents>1e10 || !!testPayDate ||
        frequency.disabled || frequency.value!=='once' || scenario!=='expected';
      save.dataset.estimate=save.hidden?'':String(amountCents);
    }
    if(!amountCents && scenario!=='none') {
      previousScenario=scenario;
      scenario='none';
    }
    const rangeHint='Enter $0 to $1 billion with up to two decimal places, or leave blank.';
    q('[data-pay-error]').textContent=pay.validity.valid?'':rangeHint;
    for(const button of buttons) {
      button.setAttribute('aria-pressed',String(button.dataset.scenario===scenario));
      button.disabled=!amountCents && button.dataset.scenario!=='none';
    }
    q('.fc-day').hidden=q('.fc-key').hidden=invalid;
    if(invalid) {
      result=null;
      q('[data-caption]').textContent='';
      q('[data-summary]').textContent=invalidDate?'Check the purchase date to see the forecast.':
        invalidIncomeDate?'Check the income date to see the forecast.':'Check the amounts to see the forecast.';
      q('[data-plot]').replaceChildren();
      q('[data-check]').classList.add('fc-warning');
      q('[data-check]').textContent=invalidDate?'Choose a purchase date from '+when(today)+' through '+when(f.days.at(-1).date)+'.':
        invalidIncomeDate?'Choose an income date from '+when(today)+' through '+when(f.days.at(-1).date)+'.':
        purchase.validity.valid?'Check your take-home pay below.':rangeHint;
      return;
    }
    const calendar=purchaseCents || include?.checked ? purchaseCalendar(plan,f) : f;
    goals=calendar.goalReserveCents??0;
    otherSetAsides=include?.checked?Math.max(0,extras-goals):0;
    const run=forecastScenario({...calendar,openingCents:calendar.openingCents-otherSetAsides},original,{
      scenario,amountCents,purchaseCents,purchaseDate:purchaseCents?purchaseDate.value:undefined,cadence:frequency.value,testPayDate
    });
    const {useLow}=run;
    result=run.result;
    const {low,breach,headroomCents,closingCents,series}=result;
    const first=series.find(d=>d.payCents);
    const next=first?'Next deposit of '+usd(first.payCents)+' on '+when(first.date)+'.':'No deposit in these 90 days.';
    const summary=testPayDate && scenario!=='none' ?
      (scenario==='missed'?'Skipping the entire income estimate. No other deposits counted.':
        (scenario==='stress'?'Testing the total '+f.delayDays+' days late and 25% smaller. ':'')+
        (first?'Counting '+usd(first.payCents)+' once on '+when(first.date)+', after expenses. No other deposits counted.':next)):
      ({
      expected:'Using your estimated deposits. ',stress:useLow?'Testing your low estimate '+f.delayDays+' days late. ':
        'Next check arrives '+f.delayDays+' days late and 25% smaller. ',
      missed:'Skip the next check only. ',none:'No future deposits counted. '
    })[scenario]+(scenario==='none'?(amountCents?'':'Enter take-home pay to compare scenarios.'):next);
    q('[data-caption]').textContent=summary+
      (purchaseCents?' Testing '+usd(purchaseCents)+' on '+when(purchaseDate.value)+'.':'')+
      (goals?' Keeping '+usd(goals)+' for goals.':'');
    const warning=breach?'First below your cushion on '+when(breach.date)+'. Largest gap '+usd(-headroomCents)+'.':
      headroomCents===0?'Reaches your cushion exactly.':usd(headroomCents)+' above your cushion at the low point.';
    q('[data-summary]').innerHTML=`<div><span>Lowest balance · ${when(low.date)}</span><b>${usd(low.lowCents)}</b></div>
      <div><span>Ending · ${when(series.at(-1).date)}</span><b>${usd(closingCents)}</b></div>
      <p class="${breach?'fc-warning':''}">${esc(warning)}</p>`;
    const afterPayday=purchaseCents>0 && purchaseDate.value>plan.periodEnd;
    const remaining=plan.safeToSpendCents-purchaseCents;
    const check=q('[data-check]');
    check.classList.toggle('fc-warning',preview||!!breach||(!afterPayday && remaining<0)||holdPay);
    check.textContent=preview?'What-if only. Spending guidance is on hold until your plan is current.':
      holdPay?'Spending is on hold. Review your next payday in Payday manager.':
      purchaseCents && breach?.date<purchaseDate.value?
        'Checking dips below your cushion on '+when(breach.date)+', even before the '+when(purchaseDate.value)+' purchase.':
      breach?'This scenario falls below your cushion on '+when(breach.date)+'.':
      afterPayday?'With this purchase, the forecast stays at or above your cushion through '+when(series.at(-1).date)+'. Check again when the deposits post.':
      remaining<0?'This is '+usd(-remaining)+' over your current allowance.':
      purchaseCents?'Fits this scenario. '+usd(Math.min(remaining,headroomCents))+' left within both limits.':
      usd(Math.min(remaining,headroomCents))+' fits both your allowance and this forecast.';
    q('[data-plot]').innerHTML=chart(result,f.cushionCents,when,usd);
    slider.value=purchaseCents?index:series.indexOf(low);
    inspect();
  }
  // A background update replaces the DOM. Carry over only user edits so
  // untouched estimates still follow new posted pay and the latest plan.
  let edited={};
  simulations.set(root,{
    applyPurchase(cents,date,mode,testPay,testPayDate) {
      if(preview || holdPay || plan.status!=='ready' || !Number.isSafeInteger(cents) ||
          cents<0 || (cents===0 && !testPayDate) || cents>1e11 || !f.days.some(d=>d.date===date) ||
          (mode!==undefined && !Object.hasOwn(scenarios,mode))) return false;
      if(testPay!==undefined && (plan.paycheckHold || original.early || !Number.isSafeInteger(testPay) ||
        testPay<=0 || testPay>1e11)) return false;
      if(testPayDate!==undefined && (!testPay || !f.days.some(d=>d.date===testPayDate))) return false;
      const estimate=testPay??original.amountCents;
      setIncomeDate(testPayDate);
      pay.value=estimate?amount(estimate):'';
      frequency.value=testPay?'once':original.cadence;
      purchase.value=amount(cents);
      purchaseDate.value=date;
      if(include) include.checked=false;
      scenario=mode??(estimate?'expected':'none');
      previousScenario=scenario==='none'?'expected':scenario;
      edited={purchase:purchase.value,purchaseDate:date,scenario:mode!==undefined};
      if(testPay) Object.assign(edited,{pay:pay.value,frequency:'once'});
      if(testPayDate) Object.assign(edited,{testPayDate,incomeKey});
      update();
      return true;
    },
    capture() {
      if(!Object.keys(edited).length) return null;
      return {...edited,payKey,include:include?.checked?extras:0,
        scenario:edited.scenario||edited.pay!==undefined?scenario:undefined,previousScenario};
    },
    restore(data) {
      // A new estimate, payday or hold invalidates the previous pay edits.
      if(data.payKey!==payKey || data.testPayDate!==undefined && data.incomeKey!==incomeKey)
        data={purchase:data.purchase,purchaseDate:data.purchaseDate,include:data.include,day:data.day,previousScenario:'expected'};
      edited={...data};
      setIncomeDate(data.testPayDate);
      purchase.value=data.purchase??'';
      purchaseDate.value=data.purchaseDate??today;
      if(include) include.checked=!!extras && extras===data.include;
      if(data.frequency!==undefined) frequency.value=data.frequency;
      if(data.pay!==undefined) pay.value=data.pay;
      if(data.scenario) scenario=data.scenario;
      previousScenario=data.previousScenario;
      update();
      const i=result?.series.findIndex(d=>d.date===data.day);
      if(i>=0) {slider.value=i;inspect();}
    }
  });
  for(const button of buttons) button.onclick=()=>{
    edited.scenario=true;
    scenario=button.dataset.scenario;
    previousScenario=scenario==='none'?'expected':scenario;
    update();
  };
  pay.oninput=()=>{
    edited.pay=pay.value;
    if(frequency.value!==original.cadence) edited.frequency=frequency.value;
    if(scenario==='none' && Number(pay.value)>0) scenario=previousScenario;
    update();
  };
  frequency.onchange=()=>{edited.frequency=frequency.value;update();};
  payDate.oninput=()=>{edited.testPayDate=payDate.value;update();};
  purchase.oninput=purchaseDate.oninput=()=>{
    edited.purchase=purchase.value;
    edited.purchaseDate=purchaseDate.value;
    delete edited.day;
    update();
  };
  if(include) include.onchange=()=>{edited.include=true;update();};
  slider.oninput=()=>{edited.day=result?.series[slider.value]?.date;inspect();};
  q('[data-plot]').onclick=e=>{
    const area=e.target.closest('.fc-area');
    if(!area||!result) return;
    const rect=area.getBoundingClientRect();
    slider.value=Math.round((e.clientX-rect.left)/rect.width*(result.series.length-1));
    slider.oninput();
  };
  q('[data-reset]').onclick=()=>{
    setIncomeDate();
    pay.value=original.amountCents?amount(original.amountCents):'';
    frequency.value=original.cadence;
    purchase.value='';
    purchaseDate.value=today;
    if(include) include.checked=false;
    previousScenario='expected';
    scenario=original.amountCents?'expected':'none';
    edited={};
    update();
  };
  update();
}
