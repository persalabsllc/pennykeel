import {transactionTiming} from './bank-refresh.mjs';

// The same tab bar stays in reach while secondary tools have stable deep links.
const paths = {
  plan:'M3 10 12 2.5 21 10v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1Z',
  bills:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21ZM9 8h6m-6 4h5',
  budget:'M10 3a9 9 0 1 0 11 11H10Zm4-1v8h8a9 9 0 0 0-8-8Z',
  more:'M5 10.8a1.2 1.2 0 1 0 .01 0m7 0a1.2 1.2 0 1 0 .01 0m7 0a1.2 1.2 0 1 0 .01 0',
  bank:'m2 9 10-6 10 6H2Zm3 3v6m5-6v6m4-6v6m5-6v6M2 21h20',
  card:'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM2 10h20M5 15h4',
  user:'M16 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0Z',
  review:'M20 12a8 8 0 1 1-2-5M8 11l4 4 9-10',
  lock:'M5 10h14v11H5Zm3 0V7a4 4 0 1 1 8 0v3m-4 4v3',
  calendar:'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2Zm3-3v5m8-5v5M3 11h18m-13 5h4',
  trend:'M4 4v16h17M7 14l4-5 4 3 6-8',
  target:'M21 12a9 9 0 1 1-9-9m5 9a5 5 0 1 1-5-5m0 5 9-9m-4 0v4h4',
  list:'M8 6h13M8 12h13M8 18h13M3 6h.2M3 12h.2M3 18h.2',
  payment:'M4 7h15l-4-4m4 14H4l4 4',
  settings:'M4 7h7m5 0h4M4 17h3m5 0h8M11 5h5v4h-5Zm-4 10h5v4H7Z',
  arrow:'M12 20V4m-7 7 7-7 7 7',next:'m9 6 6 6-6 6',check:'M4 12l5 5 11-11',
  sparkle:'M10 4q0 8-8 9 8 1 8 9 1-8 9-9-8-1-9-9Zm9-2v6m-3-3h6',
  refresh:'M3 5v6h6M3 11a9 9 0 1 1 2.5 7',
  signout:'M9 4H4v16h5m6-13 5 5-5 5m-6-5h11',
};
export const icon=(key,size=22)=>`<svg class="pk-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
export const orb=`<span class="pk-orb" aria-hidden="true"><svg width="62%" height="62%" viewBox="0 0 26 26" fill="white"><path d="M10.5 3Q12 12 21 13.5Q12 15 10.5 24Q9 15 0 13.5Q9 12 10.5 3ZM20 0Q21 5 26 6Q21 7 20 12Q19 7 14 6Q19 5 20 0Z"/></svg></span>`;
export const logo=`<span class="pk-logo" aria-hidden="true"><svg width="29" height="29" viewBox="0 0 32 32" fill="white"><path d="M15 3Q13 13 4 20H15Z"/><path d="M17 8Q20 16 27 20H17Z" opacity=".81"/><path d="M3 22H29L24 26H8Z"/></svg></span>`;
export function dock(view,views) {
  const active=({activity:'budget',details:'budget',spending:'budget',forecast:'budget',payday:'budget',roadmap:'budget',outlook:'budget',
    autopay:'bills',pilot:'more',accounts:'more',credit:'more',collections:'more',monitor:'more',privacy:'more'})[view]||view;
  return `<nav class="pk-tabs" aria-label="Planner views">${['plan','bills','penney','budget','more'].map(k=>
    `<button type="button" data-action="nav" data-view="${k}" ${active===k?'aria-current="page"':''}>
      ${k==='penney'?orb:icon(k,23)}<span>${views[k]}</span></button>`).join('')}</nav>`;
}

// Decorative only. No plotted shapes on the cash card represent financial data.
export const sunset=`<svg class="pk-sunset" viewBox="0 0 400 200" preserveAspectRatio="xMaxYMid slice" aria-hidden="true">
<defs>
 <linearGradient id="pksea" x1="0" x2="1" y1="0" y2="0.6"><stop stop-color="#2056df"/><stop offset=".57" stop-color="#3489ff"/><stop offset="1" stop-color="#66efff"/></linearGradient>
 <linearGradient id="pkwave" x1="0" x2=".9" y1=".45" y2=".8"><stop stop-color="#3230ac"/><stop offset="1" stop-color="#2067e7"/></linearGradient>
 <radialGradient id="pkglow"><stop stop-color="#efffff"/><stop offset=".46" stop-color="#d6faff" stop-opacity=".55"/><stop offset="1" stop-color="#6cddff" stop-opacity="0"/></radialGradient>
</defs>
<circle cx="342" cy="78" r="86" fill="url(#pkglow)"/><circle cx="342" cy="78" r="31" fill="#d6fcff"/>
<path fill="#d0fcff" opacity=".35" d="M226 123Q318 78 354 87T440 61V203H226Z"/>
<path fill="#619eff" opacity=".8" d="M155 158Q245 82 341 98T429 59V204H144Z"/>
<path d="M152 143C259 155 287 104 344 109Q395 116 429 87V204H147Z" fill="url(#pksea)"/>
<path d="M139 112C251 183 329 102 428 140V206H0V100Z" fill="#4074ed" opacity=".55"/>
<path d="M253 144h52m12-22h33m-7 5h29m-80 22h28m34-31h11" fill="none" stroke="#c0f6ff" opacity=".7" stroke-width="1.6" stroke-linecap="round"/>
<path d="M0 99C68 79 153 192 254 163Q347 136 414 148V203H0Z" fill="url(#pkwave)" opacity=".72"/>
<path d="M-6 141Q60 117 154 147T308 173T429 140V203H-6Z" fill="#1a3696" opacity=".5"/>
<path d="M-4 143Q60 117 154 147T308 173T429 140M150 109Q248 174 351 104" fill="none" stroke="#a0faff" opacity=".36"/>
<g transform="translate(259 57)"><path d="M25 4V67H-3Q18 46 25 4Z" fill="#fff"/><path d="M29 19Q32 47 54 67H29Z" fill="#bcf2ff"/><path d="M-9 70H61L50 78H2Z" fill="#e8fdff"/><path fill="#ffc590" d="M25 2v9L8 7Z"/></g>
<path d="M242 43q7 0 10 5 3-6 10-7m-40 15q4-1 8 3 2-5 7-6" stroke="#e8fcff" opacity=".9" fill="none" stroke-width="1.7" stroke-linecap="round"/></svg>`;

const chip=(type,color)=>`<span class="pk-tile pk-${color}">${icon(type,20)}</span>`;
const shortcuts=[
  ['credit','card','blue','Credit','Score &amp; collections'],
  ['roadmap','target','purple','Goals &amp; savings','Track your progress'],
  ['outlook','trend','teal','Breathing room','30, 60 &amp; 90 days'],
  ['details','list','amber','Full cash plan','Bills &amp; reserves']
].map(([to,shape,tone,label,note])=>`
  <button type="button" data-action="nav" data-view="${to}" aria-labelledby="pk-go-${to}" aria-describedby="pk-note-${to}">
    ${chip(shape,tone)}<span id="pk-go-${to}">${label}</span><small id="pk-note-${to}">${note}</small>
  </button>`).join('');

function row({to,action='nav',attrs='',shape,tone='blue',label,note='',value=''}) {
  return `<button type="button" class="pk-row" data-action="${action}" ${to?'data-view="'+to+'"':''} ${attrs}>
    ${chip(shape,tone)}<span class="pk-rowtext"><b>${label}</b>${note?'<small>'+note+'</small>':''}</span>${value?'<b class="pk-rowvalue">'+value+'</b>':''}${icon('next',16)}</button>`;
}
export function morePage(state,ui) {
  const {esc}=ui;
  const mode=state.analyst?.mode;
  const sample=ui.demo;
  const group=(heading,items)=>`<section><h2>${heading}</h2><div class="pk-group">${items.filter(Boolean).map(row).join('')}</div></section>`;
  const fold=(heading,items)=>`<details class="pk-fold"><summary>${heading}${icon('next',16)}</summary><div class="pk-group">${items.map(row).join('')}</div></details>`;
  return `<div class="pk-more"><h1>More</h1><div class="pk-more-grid"><div>${group('Money',[
    {to:'payday',shape:'calendar',tone:'teal',label:'Payday manager',note:'Expected pay, deposits and history'},
    {to:'credit',shape:'card',tone:'blue',label:'Credit',note:'Score, collections and payoff plan'},
    {to:'roadmap',shape:'target',tone:'purple',label:'Goals &amp; savings',note:'Plan a purchase or build your reserves'},
    {to:'activity',shape:'list',label:'Transactions',note:'Search bank activity'},
    {to:'spending',shape:'budget',tone:'amber',label:'Spending',note:'Categories and subscriptions'}
  ])}${fold('Cash plan & forecasts',[
    {to:'outlook',shape:'trend',tone:'blue',label:'Breathing room',note:'Compare the next 30, 60 and 90 days'},
    {to:'forecast',shape:'trend',tone:'purple',label:'90-day forecast'},
    {to:'details',shape:'bills',label:'Full cash plan',note:'Reserves, savings and debt'}
  ])}</div><div>${group('Preferences',[
    mode&&{to:'privacy',shape:'lock',tone:'purple',label:'AI privacy',note:esc({remember:'Allow when I ask',ask:'Ask each time',off:'Off'}[mode])},
    state.planning?.confirmed&&{action:'coach',attrs:'data-tab="about"',shape:'user',label:sample?'Practice budget':'About me',note:sample?'Practice with pay and essentials':'Name, tone, income and essentials'},
    {action:'settings',shape:'settings',label:'Plan settings',note:'Goals, payday and cushion'},
    {to:'accounts',shape:'bank',tone:'teal',label:'Accounts & security',note:'Bank connections, contact info and sign-in'}
  ])}${fold('Review & payment practice',[
    {to:'pilot',shape:'review',label:'60-day review'},
    {to:'autopay',shape:'payment',tone:'purple',label:'Payment practice',note:'Fictional payments only'}
  ])}${row({action:'signout',label:'Sign out',shape:'signout',tone:'red'})}</div></div></div>`;
}

export function greeting(now,profile,me) {
  const zone=profile?.timeZone||'UTC';
  let hour,day;
  try {
    hour=Number(now.toLocaleTimeString('en-US',{timeZone:zone,hour:'2-digit',hourCycle:'h23'}));
    day=now.toLocaleDateString('en-US',{timeZone:zone,weekday:'long',month:'long',day:'numeric'});
  } catch { return {day:'Today',title:'Welcome back'}; }
  const text=hour<12?'Good morning':hour<18?'Good afternoon':'Good evening';
  return {day,title:text+(me?.nickname?', '+me.nickname:'')};
}

// Only plain, open bills are added together. A partial, disputed or
// in-flight payment needs its own explanation, never a prompt to pay twice.
export function dueNow(rows,today) {
  return rows.filter(({bill,status})=>status.key==='open' && bill.dueDate<=today)
    .sort((a,b)=>a.bill.dueDate.localeCompare(b.bill.dueDate));
}
export function dueSheet(rows,{action,esc,when,usd}) {
  return '<p class="muted">Check for payments already on the way before paying a bill.</p><div class="pk-group">'+
    rows.map(({bill})=>row({action:'bill',attrs:'data-id="'+esc(bill.id)+'"',shape:'bills',
      label:esc(bill.label),note:esc('Open · Due '+when(bill.dueDate)),value:usd(bill.amountCents)})).join('')+
    '</div>'+action('nav','All bills','quiet','data-view="bills"');
}

function checkIn(p,bank,report,task,due,today,{usd,when}) {
  const valid=report && report.asOf===bank?.asOf && report.accountId===bank?.payday?.accountId &&
    report.through===bank?.payday?.through && report.through===today;
  if(valid && report.status==='changed')return {text:'The bank updated a paycheck you reviewed. Let’s check what changed before planning around it.',to:'payday',label:'Review paycheck'};
  if(task && ['reversed','returned','partial','review'].includes(task.status.key))return {
    text:task.bill.label+' needs a closer look. '+task.status.detail,billId:task.bill.id,label:'Check payment'};
  const posted=valid && report.status==='confirmed' && report.deposits?.at(-1)?.date===today && report.postedCents>0;
  const difference=posted && report.comparable && Number.isSafeInteger(report.deltaCents) ?
    (!report.deltaCents?' That matches your estimate.':' That’s '+usd(Math.abs(report.deltaCents))+(report.deltaCents>0?' more':' less')+' than expected.'):'';
  const split=posted && report.deposits.some(d=>d.date!==today);
  const intro=posted?(split?'Your latest deposits total '+usd(report.postedCents)+'.':'Payroll of '+usd(report.postedCents)+' posted today.')+difference+' ':'';
  if(due.length) {
    const amount=due.reduce((n,r)=>n+r.bill.amountCents,0);
    const overdue=due.some(r=>r.bill.dueDate<today);
    const actions=new Map((p.actions||[]).map(a=>[a.billId,a]));
    const covered=!p.shortfallCents && due.every(({bill})=>{
      const a=actions.get(bill.id);
      return a?.decision==='pay' && a.reservedCents===bill.amountCents;
    });
    const title=due.length===1?due[0].bill.label+' is '+(overdue?'past due':'due today'):
      due.length+' bills are '+(overdue?'due or past due':'due today');
    const amountText=covered?'Your plan has '+usd(amount)+' set aside.':
      'They total '+usd(amount)+'. Let’s check what’s covered first.';
    return {text:intro+title+'. '+(covered?amountText+' Check for pending payments.':due.length===1?'Let’s check if the '+usd(amount)+' is covered.':amountText),
      label:due.length===1?'Review bill':due.length===2?'Review both bills':'Review '+due.length+' bills',due:true};
  }
  if(posted)return {text:intro+(p.shortfallCents?'We still have a '+usd(p.shortfallCents)+' gap after protecting bills, essentials and your cushion.':
      'After bills, essentials and your cushion, you have '+usd(p.safeToSpendCents)+' for extras through '+when(p.periodEnd)+'.'),
    to:'payday',label:'See payday breakdown'};
  if(task)return {text:'Let’s check '+task.bill.label+'. '+task.status.detail,billId:task.bill.id,label:'Check bill'};
  if(p.goalFunding?.gapCents)return {text:'We’re '+usd(p.goalFunding.gapCents)+' short of this period’s savings target. Let’s check your timeline.',to:'roadmap',label:'Review goals'};
  if(p.goalFunding?.protectedCents)return {text:'Your plan reserves '+usd(p.goalFunding.protectedCents)+' for your goals. You’ll still need to move the money and update your progress.',to:'roadmap',label:'See goals'};
  return null;
}


export function todayPage({state,plan:p,bank,billRows,ready,waiting,refreshing,canBrief,now=new Date()},ui) {
  const {esc,usd,when,nav,action}=ui;
  const me=state.coach?.personal;
  const {day,title}=greeting(now,state.profile,me);
  const review=!!(p.paycheckHold || p.paydayReview || p.forecast?.confirmPayday || bank?.payday?.newIds?.length);
  const credit=!!p.creditHoldReasons?.length;
  const paycheck=ready?p.paycheck:null;
  const expected=paycheck?.date||state.profile?.nextPayday;
  // The saved payday is a plan setting. A routine balance update can show
  // that date without inferring a posted deposit or a spending allowance.
  const updating=waiting && refreshing && bank?.connected && !bank.retryPending && !credit && !review &&
    state.planning?.confirmed && bank.source===state.planning.source && bank.payday?.accountId===state.planning.primaryAccountId;
  const today=p.forecast?.days?.[0]?.date || bank?.payday?.through;
  const setPayday=!ready && !waiting && !review && !credit && today && (!expected || expected<today);
  const setCosts=!ready && !waiting && !review && !credit && !setPayday &&
    (p.cushionCents===null || p.essentialsCents===null);
  const amount=ready?usd(p.safeToSpendCents):updating?'Updating…':'On hold';
  const date=ready?'Extras through '+when(p.periodEnd):review?'Review the latest deposit':credit?'Check your credit alerts':updating?'Checking your balance':waiting?'Waiting for a current balance':
    setPayday?'Set your next payday':setCosts?'Check essentials and cushion':'Review the plan before spending';
  const task=billRows.find(b=>b.status.group==='review');
  const next=waiting?null:task||billRows.find(b=>b.status.group==='upcoming')||billRows.find(b=>b.status.group==='pending');
  const whenPaid=expected?when(expected):'Set a date';
  const cash=paycheck?usd(paycheck.incomeCents):'';
  const billRow=next?row({action:'bill',attrs:'data-id="'+esc(next.bill.id)+'"',shape:'bills',
    tone:task?'amber':'blue',label:esc(next.bill.label),note:esc(next.status.label+' · Due '+when(next.bill.dueDate)),value:usd(next.bill.amountCents)}):'';
  const report=state.paydayReport;
  const due=ready && today?dueNow(billRows,today):[];
  const focus=ready?checkIn(p,bank,report,task,due,today,ui):null;
  const checking=report && report.asOf===bank?.asOf && report.accountId===bank?.payday?.accountId &&
    report.through===bank?.payday?.through && report.status==='review' && report.postedCents>0;
  const checkPay=ready && report && report.accountId===bank?.payday?.accountId &&
    report.asOf===bank.asOf && report.through===bank.payday?.through && ['check','changed'].includes(report.status);
  const payRow=row({to:'payday',shape:'calendar',tone:review||checkPay?'amber':'teal',
    label:setPayday?'Set your next payday':review?'Review payday':checkPay?'Check bank activity':'Next paycheck',
    note:setPayday?(expected?'Last expected '+esc(whenPaid):'Choose a date for the plan'):review?'Open your payday report card':checkPay?
      (report.status==='changed'?'An earlier payroll match changed':'No new payroll match yet'):(expected?'Expected ':'')+esc(whenPaid),
    value:cash&&!checkPay?'~'+cash:''});
  const amountSize=amount.length>12?'small':amount.length>8?'medium':'large';
  const reason=p.issues?.[0];
  const tip=focus?focus.text:!ready ?
    (waiting?'':
      p.paycheckHold?p.paycheckHold:
      review&&checking?'I found '+usd(report.postedCents)+' in posted payroll. Let’s confirm which check it belongs to.':
      review?'Let’s check the latest deposit before we count another paycheck.':
      credit?'Let’s review the credit alert before we set a spending limit.':
      setPayday?(expected?'Your saved payday was '+whenPaid+'. Check your deposits, then confirm the next date.':'Pick the next date you expect to be paid. You can enter the amount later.'):
      setCosts?'Confirm your living expenses and the cushion to keep in checking.':
      (typeof reason==='string'?reason:reason?.message)||'Let’s check the full plan to see what needs attention.') :
    task&&['returned','reversed'].includes(task.status.key)?'A payment came back. Open '+task.bill.label+' to check what happened before paying again.':
    paycheck?.beforePayCents<0?'This one looks tight. Checking could come up '+usd(-paycheck.beforePayCents)+' short before payday. Let’s review what’s due first.':
    p.shortfallCents>0 && p.protectThrough?'Without another deposit, you’re '+usd(p.shortfallCents)+' short of covering bills, essentials and your cushion through '+when(p.protectThrough)+'.':
    !p.safeToSpendCents?(paycheck?'We’re expecting about '+cash+' on '+whenPaid+', with '+usd(paycheck.billsCents)+' in bills through '+when(paycheck.followingDate)+'. ':'')+'Let’s protect gas and groceries before extras.':
    task?'Let’s check '+task.bill.label+' before counting on the full amount for extras.':
    paycheck?.marginCents<0?'Your next paycheck may leave us '+usd(-paycheck.marginCents)+' short of the cushion. Let’s look at the forecast.':
    paycheck?'Your extras cover the time through '+whenPaid+'. I’ll keep expected pay separate until it posts.':
    next?.status.key==='open'?'Next up is '+next.bill.label+' for '+usd(next.bill.amountCents)+', due '+when(next.bill.dueDate)+'. Want to test a purchase?':
    next?'Let’s check the status of '+next.bill.label+' before paying again.':
    'Your spending estimate uses the bills on file. Let’s check for anything missing.';
  const detail=waiting?'accounts':review||setPayday?'payday':credit?'credit':'details';
  const mainAction=focus && (focus.to?nav(focus.to,focus.label,'pk-query pk-priority'):
    action(focus.due?'due-now':'bill',focus.label,'pk-query pk-priority',focus.billId?'data-id="'+esc(focus.billId)+'"':''));
  const showChecking=ready && Number.isSafeInteger(p.availableCents);
  const timeZone=state.profile?.timeZone || 'UTC';
  const stamp=p.observedAt?(waiting?'Last balance · ':'Balance · ')+esc(when(p.observedAt,
    {timeZone,month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})):'No balance yet';
  const lag=!waiting && bank?.source==='live' && bank.connected && transactionTiming(bank,timeZone).previousDay;
  const feedLink=lag?nav('activity','Transactions may lag · Plaid updated '+when(bank.providerUpdatedAt,
    {timeZone,month:'short',day:'numeric'})+' →','pk-feed-time'):'';
  const card=`<button type="button" data-action="nav" data-view="${ready?'budget':detail}" class="pk-cash">
      ${sunset}<span class="pk-label">Safe to spend ${icon('next',16)}</span>
      <strong class="pk-money pk-${amountSize}">${esc(amount)}</strong>
      <span class="pk-period">${esc(date)}</span>
      <span class="pk-cardbase">${showChecking?
        `<span>Checking <b>${usd(p.availableCents)}</b></span><span class="sr-only">See breakdown</span>`:
        `<b>${ready?'See breakdown':'Take a look'}</b>`}
      <span>${stamp}</span></span></button>`+feedLink;
  const briefing=ready && canBrief?`<button type="button" data-action="analyst" class="pk-brief" aria-haspopup="dialog">My briefing ${icon('next',14)}</button>`:'';
  const queries=focus?'':
    waiting?nav('payday','Payday manager','pk-query')+nav('bills','Show my bills','pk-query'):
    setPayday?nav('payday','Set next payday','pk-query pk-priority')+nav('activity','See deposits','pk-query'):
    setCosts?action('settings','Set living costs','pk-query pk-priority'):
    credit?nav('credit','Review credit','pk-query pk-priority'):
    review?nav('payday','Review payday','pk-query pk-priority')+nav('bills','Show my bills','pk-query'):
    (ready?['Can I spend $40?', 'Any bills due?']:['What needs attention?', 'Show my bills']).map(q=>action('ask',q,'pk-query')).join('');
  const prompt=`<section class="pk-prompt">
      <div class="pk-prompthd"><div class="pk-penney">${orb}<h2>Penney</h2>${briefing}</div>${mainAction||''}</div>
      ${tip?`<p>${esc(tip)}</p>`:''}
      <form id="ask-penney" class="pk-ask"><input type="text" aria-label="Ask Penney" placeholder="Ask Penney…" maxlength="320" name="question" enterkeyhint="send" autocomplete="off"><button type="submit" aria-label="Ask Penney">${icon('arrow',23)}</button></form>
      ${queries?`<div class="pk-queries">${queries}</div>`:''}</section>`;
  const upcoming=focus?.due ? (task?billRow:'')+payRow:review?payRow+billRow:billRow+payRow;
  return `<div class="pk-today"><div class="pk-greeting"${me?.nickname?' data-named':''}><div><span>${esc(day)}</span><h1>${esc(title)}</h1></div>
    <span class="pk-sync">${icon('refresh',16)}${action('sync','Check now')}</span></div>
    <div class="pk-dashboard"><div class="pk-focus">
    ${focus||checking&&!waiting?prompt+card:card+prompt}</div><div class="pk-upcoming">
      <div class="pk-section"><h2>Up next</h2>${nav('bills','All bills')}</div>
      <div class="pk-group">${updating?row({to:'payday',shape:'calendar',tone:'teal',label:'Payday manager',
        note:expected?'Saved payday · '+esc(whenPaid):'Review your pay schedule'}):
        waiting?row({to:'accounts',shape:'bank',tone:'amber',label:'Check your connection',note:'View bank status in Accounts'}):upcoming}</div>
      <section class="pk-tools" aria-label="Plan ahead"><h2>Plan ahead</h2><div class="pk-planning">${shortcuts}</div></section>
    </div></div></div>`;
}
