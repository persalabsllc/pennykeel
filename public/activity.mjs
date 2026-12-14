import {categoryLabel} from './spending.mjs';
import {transactionTiming} from './bank-refresh.mjs';

const batch = 25;
const clock = {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'};
const fullDay = {weekday:'short',month:'short',day:'numeric',year:'numeric'};
const monthName = {month:'long',year:'numeric'};
const modes = {all:'All',posted:'Posted',pending:'Pending'};
const normalize = s => String(s).normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/[,$]/g,'').replace(/[_\s]+/g,' ').trim();
const symbol = path => `<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`;
const icons = {
  search:symbol('M17 17l4 4M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 1 1 0 15'),
  pending:symbol('M12 6v6l4 2m5-2a9 9 0 1 1-18 0 9 9 0 1 1 18 0'),
  transfer:symbol('M3 8h17l-4-4M21 16H4l4 4'),
  in:symbol('M19 5 5 19M5 8v11h11'),
  out:symbol('M5 19 19 5M8 5h11v11')
};

// Keep the filter and search text in this view only. Never pass them to the
// server or change the posted category totals when narrowing the history.
export function activityIndex(transactions, {accountName,when,usd}) {
  const dates = new Map();
  return transactions.map(t => {
    if (!dates.has(t.date)) dates.set(t.date,when(t.date,fullDay));
    const day = dates.get(t.date);
    const merchant = t.merchant || 'Bank transaction';
    const account = accountName(t.accountId);
    const category = t.transfer ? 'Transfer' : categoryLabel(t.category);
    const amount = usd(Math.abs(t.amountCents));
    const text = normalize([merchant, account, category, t.category, amount, day, t.date].join(' '));
    return {t,day,merchant,account,category,amount,text};
  }).sort((a,b)=>b.t.date.localeCompare(a.t.date));
}

export function filterActivity(index, mode, query) {
  const terms = normalize(query).split(' ').filter(Boolean);
  return index.filter(({t,text}) => (mode==='all' || (mode==='pending')===t.pending) &&
    terms.every(term=>text.includes(term)));
}

function feedInfo(bank,{when,esc,source,timeZone='UTC'}) {
  const {previousDay,latestDate}=transactionTiming(bank,timeZone);
  const sample=source==='sample';
  const known=stamp=>Number.isFinite(Date.parse(stamp));
  const time=stamp=>known(stamp)?when(stamp,{...clock,timeZone}):'Unavailable';
  const row=(label,value)=>`<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`;
  const warning=!bank.connected ? 'Bank update unavailable. Showing saved activity.' :
    !['fictional','HISTORICAL_UPDATE_COMPLETE'].includes(bank.historyStatus) ? 'The bank is still providing history. Some activity may be missing.' :
    sample ? '' :
    !known(bank.providerUpdatedAt) ? 'Plaid hasn’t provided a transaction update time. Recent activity may be missing.' :
    Date.now()-Date.parse(bank.providerUpdatedAt)>48*3600000 ? 'The last Plaid update was over two days ago. Recent activity may be missing.' :
    previousDay ? 'Today’s transactions may still be missing. Your balance can update first.' : '';
  return `<div class="tx-feed">
    <dl aria-label="Transaction updates">
      ${row('Latest transaction',latestDate?when(latestDate,{month:'short',day:'numeric',year:'numeric'}):'None received')}
      ${sample?'':row('Plaid feed updated',time(bank.providerUpdatedAt))}
      ${row('PennyKeel checked',time(bank.asOf))}
    </dl>
    ${warning?`<p class="tx-warning" role="status">${icons.pending}<span>${esc(warning)}</span></p>`:''}
  </div>`;
}

function row({t,merchant,account,category,amount}, esc) {
  const kind = t.pending ? 'pending' : t.transfer ? 'transfer' : t.amountCents < 0 ? 'in' : 'out';
  const sign = t.amountCents < 0 ? '+' : t.amountCents > 0 ? '−' : '';
  return `<li>
    <details>
      <summary>
        <span class="tx-icon tx-${kind}">${icons[kind]}</span>
        <span class="tx-label"><b>${esc(merchant)}</b><small>${esc(category)}</small></span>
        <span class="tx-value"><b>${sign}${esc(amount)}</b>${t.pending?'<small>Pending</small>':''}</span>
      </summary>
      <div class="tx-info">${esc(account)} · ${t.pending?'Pending':'Posted'}<br>Bank category · ${esc(t.category||'Uncategorized')}</div>
    </details>
  </li>`;
}

export function groupedActivity(visible, esc) {
  const days = new Map();
  for (const entry of visible) {
    if (!days.has(entry.day)) days.set(entry.day,[]);
    days.get(entry.day).push(row(entry,esc));
  }
  return [...days].map(([date,items])=>`<section><h2>${esc(date)}</h2>
      <ul class="tx-list">${items.join('')}</ul></section>`).join('');
}

function monthPanel(spending,{when,usd,esc}) {
  const months = [...(spending?.months || [])].sort((a,b)=>b.month.localeCompare(a.month));
  const rows = months.map(m=>`<tr><th scope="row">${esc(when(m.month+'-01',monthName))}</th>${m.transactionCount
    ? `<td>${usd(m.incomeCents)}</td><td>${usd(m.spendingCents)}</td>`
    : '<td colspan="2">No posted activity received</td>'}</tr>`).join('');
  if (!rows) return '';
  return `<details class="tx-month"><summary>Spending by month</summary>
    <table><thead><tr><th scope="col">Month</th><th scope="col">Income</th><th scope="col">Spent</th></tr></thead>
    <tbody>${rows}</tbody></table>
    <p>${esc(spending.coverageNote || 'Includes all observed posted activity.')} Filters apply only to the transaction list.</p>
  </details>`;
}

export function activityPage(bank,error,ui) {
  const {intro,action,nav,section,note,source} = ui;
  const heading = intro('Transactions',source ? action('sync','Refresh','smallbtn secondary') + nav('spending','Spending →') : '');
  if (!source) return heading + section('Choose your accounts',note('Connect a supported account to see transactions.') + nav('accounts','Open Accounts →'));
  if (!bank || error || bank.source!==source) return heading + section('Activity unavailable',note(error || 'Check your connection in Accounts.') + nav('accounts','Open Accounts →'));
  const filters = Object.entries(modes).map(([mode,label])=>`<button type="button" data-tx-filter="${mode}" aria-pressed="${mode==='all'}">${label}</button>`).join('');
  const list = bank.transactions?.length ?
    `<section data-activity aria-label="Bank activity">
      <label class="tx-find">${icons.search}<input type="search" placeholder="Search transactions" aria-label="Search by merchant, account, amount, date or category" maxlength="120" spellcheck="false" autocomplete="off" autocapitalize="none" enterkeyhint="search"></label>
      <div class="tx-filter" role="group" aria-label="Transaction status">${filters}</div>
      <div class="tx-meta"><span data-tx-count role="status"></span><button type="button" data-tx-reset hidden>Clear filters</button></div>
      <div data-tx-history></div>
      <button type="button" class="smallbtn secondary" data-tx-more hidden>Show more</button>
    </section>` :
    section('Bank activity',note('Activity will appear here as it comes in.'));
  const practice = source==='sample' ? `<details class="tx-month"><summary>Try a bank update</summary><p>Simulate a pending, posted or returned payment in your sample household.</p>${action('event','Show a sample event','smallbtn secondary')}</details>` : '';
  return heading+`<div class="tx-page">
    ${feedInfo(bank,ui)}
    <div class="tx-layout">${list}<div class="stack">${monthPanel(bank.spending,ui)}${practice}</div></div>
  </div>`;
}

export function wireActivity(app,bank,ui,key,filtersBefore) {
  const root = app.querySelector('[data-activity]');
  if (!root) return;
  if(key) root.dataset.account=key;
  const index = activityIndex(bank.transactions,ui);
  const search = root.querySelector('input');
  const filters = root.querySelectorAll('[data-tx-filter]');
  const count = root.querySelector('[data-tx-count]');
  const content = root.querySelector('[data-tx-history]');
  const reset = root.querySelector('[data-tx-reset]');
  const more = root.querySelector('[data-tx-more]');
  let mode = filtersBefore?.mode || 'all', limit = batch;
  search.value=filtersBefore?.query || '';
  function draw() {
    const results = filterActivity(index,mode,search.value);
    const shown = Math.min(limit,results.length);
    more.hidden = shown===results.length;
    reset.hidden = mode==='all' && !search.value;
    for (const button of filters) button.setAttribute('aria-pressed',String(button.dataset.txFilter===mode));
    const empty=mode==='pending' && !search.value.trim()?'No pending items in this feed':'No matching transactions';
    count.textContent = results.length ? (more.hidden?'':shown+' of ')+results.length+(results.length===1?' transaction':' transactions') : empty;
    content.innerHTML = groupedActivity(results.slice(0,shown),ui.esc);
  }
  search.oninput = () => {limit=batch;draw()};
  reset.onclick = () => {mode='all';limit=batch;search.value='';draw();search.focus()};
  for (const button of filters) button.onclick = () => {mode=button.dataset.txFilter;limit=batch;draw()};
  more.onclick = () => {
    const next=limit;
    limit+=batch;
    draw();
    content.querySelectorAll('summary')[next]?.focus();
  };
  draw();
}
