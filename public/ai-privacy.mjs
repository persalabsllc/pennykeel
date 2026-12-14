const options=[
  ['ask','Ask each time','Decide before every AI briefing.'],
  ['remember','Allow when I ask','Remember my choice for this plan and account.'],
  ['off','Off','Turn off both OpenAI briefings and chat.'],
];

function disclosure(){
  return `<div class="pk-disclosure">
    <p>When you ask for an AI briefing, PennyKeel sends OpenAI your checking balance, plan totals, dates, goal, style and forecast risks. This may include estimated pay, late pay scenarios, gas and grocery totals.</p>
    <p>The briefing excludes your chat, name, notes, login details, individual bills, transactions and credit reports.</p>
    <p>Briefings may use API credits. There’s no background sharing or permission to move money.</p></div>`;
}

export function privacyPage(analyst,ui){
  const {nav,esc,err}=ui;
  if(!analyst?.scope)
    return `<section class="panel"><h1>AI privacy</h1><p>AI briefings aren’t available for this plan. You can still ask Penney about your plan privately.</p>${nav('penney','Ask Penney')}</section>`;
  return `<section class="pk-privacy">
    ${nav('more','‹ More')}<h1>AI privacy</h1><p class="muted">Choose how Penney uses OpenAI. PennyKeel always calculates the amounts in your plan.</p>
    <form id="ai-privacy" class="form" data-scope="${esc(analyst.scope)}">
      <h2>Chat with Penney</h2>
      <label class="pk-chat-opt check"><input type="checkbox" name="chatEnabled" ${analyst.chatEnabled?'checked':''}
        ${analyst.mode==='off' || analyst.status!=='ready'&&!analyst.chatEnabled?'disabled':''}>
        <span><b>Use OpenAI for chat</b><small>Remember this choice for this plan. When you send a message, OpenAI gets what you type, up to two earlier messages you shared in this chat, and your tone preference. This can use API credits.</small></span></label>
      <small class="muted">Keep passwords, account numbers and other sensitive details out of chat. Leave this unchecked to keep questions in this tab.</small>
      <label class="pk-chat-opt check"><input type="checkbox" name="planChatEnabled" ${analyst.planChatEnabled?'checked':''}
        ${!analyst.chatEnabled || analyst.mode==='off' || analyst.status!=='ready'&&!analyst.planChatEnabled?'disabled':''}>
        <span><b>Include plan totals in chat</b><small>Optional. When you type a question, also share a plan summary with OpenAI so Penney can choose what to check. This includes checking, bills and living cost totals, cushion, spending limits, savings suggestions, plan focus, dates, estimated pay and forecast risks. It can include gas, groceries and a late paycheck scenario.</small></span></label>
      <small class="muted">The summary leaves out account details, individual bills, saved goal names and transactions. Turn it off anytime. Penney can still calculate on this device.</small>
      <h2>AI briefings</h2>
      <fieldset class="pk-group"><legend class="sr-only">OpenAI permission</legend>${options.map(([id,title,note])=>
        `<label class="pk-row"><span class="pk-rowtext"><b>${title}</b><small>${note}</small></span>
        <input type="radio" name="mode" value="${id}" ${analyst.mode===id?'checked':''} ${id==='remember'&&analyst.status!=='ready'&&analyst.mode!==id?'disabled':''}></label>`).join('')}</fieldset>
      ${analyst.status!=='ready'?'<small class="muted">You can enable remembered permission when your plan and AI briefings are available.</small>':''}
      <details class="pk-sharing"><summary>What’s included in a briefing?</summary>${disclosure()}</details>
      <small class="muted">You can change either choice anytime.</small>
      ${err}<button class="btn" type="submit">Save preference</button>
    </form></section>`;
}

export function analystForm(analyst,source,label,topics,ui){
  const {esc,entries,err,action}=ui;
  const remembered=analyst.mode==='remember';
  return `<form class="form" id="analyst" data-source="${esc(source)}" data-scope="${esc(analyst.scope)}" data-snapshot="${esc(analyst.snapshot)}">
    <label>Briefing focus<select name="focus">${entries(topics,'today')}</select></label>
    ${remembered?
      `<small class="muted">${esc(label)} · Sharing on request</small>`:
      `<div><h3>${esc(label)}</h3>${disclosure()}</div>`}
    ${err}
    ${remembered?'':`<label class="check pk-remember"><input type="checkbox" name="remember"><span>Allow when I ask<small>Skip this prompt for future briefings on this plan.</small></span></label>`}
    <button type="submit" class="btn">${remembered?'Get my briefing':'Share once & get briefing'}</button>
    ${action('privacy','Manage AI privacy','quiet')}
    </form>`;
}
