// Household dates are calendar days. Clamp the original day to month-end
// for Jan 31 → Feb 28 and Feb 29 → Feb 28 in a non-leap year.
const stamp = date => Date.parse(date+'T00:00:00Z');
export function addMonths(date,count) {
  const [y,m,d]=date.split('-').map(Number);
  const last=new Date(Date.UTC(y,m+count,0)).getUTCDate();
  return new Date(Date.UTC(y,m-1+count,Math.min(d,last))).toISOString().slice(0,10);
}

export function goalPace({targetCents,savedCents,dueDate},today) {
  const remainingCents=Math.max(0,targetCents-savedCents);
  const days=(stamp(dueDate)-stamp(today))/86400000;
  const [year,month]=today.split('-').map(Number);
  const [y,m]=dueDate.split('-').map(Number);
  let whole=(y-year)*12+m-month;
  if(addMonths(today,whole)>dueDate)whole--;
  const from=stamp(addMonths(today,whole)), to=stamp(addMonths(today,whole+1));
  // Count in calendar days before dividing to avoid ceil(31000.000000000004).
  const length=(to-from)/86400000;
  const monthlyCents=Math.ceil(remainingCents*length/Math.max(length,whole*length+(stamp(dueDate)-from)/86400000));
  const weeklyCents=Math.ceil(remainingCents*7/Math.max(7,days));
  return {remainingCents,days,monthlyCents,weeklyCents,overdue:remainingCents>0 && days<0,complete:remainingCents===0};
}


export function localDate(profile,now=new Date()) {
  const entries=new Intl.DateTimeFormat('en-US',{timeZone:profile?.timeZone||'UTC',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const {year,month,day}=Object.fromEntries(entries.map(x=>[x.type,x.value]));
  return year+'-'+month+'-'+day;
}

function attributes(state,esc) {
  const {source,primaryAccountId}=state.planning;
  return `data-source="${esc(source)}" data-checking="${esc(primaryAccountId)}" data-version="${state.goals?.version??0}"`;
}

export function goalEditor(state,goal,ui) {
  const {esc,moneyField,btns,action}=ui;
  const today=localDate(state.profile);
  const due=goal?.dueDate||addMonths(today,6);
  return `<form class="form sg-form" id="saving-goal" data-zone="${esc(state.profile?.timeZone)}" data-id="${esc(goal?.id)}" ${attributes(state,esc)}>
    <label>What are you saving for?<input name="label" maxlength="52" placeholder="Vacation" required value="${esc(goal?.label)}"></label>
    ${moneyField('target','Goal amount ($)',goal?.targetCents)}
    <label>Target date<input type="date" name="dueDate" required value="${esc(due)}" min="${goal?.id&&due<today?esc(due):today}"></label>
    ${moneyField('saved','Already set aside ($)',goal?.savedCents||0)}
    <small class="muted">Enter only savings earmarked for this goal. Update this amount when you put money away.</small>
    <output class="sg-rate" aria-live="polite"></output>
    <label class="check"><input type="checkbox" name="protect" ${goal?.budget?'checked':''}>Protect this goal in my budget</label>
    <small class="muted">When on, reserve the first month’s share now, then another each month until your target date. This uses suggested savings first, then investments and extras. Bills, essentials and your cushion come first.</small>
    <small class="muted">You move the money and update your progress. Leave this off to track the goal only.</small>
    ${btns(goal?.id?'Save changes':'Save goal')}
    ${goal?.id?action('goal-remove','Remove goal','quiet sg-remove'):''}
  </form>`;
}

export function wireGoalEditor(form,{usd,cents}) {
  const value=k=>form.elements.namedItem(k).value;
  const render=()=>{
    const targetCents=cents(value('target')), savedCents=cents(value('saved')), dueDate=value('dueDate');
    const output=form.querySelector('output');
    const today=localDate({timeZone:form.dataset.zone||'UTC'});
    output.hidden=!(targetCents>0 && savedCents>=0 && dueDate && dueDate.length===10);
    if(output.hidden)return;
    const g=goalPace({targetCents,savedCents,dueDate},today);
    output.textContent=savedCents>targetCents?'Enter savings up to the goal amount.':g.complete?'You’ve reached this goal.':
      g.days<=0?usd(g.remainingCents)+' left to reach your goal.':
      g.days<=7?usd(g.remainingCents)+' needed in the next '+g.days+(g.days===1?' day.':' days.'):
      g.days<=30?'About '+usd(g.weeklyCents)+' per week to reach your goal.':
      'About '+usd(g.monthlyCents)+' a month or '+usd(g.weeklyCents)+' a week.';
  };
  form.oninput=render;
  render();
}

export function reserveEditor(state,ui) {
  const {moneyField,btns}=ui;
  return `<form class="form sg-form" id="reserve-targets" ${attributes(state,ui.esc)}>
    ${moneyField('emergency','Starter emergency fund ($)',state.goals?.emergencyCents??100000)}
    <label>Long-term reserve in months<input type="number" min="2" max="12" step="1" name="months" inputmode="numeric" required value="${state.goals?.months??3}"></label>
    <small class="muted">These milestones use the same savings as you build up your reserve. Edit the checking cushion in Plan settings.</small>
    ${btns('Save targets')}
  </form>`;
}

export function goalFields(form,cents,remove=false) {
  const {id,version,checking,source}=form.dataset;
  const base={version:Number(version),checking,source};
  if(remove)return {...base,action:'remove',id};
  const data=new FormData(form);
  if(form.id==='reserve-targets')return {...base,action:'reserves',emergencyCents:cents(data.get('emergency')),months:Number(data.get('months'))};
  return {...base,id,action:'save',label:data.get('label'),targetCents:cents(data.get('target')),savedCents:cents(data.get('saved')),dueDate:data.get('dueDate'),protect:data.has('protect')};
}
