import {pushSupport,currentEndpoint,subscribePush,unsubscribePush} from './push-client.mjs';

const types={
  payday:['Paychecks','New payroll deposits that have posted'],
  due:['Upcoming bills','Open bills due within three days'],
  paid:['Payment matches','Bills matched to posted debits'],
  shortfall:['Cash shortfalls','Bills or your checking cushion at risk'],
  spending:['Spending allowance','20% or less of the monthly allowance left'],
  savings:['Savings opportunities','Room to save after planned expenses'],
  connection:['Bank connection','Failed updates or delays of two days'],
};
const links={plan:'See plan',forecast:'See forecast',accounts:'See accounts',bills:'See bills',payday:'Review payday'};
const shapes={
  alerts:'M18 9a6 6 0 0 0-12 0c0 6-3 6-3 8h18c0-2-3-2-3-8 M10 20q2 2 4 0',
  payday:'M4 5h16v14H4z M8 5V3 M16 5V3 M4 9h16 M12 12v4 M10 14h4',
  due:'M5 3h14v18l-3-2-4 2-4-2-3 2z M9 8h6 M9 12h4',
  paid:'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M8 12l3 3 5-6',
  shortfall:'M3 5v14h18 M6 8l5 5 4-3 5 5 M16 15h4v-4',
  spending:'M20 8V6H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h15V9H5 M5 6l11-3 1 3 M20 12h-5v4h5',
  savings:'M3 19h18 M4 15l5-5 4 3 7-8 M14 5h6v6',
  connection:'M3 9l9-6 9 6H3 M6 12v5 M12 12v5 M18 12v5 M3 20h18',
  night:'M20 15a9 9 0 0 1-11-11 9 9 0 1 0 11 11z',
};
const icon=key=>`<svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path d="${shapes[key]}"/></svg>`;
const unread=info=>(info?.items||[]).filter(item=>!item.read);
const hour=time=>{const [h,m]=time.split(':');return (Number(h)%12||12)+(m==='00'?'':':'+m)+(h<12?' AM':' PM');};

export function alertBell(info,active) {
  const n=unread(info).length;
  return `<button type="button" class="alert-bell" data-action="nav" data-view="alerts" aria-label="Alerts, ${n} unread" title="Alerts" ${active?'aria-current="page"':''}>
    ${icon('alerts')}${n?'<span>'+n+'</span>':''}</button>`;
}
export function alertPrefs({prefs,zone},{esc,check,btns}) {
  return `<form id="alerts-prefs" class="form">
    <fieldset class="alert-choices"><legend>Show in Alerts and on enabled devices</legend>
      ${Object.entries(types).map(([k,[title,sub]])=>`<label class="check"><input type="checkbox" name="kind" value="${k}" ${prefs.kinds.includes(k)?'checked':''}><span>${title}<small>${sub}</small></span></label>`).join('')}
    </fieldset>
    <div>${check('quiet','Pause push during quiet hours',prefs.quiet)}
    <p class="small muted">${esc(zone)} · Your inbox still updates.</p></div>
    <div class="alert-times">
      <label>Start<input type="time" name="start" value="${esc(prefs.start)}" required></label>
      <label>End<input type="time" name="end" value="${esc(prefs.end)}" required></label>
    </div>
    ${btns("Save preferences")}
  </form>`;
}
function pushPanel(info,source,{action,nav,esc}) {
  const supported=pushSupport();
  const on=!!info.deviceId;
  const install=supported==='install';
  let instructions='',controls='';
  if(!info.eligible) {
    instructions=source==='live'?'Start your 60-day review to enable phone notifications.':
      'Phone notifications are available during an active private bank review.';
    if(source==='live') controls=nav('accounts','Review setup →');
  } else if(on) {
    instructions='One device is enrolled. Financial details stay inside PennyKeel.';
    if(!info.registered) instructions+=' Bank updates are delayed until the connection is restored.';
    if(info.failed) instructions+=' The last delivery failed. Check your settings and send a test.';
    if(!info.registered) controls+=action('push-retry','Retry bank alerts','smallbtn');
    controls+=action('push-test','Send test','smallbtn')+action('push-stop','Turn off');
    if(supported==='ready') controls+=action('push-start','Use this device','quiet','data-switch-device hidden');
  } else if(install) {
    instructions='In Safari, tap Share, then Add to Home Screen. Open PennyKeel from its icon and return to Alerts to turn on notifications.';
  } else if(supported==='denied') {
    instructions='Allow PennyKeel notifications in your device settings, then come back to enable them here.';
  } else if(supported==='unsupported') {
    instructions='Open PennyKeel in a browser that supports web push to enable notifications.';
  } else {
    instructions=(info.expired?'Your subscription expired. ':'')+'Get a private notification when your plan changes. Amounts and bill names stay inside PennyKeel.';
    controls=action('push-start','Set up notifications','smallbtn');
  }
  return `<section class="alert-phone">
    <div class="between"><span class="eyebrow">Device notifications</span><span class="alert-mode">${on?'On':'Off'}</span></div>
    <h2>${on?'Push is on':install && info.eligible?'Add to Home Screen':'Get notified'}</h2>
    <p>${esc(instructions)}</p>
    ${on?'<p class="small" data-local-device></p>':''}
    <div class="actions">${controls}${action('alert-preview','Preview')}</div>
  </section>`;
}
export function alertPreview({action}) {
  return `<div class="alert-preview">
    <div class="between"><b><span class="mark" aria-hidden="true"></span>PennyKeel</b><span class="small">now</span></div>
    <p>You have an update. Sign in to review your alerts.</p>
    </div><p class="small muted">An example of a lock-screen notification. No message was sent.</p>
    <div class="actions foot-action">${action('close','Done','btn')}</div>`;
}
export function alertsPage(info,source,waiting,ui) {
  const {intro,section,action,nav,esc,note}=ui;
  if(!info) return intro('Alerts')+section('Alerts unavailable',note('Reopen PennyKeel to load the latest alerts.'));
  const {items,prefs}=info,n=unread(info).length;
  const sorted=[...items].sort((a,b)=>Number(a.read)-Number(b.read)||Number(b.priority==='high')-Number(a.priority==='high'));
  const buttons=action('alert-settings','Preferences','smallbtn secondary');
  const empty=!source?'Connect an account or try a sample household to see alerts here.':
    !prefs.kinds.length?'All alert types are off. Use Preferences to turn them back on.':
    waiting?'Checking for updates. Alerts will appear here as activity becomes available.':
    'No current alerts. New alerts will appear here when your plan changes.';
  const rows=sorted.map(a=>`<li class="alert-item ${a.read?'seen':''} ${a.priority==='high'?'urgent':''}">
    <div class="alert-symbol">${icon(a.kind)}</div>
    <div><h3>${esc(a.title)}${a.read?'':'<i aria-label="Unread"></i>'}</h3>
      <p>${esc(a.detail)}</p>
      <div class="actions">${nav(a.view,links[a.view]+' →')}
        ${a.read?'<span class="small muted">Read</span>':action('alert-read','Mark read','quiet','data-id="'+esc(a.id)+'"')}</div>
    </div>
    </li>`).join('');
  return intro('Alerts',source?buttons:'')+`<div class="panels">
    <section class="panel alert-inbox">
      <div class="between"><h2>Inbox ${n?'<span>'+n+' new</span>':''}</h2>
        ${n?action('alert-read','Mark all read'):''}</div>
      ${rows?'<ul>'+rows+'</ul><small class="muted">Resolved alerts leave your inbox automatically.</small>':
        '<div class="alert-empty">'+icon('paid')+'<p>'+esc(empty)+'</p>'+(!source?nav('accounts','Open Accounts →'):'')+'</div>'}
    </section>
    <aside class="stack">
      ${pushPanel(info,source,ui)}
      ${source?`<section class="panel alert-summary">
        <h2>Alert settings</h2>
        <p>${icon('alerts')}${prefs.kinds.length} of ${Object.keys(types).length} alert types on</p>
        <p>${icon('night')}${prefs.quiet?'Quiet from '+hour(prefs.start)+' to '+hour(prefs.end):'Quiet hours off'}</p>
        <small class="muted">${esc(info.zone)}</small>
      </section>`:''}
    </aside></div>`;
}
export async function sameDevice(deviceId) {
  const endpoint=await currentEndpoint();
  if(!endpoint) return false;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')===deviceId;
}
export async function deviceStatus(app,info) {
  const target=app.querySelector('[data-local-device]');
  if(!target || !info?.deviceId) return;
  const local=await sameDevice(info.deviceId);
  if(!target.isConnected) return;
  target.textContent=local?'This device receives notifications.':'This browser is not the enrolled device.';
  const change=app.querySelector('[data-switch-device]');
  if(change) change.hidden=local;
}

// The OS prompt must run directly in a click handler. Prepare keys and
// register the worker before the user sees the final opt-in button.
export async function setupPush(info,request,{action,openDialog,note,esc,err}) {
  const [{publicKey}]=await Promise.all([request({action:'prepare'}),currentEndpoint()]);
  openDialog('Enable notifications?',note((info.deviceId?'This replaces the previously enrolled device. ':'')+
    'PennyKeel will check for new bank activity during your review and send private alerts to this device, even when the app is closed. You can turn them off at any time.')+
    note('Your bank may report updates several hours after a transaction.')+err+
    '<div class="actions">'+action('close','Cancel')+
    action('push-enable','Enable notifications','btn','data-key="'+esc(publicKey)+'"')+'</div>');
}
export {subscribePush,unsubscribePush};
