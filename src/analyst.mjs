import {assertThat, digest, isSampleAccount, limitRequests, RequestError} from './store.mjs';
import {bankLifetime} from '../public/bank-refresh.mjs';
import {address,paycheckBrief} from '../public/coach-voice.mjs';
import {structuredReply, ResponseFailure} from './responses.mjs';
import {interpretQuestion,validateQuestion} from './penney-chat.mjs';

const focuses = {
  today: 'The app shows checking and the allowance through payday. Explain the biggest constraint on that allowance.',
  spending: 'The app shows the near-term and monthly allowances. Explain what limits optional spending.',
  payday: 'The app shows the stress test result if available. Explain the risk of a smaller, delayed paycheck.'
};
const instructions = [
  'Explain an existing read-only household cash plan in plain English. Address the person directly.',
  'In summary choose the most important reason from the available options for this plan and focus. Prioritize a gap when it constrains spending.',
  'The app supplies all financial statements and exact figures. Amounts in the input are in cents.',
  'In watch, give a specific check in under twenty words. Ask the person to verify something observable, like when a deposit posts or whether a debit has cleared.',
  'Do not ask them to compare totals, recalculate a gap or check the plan itself. Use only facts in the input.',
  'Leave all amounts, counts, dates and spending limits to the app. No digits, spelled-out numbers, placeholders or field names.',
  'The app lists bills needing review separately. Do not repeat those tasks or infer any bill deadlines or payment status.',
  'Never recalculate the plan, promise future income or suggest a payment, product or trade. No markdown or links.',
  'The only allowance for extras through payday is funThroughPayday, which is part of remainingMonthlyFun.',
  'Checking is the balance before reserves. Reserves are planned costs, not proof cash was set aside.',
  'A gap assumes no new deposits through reservesThrough and includes the cushion. It does not imply an overdraft.',
  'The stress scenario is hypothetical, with the next paycheck late and smaller than usual.'
].join(' ');

// The only financial snapshot eligible for a briefing or plan-aware chat.
// No bank objects, bill labels, profile notes or saved goal details.
function factsFor({plan:p,state},includePreview=false) {
  const goal=state.profile.goal;
  const check=p.paycheck;
  const tone=state.coach?.personal?.tone;
  return {
    ...(includePreview?{
      tone:['direct','warm','casual'].includes(tone)?tone:'casual',
      paycheckPreview:check?{
        expectedPay:check.incomeCents,expectedDate:check.date,through:check.followingDate,
        bills:check.billsCents,livingCosts:check.essentialsCents,gas:check.gasCents,groceries:check.groceriesCents,
        remainingAboveCushion:check.marginCents,lowBeforePay:check.beforePayCents,
        smallerLatePay:check.stressIncomeCents,lateDate:check.stressDate,lateLow:check.stressLowCents,
        lateRemainingAboveCushion:check.stressMarginCents
      }:null
    }:{}),
    goal:['stability','balanced','growth'].includes(goal)?goal:'unspecified',
    today:p.forecast.days[0].date, nextPayday:p.periodEnd, reservesThrough:p.protectThrough,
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
// Increment when the recipient, purpose or fields in factsFor expand. A saved
// grant covers changing values for this plan only. It never covers chat text.
const sharingPolicy='openai-briefing-v1';
// This separate policy is for questions and the two previous user turns.
// A pre-existing briefing choice never opts someone into sharing chat text.
const chatPolicy='openai-chat-v1';
// A separate grant is required to combine a question with plan totals.
// Having both briefing and text chat enabled is insufficient on its own.
const planChatPolicy='openai-chat-plan-v1';
async function audienceFor(user,state) {
  const {source,primaryAccountId,savingsAccountIds}=state.planning;
  // Sandbox Plaid account IDs already incorporate the item. Live workspaces
  // are created for one enrollment and sealed separately from the sample.
  const connection=source==='live'?[state.access?.itemId,state.setupUntil]:source==='sample'?state.connection.consentedAt:null;
  return digest(JSON.stringify([sharingPolicy,user.id,source,primaryAccountId,[...savingsAccountIds].sort(),connection]));
}

export async function analystStatus(env,user,context) {
  const {state,revision,plan,feed}=context;
  if(!eligible(env,user) || !plan.source || state.privateBank) return undefined;
  const audience=await audienceFor(user,state);
  const grant=state.analystPrivacy;
  const sameAudience=grant?.audience===audience;
  const mode=grant?.mode==='off'?'off':grant?.mode==='remember' && sameAudience?'remember':'ask';
  const chatEnabled=mode!=='off' && sameAudience && grant.chatPolicy===chatPolicy;
  const planChatEnabled=chatEnabled && grant.planChatPolicy===planChatPolicy;
  // Reject a stale settings dialog, including one opened before a revocation.
  const scope=await digest(JSON.stringify([audience,revision,mode,chatPolicy,chatEnabled,planChatPolicy,planChatEnabled]));
  const preferences={mode,scope,chatEnabled,planChatEnabled};
  if(!env.OPENAI_API_KEY?.trim()) return {...preferences,status:'unconfigured'};
  if(!state.planning.confirmed || !plan.forecast || plan.status!=='ready' || plan.paycheckHold || plan.paydayReview ||
    plan.creditHoldReasons.length || !bankLifetime(plan,feed)) return {...preferences,status:'hold'};
  // Bind the consent to this view, including the account, synced data and plan
  // terms. The advancing wall clock alone does not change a current snapshot.
  const snapshot=await digest(JSON.stringify([scope,
    plan.observedAt,plan.transactionsSyncedAt,plan.providerUpdatedAt,factsFor(context,true)]));
  return {...preferences,status:'ready',snapshot};
}

export async function setAnalystPrivacy(env,user,context,form) {
  assertThat(eligible(env,user),403,'AI briefings are private to the invited account.');
  const {mode,scope}=form;
  assertThat(['ask','off','remember'].includes(mode) && typeof scope==='string' &&
    (form.chatEnabled===undefined || typeof form.chatEnabled==='boolean') &&
    (form.planChatEnabled===undefined || typeof form.planChatEnabled==='boolean'),400,'Choose an AI privacy setting.');
  const status=await analystStatus(env,user,context);
  assertThat(status?.scope===scope,409,'Your plan or AI privacy setting changed. Reopen AI privacy.');
  const {state}=context;
  const chatEnabled=mode!=='off' && (form.chatEnabled??status.chatEnabled);
  const planChatEnabled=chatEnabled && (form.planChatEnabled??status.planChatEnabled);
  if((mode==='remember' && status.mode!=='remember') || (chatEnabled && !status.chatEnabled) ||
    (planChatEnabled && !status.planChatEnabled))
    assertThat(status.status==='ready',409,'Refresh your plan before allowing new AI sharing.');
  if(mode==='off') state.analystPrivacy={mode};
  else if(mode==='remember' || chatEnabled)
    state.analystPrivacy={mode,audience:await audienceFor(user,state),
      ...(chatEnabled?{chatPolicy}:{}),...(planChatEnabled?{planChatPolicy}:{})};
  else delete state.analystPrivacy;
}

export async function requestChat(env,db,user,form,readPlan) {
  assertThat(eligible(env,user),403,'This chat option is private to the invited account.');
  assertThat(typeof form.snapshot==='string' && ['sample','plaid','live'].includes(form.source),400,'Reopen Penney to ask.');
  const current=async()=>{
    const context=await readPlan();
    const status=await analystStatus(env,user,context);
    assertThat(status?.status==='ready' && status.snapshot===form.snapshot && context.plan.source===form.source,
      409,'Your plan or sharing choice changed. Refresh Penney before asking again.');
    assertThat(status.chatEnabled,403,'Check your chat sharing preference before sending a question.');
    return {context,planChatEnabled:status.planChatEnabled};
  };
  await current();
  validateQuestion(form);
  await limitRequests(db,'analyst-chat/'+user.id,3600,40);
  const {context,planChatEnabled}=await current();
  const reply=await interpretQuestion(env,form,context.state.coach?.personal?.tone,
    planChatEnabled?factsFor(context,true):undefined);
  await current();
  return {snapshot:form.snapshot,...reply};
}

const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const dates=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const dayLabel=day=>dates.format(new Date(day+'T12:00:00Z'));

const money=cents=>dollars.format(cents/100);

// Even a valid dollar placeholder can be given the wrong meaning. Build the
// complete financial statements here, with the model limited to commentary.
function planFigures({amountsInCents:a,stressScenario:stress,nextPayday},focus) {
  const payday=dayLabel(nextPayday);
  if(focus==='spending')
    return `Your allowance for extras through ${payday} is ${money(a.funThroughPayday)}. That’s part of the ${money(a.remainingMonthlyFun)} remaining this month.`;
  if(focus==='payday')
    return !stress ? `Your next expected payday is ${payday}. There isn’t enough reliable pay history to model a delayed check.` :
      `If your next check arrives three days late and a quarter smaller, the forecast ${stress.fallsBelowCushion?'dips below':'stays at or above'} your ${money(a.cushion)} cushion. The projected low is on ${dayLabel(stress.lowDate)}.`;
  return `Your checking balance is ${money(a.checking)}. Your plan allows ${money(a.funThroughPayday)} for extras through ${payday}.`;
}

function insightsFor({amountsInCents:a,reservesThrough,stressScenario:stress,paycheckPreview:check},focus) {
  const through=dayLabel(reservesThrough);
  // Order also determines which fact appears if the provider is unavailable.
  const insights=new Map();
  if(check) {
    if(check.lowBeforePay<0) insights.set('timingRisk',
      'Let’s check which debits could clear before payday so there’s a plan for that gap.');
    if(check.gas>0 && check.groceries>0) insights.set('protectEssentials',
      'Let’s keep gas and groceries in the budget before we talk about extras.');
    if(check.lateRemainingAboveCushion<0 && focus!=='payday') insights.set('smallerPay',
      'In the smaller, late paycheck scenario, we’d end up '+money(-check.lateRemainingAboveCushion)+' short of the cushion by '+dayLabel(check.through)+'.');
    if(focus==='spending') insights.set('nextCheck',
      'The '+money(check.expectedPay)+' expected on '+dayLabel(check.expectedDate)+' hasn’t been added to that allowance.');
  }
  if(a.gap>0 && !check) insights.set('gapWithoutDeposits',
    `Without another deposit by ${through}, checking would be ${money(a.gap)} short of covering planned costs and keeping your ${money(a.cushion)} cushion.`);
  if(a.pendingDebits>0) insights.set('pendingDebits',
    `The plan accounts for ${money(a.pendingDebits)} in pending debits that may still reduce your balance.`);
  if(a.heldForLater>0) insights.set('futureReserve',
    `Your plan holds back ${money(a.heldForLater)} for later expenses in the forecast.`);
  if(focus!=='payday' && stress?.fallsBelowCushion) insights.set('paycheckRisk',
    `If your paycheck arrives three days late and a quarter smaller, checking could dip below your ${money(a.cushion)} cushion.`);
  if(!check && (a.reservedForBills>0 || a.livingCosts>0)) insights.set('plannedCosts',
    `Planned reserves through ${through} include ${money(a.reservedForBills)} for bills and ${money(a.livingCosts)} for living costs.`);
  if(a.cushion>0 && !(focus==='payday' && stress)) insights.set('checkingCushion',`The plan aims to keep ${money(a.cushion)} in checking after expenses.`);
  insights.set('incomeTiming','Expected pay won’t increase your spending allowance until the deposit posts.');
  return insights;
}

function briefingSchema(insights) {
  return {type:'object',additionalProperties:false,required:['summary','watch'],properties:{
    summary:{type:'string',enum:[...insights.keys()]},
    watch:{type:'string',pattern:'^[^0-9{}$%<>@]{1,200}$'}
  }};
}
function commentary(text) {
  if(typeof text!=='string') throw new ResponseFailure('format');
  const clean=text.replace(/[\t\r\n ]+/g,' ').trim();
  if(!clean || clean.length>200 || /[\p{N}\p{Sc}\p{C}<>@%]|https?:|www\./iu.test(clean))
    throw new ResponseFailure('format');
  if(/[{}]|\b(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dollars?|cents?|percent)\b/i.test(clean))
    throw new ResponseFailure('reference');
  return clean;
}

export async function requestBriefing(env,db,user,form,readPlan) {
  assertThat(eligible(env,user),403,'AI briefings are private to the invited account.');
  const remembered=form.useRemembered===true && form.consent===undefined;
  const once=form.consent===true && form.useRemembered===undefined;
  assertThat((once||remembered) && typeof form.focus==='string' && Object.hasOwn(focuses,form.focus) &&
    typeof form.snapshot==='string' && ['sample','plaid','live'].includes(form.source),
    400,'Choose a topic and confirm how to share your plan.');
  assertThat(env.OPENAI_API_KEY?.trim(),503,'Penney can’t create a briefing right now. Your cash plan is unchanged.');
  const current=async()=>{
    const context=await readPlan();
    const status=await analystStatus(env,user,context);
    assertThat(status?.status==='ready' && status.snapshot===form.snapshot && context.plan.source===form.source,
      409,'Your plan changed or expired. Refresh it before requesting a briefing.');
    assertThat(status.mode!=='off' && (!remembered || status.mode==='remember'),
      403,'Check your AI privacy setting before requesting a briefing.');
    return context;
  };
  const context=await current();
  // Older clients consented to the original fields only.
  const facts=factsFor(context,form.includePreview===true);
  const personal=context.state.coach?.personal;
  const standard=planFigures(facts,form.focus);
  const figures=facts.paycheckPreview && form.focus!=='spending'
    ? paycheckBrief(context.plan.paycheck,personal,form.focus)
    : facts.tone ? address(personal,standard) : standard;
  const insights=insightsFor(facts,form.focus);
  let briefing;
  try {
    await limitRequests(db,'analyst/'+user.id,3600,6);
    // The rate-limit write may have raced a revocation in another tab.
    await current();
    const reply=await structuredReply(env,{name:'cash_plan_briefing',schema:briefingSchema(insights),
      maxOutputTokens:700,timeoutMs:22000,input:facts,
      instructions:instructions+' '+focuses[form.focus]+(facts.tone?
        ' Use the requested tone for watch. Casual means friendly and candid, warm means encouraging, direct means concise. No greeting. '+
        'The paycheck preview assumes just the expected check through the following payday. It is never spendable now. '+
        'When cash could run short before payday, focus on the timing of debits. When essentials are tight, consider fuel or grocery spending. Never assume a deposit has arrived.':'')});
    if(!reply || Object.keys(reply).sort().join()!=='summary,watch') throw new ResponseFailure('format');
    if(!insights.has(reply.summary)) throw new ResponseFailure('reference');
    briefing={engine:'openai',summary:figures+' '+insights.get(reply.summary),watch:commentary(reply.watch)};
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
    const watch=facts.amountsInCents.pendingDebits
      ? 'Check which pending payments have posted before making another payment.'
      : 'Confirm the next deposit has posted before counting it as spending money.';
    briefing={engine:'plan',reason,summary:figures+' '+insights.values().next().value,watch};
  }
  await current();
  return {snapshot:form.snapshot,focus:form.focus,...briefing};
}
