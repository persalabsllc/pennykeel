import {assertThat, digest, isSampleAccount, limitRequests, RequestError} from './store.mjs';
import {bankLifetime} from '../public/bank-refresh.mjs';
import {structuredReply, ResponseFailure} from './responses.mjs';

const focuses = {
  today: 'Identify the most important constraint or priority before the next payday.',
  spending: 'Explain what limits near-term fun spending and how the monthly allowance relates to it.',
  payday: 'Discuss sensitivity to a smaller, delayed paycheck. If there is no stress test, explain that uncertainty.'
};
const instructions = [
  'Explain an existing read-only household cash plan. Speak directly to the person in plain English.',
  'Use only facts in the input. Return a concise explanation in summary and a specific item to verify in watch.',
  'Use at most two short sentences per field. No markdown, links, payment instructions, products or trades.',
  'Never recalculate or change the plan. Do not promise future income or imply that any payment was made.',
  'The fun allowance through payday is part of the remaining monthly fun budget. They do not add together.',
  'Checking is before reserves. A gap is relative to the cushion and reserves, not necessarily an overdraft.',
  'The stress scenario is hypothetical, with the next paycheck three days late and a quarter smaller.',
  'Amounts are US cents. For any money, date or count use a listed placeholder, e.g. {funThroughPayday}.',
  'Use only the short placeholder names without a prefix. The app inserts exact values and currency symbols.',
  'Do not write any numbers or dates yourself. If a value is missing, omit it.'
].join(' ');

// This is the entire model input. No transaction, account, credit, profile or
// bill object (including user-entered labels) crosses the provider boundary.
function factsFor({plan:p,state}) {
  const count=kind=>p.actions.filter(a=>a.decision===kind).length;
  const goal=state.profile.goal;
  return {
    goal:['stability','balanced','growth'].includes(goal)?goal:'unspecified',
    today:p.forecast.days[0].date, nextPayday:p.periodEnd, reservesThrough:p.protectThrough,
    billCounts:{fundedDueSoon:count('pay'), needVerification:count('verify'),
      inProgress:p.actions.filter(a=>a.inFlight && a.decision!=='paid').length},
    amountsInCents:{
      checking:p.availableCents, reservedForBills:p.billsReservedCents, livingCosts:p.essentialsCents,
      cushion:p.cushionCents, pendingDebits:p.pendingOutflowCents, gap:p.shortfallCents,
      heldForLater:p.futureReserveCents, funThroughPayday:p.safeToSpendCents,
      remainingMonthlyFun:p.monthlyFunRemainingCents, suggestedSavings:p.savingsCents
    },
    stressScenario:p.stressLow ? {fallsBelowCushion:!!p.stressLow.firstBreach,lowDate:p.stressLow.date} : null
  };
}

const eligible=(env,user)=>Boolean(user?.id && user.id===env.PENNYKEEL_LIVE_MEMBER_ID && !isSampleAccount(user.email));
export async function analystStatus(env,user,context) {
  const {state,revision,plan,feed}=context;
  if(!eligible(env,user) || !plan.source || state.privateBank) return undefined;
  if(!env.OPENAI_API_KEY?.trim()) return {status:'unconfigured'};
  if(!state.planning.confirmed || !plan.forecast || plan.status!=='ready' || plan.paydayReview ||
    plan.creditHoldReasons.length || !bankLifetime(plan,feed)) return {status:'hold'};
  // Bind the consent to this view, including the account, synced data and plan
  // terms. The advancing wall clock alone does not change a current snapshot.
  const snapshot=await digest(JSON.stringify([user.id,revision,plan.source,state.planning.primaryAccountId,
    plan.observedAt,plan.transactionsSyncedAt,plan.providerUpdatedAt,factsFor(context)]));
  return {status:'ready',snapshot};
}

const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const dates=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const dayLabel=day=>dates.format(new Date(day+'T12:00:00Z'));

// Use one allowlist for both the provider's schema and our own renderer.
// Unknown dates, counts and amounts must never be inferred from model text.
function referenceValues(facts) {
  const values=new Map();
  for(const [name,cents] of Object.entries(facts.amountsInCents))
    if(Number.isSafeInteger(cents)) values.set(name,dollars.format(cents/100));
  for(const [name,count] of Object.entries(facts.billCounts))
    if(Number.isSafeInteger(count)) values.set(name,String(count));
  for(const name of ['today','nextPayday','reservesThrough']) values.set(name,dayLabel(facts[name]));
  if(facts.stressScenario?.lowDate) values.set('lowDate',dayLabel(facts.stressScenario.lowDate));
  return values;
}
function briefingSchema(values) {
  const pattern='^(?:[^0-9{}$%<>@]|\\{(?:'+[...values.keys()].join('|')+')\\})+$';
  const field={type:'string',pattern};
  return {type:'object',additionalProperties:false,required:['summary','watch'],properties:{summary:field,watch:field}};
}
function renderText(text,values) {
  if(typeof text!=='string') throw new ResponseFailure('format');
  const clean=text.replace(/[\t\r\n ]+/g,' ').trim();
  if(!clean || clean.length>420 || /[\p{N}\p{Sc}\p{C}<>@%]|https?:|www\./iu.test(clean))
    throw new ResponseFailure('format');
  const result=clean.replace(/\{([a-zA-Z]+)\}/g,(_,key)=>{
    if(!values.has(key)) throw new ResponseFailure('reference');
    return values.get(key);
  });
  if(/[{}]/.test(result)) throw new ResponseFailure('reference');
  return result;
}

// This path runs on the checked snapshot without a retry or another bank read.
function planSummary(facts,focus,values) {
  const {amountsInCents:a,billCounts:b,stressScenario:stress}=facts;
  const v=name=>values.get(name);
  let summary;
  if(focus==='spending') {
    summary=`Your spending allowance through ${v('nextPayday')} is ${v('funThroughPayday')}. That’s part of the ${v('remainingMonthlyFun')} remaining this month.`;
  } else if(focus==='payday') {
    summary=!stress ? `Your next expected payday is ${v('nextPayday')}. There isn’t enough reliable pay history to model a delayed check.` :
      `If your next check arrives three days late and a quarter smaller, the forecast ${stress.fallsBelowCushion?'dips below':'stays at or above'} your ${v('cushion')} cushion. The projected low is on ${v('lowDate')}.`;
  } else {
    summary=`Your plan reserves ${v('reservedForBills')} for bills and ${v('livingCosts')} for living costs through ${v('reservesThrough')}.`;
    if(b.fundedDueSoon) summary+=` ${b.fundedDueSoon} funded ${b.fundedDueSoon===1?'bill is':'bills are'} due soon.`;
  }
  const watch=a.gap>0 ? `Your plan is ${v('gap')} short of covering reserves and the ${v('cushion')} cushion. Check the bill register and pending debits.` :
    b.needVerification ? `Review ${b.needVerification===1?'the bill':v('needVerification')+' bills'} marked “Review first” in the bill register.` :
    b.inProgress || a.pendingDebits ? 'Check which pending payments have posted before making another payment.' :
    'Confirm the next deposit has posted before counting it as spending money.';
  return {summary,watch};
}

export async function requestBriefing(env,db,user,form,readPlan) {
  assertThat(eligible(env,user),403,'AI briefings are private to the invited account.');
  assertThat(form.consent===true && typeof form.focus==='string' && Object.hasOwn(focuses,form.focus) &&
    typeof form.snapshot==='string' && ['sample','plaid','live'].includes(form.source),
    400,'Choose a topic and confirm sharing this plan with OpenAI once.');
  assertThat(env.OPENAI_API_KEY?.trim(),503,'OpenAI is not connected. Your cash plan is unchanged.');
  const current=async()=>{
    const context=await readPlan();
    const status=await analystStatus(env,user,context);
    assertThat(status?.status==='ready' && status.snapshot===form.snapshot && context.plan.source===form.source,
      409,'Your plan changed or expired. Refresh it before requesting a briefing.');
    return context;
  };
  const facts=factsFor(await current());
  const values=referenceValues(facts);
  let briefing;
  try {
    await limitRequests(db,'analyst/'+user.id,3600,6);
    const reply=await structuredReply(env,{name:'cash_plan_briefing',schema:briefingSchema(values),
      maxOutputTokens:700,timeoutMs:22000,input:facts,
      instructions:[instructions,focuses[form.focus],'Allowed placeholders',...[...values.keys()].map(k=>'{'+k+'}')].join(' ')});
    if(!reply || Object.keys(reply).sort().join()!=='summary,watch') throw new ResponseFailure('format');
    briefing={engine:'openai',summary:renderText(reply.summary,values),watch:renderText(reply.watch,values)};
  } catch (error) {
    const limited=error instanceof RequestError && error.code===429;
    if(!limited && !(error instanceof ResponseFailure)) throw error;
    const reason=limited?'limit':error.reason;
    console.warn('PennyKeel briefing fallback',reason);
    // Older clients cannot distinguish a local summary from an AI response.
    if(form.allowPlanSummary!==true) {
      if(limited) throw error;
      throw new RequestError(503,'The AI briefing is unavailable. Reload PennyKeel for a plan summary.');
    }
    briefing={engine:'plan',reason,...planSummary(facts,form.focus,values)};
  }
  await current();
  return {snapshot:form.snapshot,focus:form.focus,...briefing};
}
