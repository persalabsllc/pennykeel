const url='autopay/practice';
const dateLabel={month:'short',day:'numeric',year:'numeric'};
const labels={scheduled:'Scheduled',submitted:'Submitted',pending:'Pending at bank',posted:'Posted to checking',
  credited:'Credited by biller',returned:'Returned',stopped:'Stopped',short:'Insufficient funds',
  blocked:'Approval on hold',missed:'Missed cutoff',unknown:'Needs review',attempt:'Checking receipt'};
const review=['returned','unknown','short','blocked','missed','attempt'];
const button=(key,title,extra='',style='smallbtn secondary')=>
  `<button type="button" class="${style}" data-practice-action="${key}" ${extra}>${title}</button>`;
const field=(name,text)=>`<label class="check"><input type="checkbox" name="${name}" required>${text}</label>`;
const tomorrow=date=>new Date(Date.parse(date)+86400000).toISOString().slice(0,10);

export function autopayPage() {
  return `<div class="practice-page"><header><span class="practice-label">Simulation only</span>
    <h1>Payment practice</h1><p>Try automatic bill payments with fictional funds. Nothing moves in your bank or your cash plan.</p></header>
    <div data-practice aria-live="polite"><p>Loading practice checking…</p></div></div>`;
}
function story(s,{when,usd}) {
  const item=s.items.find(i=>review.includes(i.status)) ||
    s.items.find(i=>['submitted','pending','posted'].includes(i.status)) ||
    s.items.filter(i=>i.status==='credited').at(-1) || s.items[0];
  const {status,submitDate}=item;
  const text={
    scheduled:`I’ll check the practice balance on ${when(submitDate)} before submitting.`,
    submitted:`I’ve set aside ${usd(s.amountCents)}. I’ll watch for the debit to post to practice checking.`,
    pending:'The bank shows a pending debit. The money is still set aside once.',
    posted:'The debit posted to checking. I released the reserve. I’m still waiting for the biller.',
    credited:'The biller confirmed the payment. The debit is already in the checking balance.',
    stopped:'Scheduled submissions stopped. Keep the money set aside for the bill.',
    returned:'The bank returned this payment. I restored the reserve and stopped future submissions.',
    short:'There isn’t enough to cover the scheduled bills and protect living costs and the cushion.',
    blocked:'I couldn’t verify the approval or processor. No payment was submitted.',
    missed:'The submission date passed. I stopped this schedule to avoid sending a late payment.',
    unknown:'I couldn’t verify acceptance. The reserve stays in place. I won’t send again.',
    attempt:'Checking for a receipt. I won’t submit another payment.',
  };
  return `<p>${text[status]}</p>`;
}
function schedule(s,u) {
  const {esc,when,usd}=u;
  const active=s.items.filter(i=>i.status==='scheduled');
  const itemId=`data-bill="${esc(s.id)}"`;
  const returnable=s.items.filter(i=>['posted','credited'].includes(i.status)).at(-1);
  return `<section class="panel"><div class="practice-row"><h2>${esc(s.name)}</h2><strong>${usd(s.amountCents)}</strong></div>
    <small>${esc(s.payee)} · ${s.items.length===1?'One time':'Monthly × 3'} · Practice</small>
    ${story(s,u)}
    <div class="practice-list">${s.items.map(i=>`<div class="practice-row">
      <span>Send ${when(i.submitDate)}<small>Due ${when(i.due)}</small></span>
      <strong class="${review.includes(i.status)?'practice-warning':''}">${labels[i.status]}</strong>
      </div>`).join('')}</div>
    <details class="practice-history"><summary>Practice history</summary>
      <div class="practice-row"><span>${when(s.approvedDay,dateLabel)}</span><strong>Approved</strong></div>
      ${s.items.flatMap(i=>i.events).sort((a,b)=>a.date.localeCompare(b.date)).map(event=>
        `<div class="practice-row"><span>${when(event.date,dateLabel)}</span><strong>${labels[event.status]}</strong></div>`).join('')}
    </details>
    <div class="practice-actions">
      ${active.length?button('stop','Stop future payments',itemId):''}
      ${returnable?button('return','Simulate a return',itemId+` data-date="${returnable.submitDate}"`):''}
    </div></section>`;
}
function ledger(model,u) {
  const {when,usd,line}=u;
  const {schedules,today,nextDay,checkingCents,reservedCents,protectedCents,remainingCents}=model;
  return `<section class="panel practice-balance"><small>Practice checking · ${when(today,dateLabel)} ET</small>
      <strong class="practice-amount">${usd(checkingCents)}</strong>
      ${line('Bills set aside',usd(reservedCents))}${line('Essentials and cushion',usd(protectedCents))}
      <div class="${remainingCents<0?'practice-warning':''}">${line(remainingCents<0?'Short by':'Left after reserves',usd(Math.abs(remainingCents)))}</div>
      ${nextDay?button('advance',nextDay>today?'Jump to '+when(nextDay):'Check receipt','','btn'):''}
      ${nextDay?'<small>Skip ahead in the simulation or let the daily check run.</small>':''}</section>
    ${schedules.length?schedules.map(s=>schedule(s,u)).join(''):''}
    ${model.choices.length>schedules.length?button('new',schedules.length?'Add a practice payment':'Set up a practice payment','','btn'):''}
    ${schedules.length?button('reset','Reset practice','','quiet'):''}`;
}
function details(model,u) {
  const {esc,usd}=u;
  const choices=model.choices.filter(c=>!model.schedules.some(s=>s.id===c.id));
  return `<form class="panel form"><h2>Practice schedule</h2>
    <label>Sample bill<select name="bill">${choices.map(c=>`<option value="${esc(c.id)}">${esc(c.name)} · ${usd(c.amountCents)}</option>`).join('')}</select></label>
    <label>First submission (Eastern)<input type="date" name="date" min="${model.today}" max="${model.latest}" value="${tomorrow(model.today)}" required></label>
    <label>Frequency<select name="count"><option value="1">Once</option><option value="3">Monthly for 3 payments</option></select></label>
    <div class="practice-actions">${button('close','Cancel')}<button type="submit" class="btn">Review</button></div></form>`;
}
function terms({bill,date,count},model,u) {
  const {usd,esc,when}=u;
  const total=bill.amountCents*count;
  const dates=Array.from({length:count},(_,i)=>{
    const d=new Date(date), last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+i+1,0)).getUTCDate();
    d.setUTCMonth(d.getUTCMonth()+i,Math.min(last,d.getUTCDate()));
    return when(d.toISOString().slice(0,10),dateLabel);
  });
  return `<form class="panel form"><h2>Review practice payment</h2>
    <p>${esc(bill.name)} · ${esc(bill.payee)}<br>From ${esc(model.funding)}</p>
    <strong>${count===3?'3 monthly payments of ':'One payment of '}${usd(bill.amountCents)}</strong>
    <small>Submit ${dates.join(' · ')} (Eastern)</small>
    <p>We’ll reserve ${usd(total)} for this schedule. Each practice bill is due two days after submission. Stop future payments before their submission day.</p>
    ${model.remainingCents<total?'<p class="practice-warning">This exceeds the practice budget. The simulation will hold submissions if funds are short.</p>':''}
    ${field('approved','I approve this fictional schedule only. No real money will move.')}
    <div class="practice-actions">${button('close','Cancel')}<button type="submit" class="btn">Approve simulation</button></div></form>`;
}
function confirmation(action,bill,date,{when,esc,usd}) {
  const prompt=action==='reset'?'Clear all practice schedules and restore the fictional balance?':
    action==='return'?`Return the ${usd(bill.amountCents)} practice payment from ${when(date)} and stop future ${esc(bill.name.toLowerCase())} submissions?`:
      `Stop future ${esc(bill.name.toLowerCase())} submissions? Already submitted payments will continue. The bills will stay in the practice budget.`;
  return `<form class="panel form"><h2>Confirm simulation</h2><p>${prompt}</p>
    <div class="practice-actions">${button('close','Cancel')}<button type="submit" class="btn">Confirm</button></div></form>`;
}
export async function wireAutopay(app,api,u) {
  const box=app.querySelector('[data-practice]');
  if(!box || box.dataset.wired) return;
  box.dataset.wired='true';
  let model,busy=false,draft=null,confirm=null;
  function display(focus=false) {
    draft=confirm=null;
    box.innerHTML=ledger(model,u);
    if(focus) box.scrollIntoView({block:'start'});
  }
  async function request(command) {
    if(busy) return;
    busy=true;
    box.setAttribute('aria-busy','true');
    box.querySelectorAll('button').forEach(b=>{b.disabled=true;});
    try {
      const data=command?{practice:true,version:model.version,day:model.today,...command}:undefined;
      model=await api(url,data);
      if(!box.isConnected) return;
      if(!command && model.nextDay && model.nextDay<=model.today) {
        model=await api(url,{action:'sync',practice:true});
      }
      if(box.isConnected) display(!!command);
    } catch(e) {
      box.innerHTML=`<p class="practice-warning" role="alert">${u.esc(e.message)}</p>${button('reload','Refresh practice')}`;
    } finally {
      busy=false;
      box.removeAttribute('aria-busy');
    }
  }
  function show(html) {
    box.innerHTML=html;
    box.scrollIntoView({block:'start'});
    box.querySelector('select, input, button')?.focus({preventScroll:true});
  }
  box.addEventListener('click',e=>{
    const b=e.target.closest('button[data-practice-action]');
    if(!b || busy) return;
    const {practiceAction:action,bill:id,date}=b.dataset;
    if(action==='reload') return request();
    if(action==='close') return display();
    if(action==='new') return show(details(model,u));
    if(action==='advance') return request(model.nextDay>model.today?{action,date:model.nextDay}:undefined);
    if(['reset','stop','return'].includes(action)) {
      confirm={action,id,date,approved:true};
      show(confirmation(action,model.schedules.find(s=>s.id===id),date,u));
    }
  });
  box.addEventListener('submit',e=>{
    e.preventDefault();
    e.stopPropagation();
    if(busy) return;
    if(confirm) return request(confirm);
    const data=new FormData(e.target);
    if(!draft) {
      draft={bill:model.choices.find(c=>c.id===data.get('bill')),date:data.get('date'),count:Number(data.get('count'))};
      return show(terms(draft,model,u));
    }
    request({action:'authorize',id:draft.bill.id,payee:draft.bill.payee,date:draft.date,amountCents:draft.bill.amountCents,
      count:draft.count,funding:model.funding,approved:data.has('approved')});
  });
  await request();
}
