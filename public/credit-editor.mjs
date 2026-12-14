import {models,bureaus} from './credit-plan.mjs';
const kinds={unknown:'Unknown',third:'Third-party collection',medical:'Medical collection',first:'Original creditor'};
const statuses={review:'Needs review',verified:'Verified payoff',disputed:'Disputed',sent:'Payment sent',resolved:'Resolved'};
const reporting={unknown:'Unsure',yes:'Yes',no:'No'};

// Bind every edit to the workspace and revision visible when the dialog
// opened. Background refreshes must never move edits between accounts.
export function ledgerEditor(action,id,state,today,ui) {
  const {ledger,planning}=state;
  const {esc,entries,check,btns,dollars}=ui;
  const group=action+'s';
  if(!ledger || !['score','card','collection','pace'].includes(action))
    throw Error('Open your checking plan before editing credit entries.');
  const row=id?ledger[group]?.find(r=>r.id===id):{};
  if(!row)throw Error('This entry changed. Reopen Credit to review it.');
  const attrs=`data-version="${ledger.version}" data-source="${esc(planning.source)}" data-checking="${esc(planning.primaryAccountId)}" data-id="${esc(id)}"`;
  const select=(name,label,choices,value=row[name])=>`<label>${label}<select name="${name}" required>${entries(choices,value)}</select></label>`;
  const amount=(name,label,value,{min=0,optional=false}={})=>
    `<label><span>${label} ($)</span><input name="${name}" type="number" min="${min}" max="1000000000" step=".01" inputmode="decimal" value="${dollars(value)}" ${optional?'':'required'}></label>`;
  const date=label=>`<label>${label}<input name="date" type="date" max="${esc(today)}" value="${esc(row.date||today)}" required></label>`;
  const nickname=`<label>${action==='card'?'Card':'Collection'} nickname<input name="label" maxlength="52" required value="${esc(row.label)}" placeholder="Leave out account numbers"></label>`;
  const hint=text=>`<p class="cr-hint">${text}</p>`;
  const context=planning.source==='live'?
    'Saved in your private review. Erasing that review removes these entries.':
    'Practice only. Use fictional details and amounts.';
  let fields;
  if(action==='score') {
    fields=`<div class="cr-pair">
      <label>Score<input name="value" type="number" inputmode="numeric" min="300" max="850" step="1" required value="${esc(row.value)}" placeholder="300–850"></label>
      ${date('Score date')}</div>
      ${select('model','Scoring model',{'':'Choose a model',...models,other:'Other or unknown'})}
      ${select('bureau','Credit bureau',{'':'Choose a bureau',...bureaus,other:'Other or unknown'})}
      ${hint('Use the same model and bureau to track changes over time.')}`;
  } else if(action==='card') {
    fields=`${nickname}<div class="cr-pair">${amount('balance','Balance',row.balanceCents)}${amount('limit','Credit limit',row.limitCents,{min:.01})}</div>
      ${date('Balance as of')}${hint('Use the balance and limit from the same statement or report. Add any required payment in Bills.')}`;
  } else if(action==='pace') {
    fields=`${amount('monthly','Monthly amount',ledger.monthlyCents || null)}
      ${hint('Try an amount left after bills, minimums and essentials. This estimate won’t reserve cash or send payments. Enter zero to pause the timeline.')}`;
  } else {
    const bureau=ledger.scores[0]?.bureau || 'other';
    const question=bureau==='other'?'On the credit report you’re tracking?':'On your '+esc(bureaus[bureau])+' report?';
    // A yes on one report is never a yes on another. Recheck an answer
    // that predates the current bureau choice when verifying a collection.
    const reported=row.bureau===bureau?row.reported:'unknown';
    fields=`${nickname}
      ${select('status','Status',statuses)}
      <p class="cr-hint" data-status-note role="status"></p>
      <div class="cr-pair">${amount('balance','Balance',row.balanceCents)}${date('As of')}</div>
      <details data-report><summary>Report &amp; payoff details</summary><div class="stack">
        ${select('kind','Collection type',kinds)}
        ${select('reported',question,reporting,reported)}
        <div class="cr-pair">
          ${amount('original','Original amount',row.originalCents,{min:.01,optional:true})}
          ${amount('payoff','Payoff',row.payoffCents,{min:.01,optional:true})}
        </div>
        ${hint('Original amount is the balance when the debt went to collections. Payoff is what settles it today. Leave unknown amounts blank.')}
      </div></details>
      <p class="cr-warning" data-old-debt>Paying or acknowledging an old debt can restart the time limit for a lawsuit in some states. <a href="https://www.consumerfinance.gov/ask-cfpb/can-debt-collectors-collect-a-debt-thats-several-years-old-en-1423/" target="_blank" rel="noopener noreferrer">Read CFPB guidance</a></p>
      ${check('rechecked','I checked the outcome of the previous payment or dispute before changing this status.')}
      ${check('written','I have written terms confirming this payoff will settle the entire debt.')}
      <label class="check"><input name="confirmed" type="checkbox"><span data-confirmation></span></label>`;
  }
  const title=action==='pace'?'Monthly payoff plan':(id?'Edit ':'Add ')+action;
  const save=action==='pace'?'Save monthly amount':id?'Save changes':'Save '+action;
  return {title,body:`<form class="form cr-form" id="credit-entry" autocomplete="off" ${attrs}
      data-entry="${action}" data-status="${esc(row.status)}">
    ${hint(context)}${fields}${btns(save)}
    ${id?ui.action('ledger-remove','Remove '+action,'quiet danger',`data-group="${group}" ${attrs}`):''}
  </form>`};
}

export function wireLedgerEditor(editor) {
  const form=editor.querySelector('#credit-entry');
  if(form?.dataset.entry!=='collection')return;
  const field=name=>form.elements.namedItem(name);
  const details=form.querySelector('[data-report]');
  // Make validation errors reachable if someone closes optional fields
  // after entering an invalid amount.
  for(const key of ['payoff','original'])field(key).addEventListener('invalid',()=>{details.open=true;});
  const toggle=(name,show)=>{
    const box=field(name);
    box.closest('label').hidden=box.disabled=!show;
    box.required=show;
    box.checked=false;
  };
  const update=()=>{
    const status=field('status').value, verified=status==='verified', resolved=status==='resolved';
    const held=['sent','disputed'].includes(status);
    const priorHeld=['sent','disputed'].includes(form.dataset.status);
    details.open=verified;
    form.querySelector('[data-report] summary').hidden=verified;
    form.querySelector('[data-status-note]').textContent={
      review:'Kept out of the payoff order until you verify the details.',
      verified:'Use an amount confirmed within 30 days. Recheck the terms before paying.',
      disputed:'This keeps the debt out of your plan. It doesn’t file a dispute.',
      sent:'Wait for the bank and collector to confirm. Record any payment in Bills.',
      resolved:'This closes the entry in your tracker only. Check your next report for updates.'
    }[status];
    const balance=field('balance');
    balance.disabled=balance.closest('label').hidden=resolved;
    balance.required=!resolved;
    balance.min=verified?'0.01':'0';
    field('date').min=verified?new Date(Date.parse(field('date').max)-30*86400000).toISOString().slice(0,10):'';
    field('payoff').required=verified;
    form.querySelector('[data-old-debt]').hidden=!verified;
    form.querySelector('[data-confirmation]').textContent=resolved?'I confirmed the debt is resolved and nothing remains due.':
      'I verified the collector, ownership, debt age and terms. I have no open dispute or payment in progress.';
    toggle('rechecked',priorHeld && !held);
    toggle('written',verified);
    toggle('confirmed',verified || resolved);
  };
  field('status').addEventListener('change',update);
  update();
}

export function ledgerFields(form) {
  const {entry:action,id,checking,source,version}=form.dataset;
  const base={action,checking,source,version:Number(version)};
  const field=name=>form.elements.namedItem(name);
  const value=name=>field(name).value;
  const checked=name=>!field(name).disabled && field(name).checked;
  const cents=name=>value(name)===''?null:Math.round(Number(value(name))*100);
  if(action==='pace')return {...base,monthlyCents:cents('monthly')};
  const date=value('date');
  if(action==='score')return {...base,id,date,value:Number(value('value')),model:value('model'),bureau:value('bureau')};
  const label=value('label').trim(), balanceCents=cents('balance');
  if(action==='card')return {...base,id,date,label,balanceCents,limitCents:cents('limit')};
  const status=value('status');
  return {...base,id,date,label,balanceCents:status==='resolved'?0:balanceCents,originalCents:cents('original'),
    payoffCents:cents('payoff'),kind:value('kind'),reported:value('reported'),status,
    written:checked('written'),confirmed:checked('confirmed'),rechecked:checked('rechecked')};
}
