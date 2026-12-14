const options=[
  ['ask','Ask each time','Decide before every AI briefing.'],
  ['remember','Allow when I ask','Remember my choice for this plan and account.'],
  ['off','Off','Use only PennyKeel’s own answers.'],
];

function disclosure(){
  return `<div class="pk-disclosure">
    <p>When you ask for an AI briefing, PennyKeel sends OpenAI your checking balance, plan totals, dates, goal, style and forecast risks. This may include estimated pay, late pay scenarios, gas and grocery totals.</p>
    <p>Chat messages, names, notes, login information, individual bills, transactions and credit reports stay out of the request.</p>
    <p>Briefings may use API credits. There’s no background sharing or permission to move money.</p></div>`;
}

export function privacyPage(analyst,ui){
  const {nav,esc,err}=ui;
  if(!analyst?.scope)
    return `<section class="panel"><h1>AI privacy</h1><p>AI briefings aren’t available for this plan. You can still ask Penney about your plan privately.</p>${nav('penney','Ask Penney')}</section>`;
  return `<section class="pk-privacy">
    ${nav('more','‹ More')}<h1>AI privacy</h1><p class="muted">Penney answers everyday questions inside PennyKeel. Choose how to use OpenAI for optional briefings.</p>
    <form id="ai-privacy" class="form" data-scope="${esc(analyst.scope)}">
      <fieldset class="pk-group"><legend class="sr-only">OpenAI permission</legend>${options.map(([id,title,note])=>
        `<label class="pk-row"><span class="pk-rowtext"><b>${title}</b><small>${note}</small></span>
        <input type="radio" name="mode" value="${id}" ${analyst.mode===id?'checked':''} ${id==='remember'&&analyst.status!=='ready'&&analyst.mode!==id?'disabled':''}></label>`).join('')}</fieldset>
      ${analyst.status!=='ready'?'<small class="muted">You can enable remembered permission when your plan and AI briefings are available.</small>':''}
      ${disclosure()}<small class="muted">Change this setting anytime. New types of shared information will need your approval again.</small>
      ${err}<button class="btn" type="submit">Save preference</button>
    </form></section>`;
}

export function analystForm(analyst,source,label,topics,ui){
  const {esc,entries,err,action}=ui;
  const remembered=analyst.mode==='remember';
  return `<form class="form" id="analyst" data-source="${esc(source)}" data-scope="${esc(analyst.scope)}" data-snapshot="${esc(analyst.snapshot)}">
    <label>Briefing focus<select name="focus">${entries(topics,'today')}</select></label>
    ${remembered?
      `<small class="muted">${esc(label)} · OpenAI sharing on request</small>`:
      `<div><h3>${esc(label)}</h3>${disclosure()}</div>`}
    ${err}
    ${remembered?'':`<label class="check pk-remember"><input type="checkbox" name="remember"><span>Allow when I ask<small>Skip this prompt for future briefings on this plan.</small></span></label>`}
    <button type="submit" class="btn">${remembered?'Get AI briefing':'Share once & get briefing'}</button>
    ${action('privacy','Manage AI privacy','quiet')}
    </form>`;
}
