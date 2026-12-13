import {assertThat, digest, isSampleAccount, limitRequests, RequestError} from './store.mjs';
import {bankLifetime} from '../public/bank-refresh.mjs';
import {structuredReply} from './responses.mjs';

const focuses = {
  today: 'Identify the most important constraint or priority before the next payday.',
  spending: 'Explain what limits near-term fun spending and how the monthly allowance relates to it.',
  payday: 'Discuss sensitivity to a smaller, delayed paycheck. If there is no stress test, explain that uncertainty.'
};
const schema = {
  type: 'object', additionalProperties: false, required: ['summary','watch'],
  properties: {summary:{type:'string'}, watch:{type:'string'}}
};
const instructions = [
  'Explain an existing read-only household cash plan. Speak directly to the person in plain English.',
  'Use only facts in the input. Return a concise explanation in summary and a specific item to verify in watch.',
  'Use at most two short sentences per field. No markdown, links, payment instructions, products or trades.',
  'Never recalculate or change the plan. Do not promise future income or imply that any payment was made.',
  'The fun allowance through payday is part of the remaining monthly fun budget. They do not add together.',
  'Checking is before reserves. A gap is relative to the cushion and reserves, not necessarily an overdraft.',
  'The stress scenario is hypothetical, with the next paycheck three days late and a quarter smaller.',
  'Amounts are US cents. To mention a figure use its exact {fieldName} placeholder, e.g. {funThroughPayday}.',
  'Use only placeholders for money. Do not write digits, dates or currency symbols. The app inserts exact amounts.'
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
function renderText(text,amounts) {
  if(typeof text!=='string' || !text.trim() || text.length>420 ||
    /[\p{N}\p{Sc}\p{C}<>@%]|https?:|www\./iu.test(text)) throw Error('Invalid briefing');
  const result=text.trim().replace(/\{([a-zA-Z]+)\}/g,(_,key)=>{
    if(!Object.hasOwn(amounts,key) || !Number.isSafeInteger(amounts[key])) throw Error('Unknown plan field');
    return dollars.format(amounts[key]/100);
  });
  if(/[{}]/.test(result)) throw Error('Invalid plan field');
  return result;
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
  await limitRequests(db,'analyst/'+user.id,3600,6);
  let summary,watch;
  try {
    const reply=await structuredReply(env,{name:'cash_plan_briefing',schema, maxOutputTokens:700,
      instructions:instructions+' '+focuses[form.focus], input:facts});
    if(Object.keys(reply).sort().join()!=='summary,watch') throw Error('Invalid briefing');
    summary=renderText(reply.summary,facts.amountsInCents);
    watch=renderText(reply.watch,facts.amountsInCents);
  } catch {
    throw new RequestError(503,'The AI briefing is unavailable. Your cash plan is unchanged.');
  }
  await current();
  return {snapshot:form.snapshot,focus:form.focus,summary,watch};
}
