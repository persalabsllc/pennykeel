// Penney answers from the same account, feed and plan as the rest of the app.
// Chat interpretation is optional. All amounts, dates, and payment evidence
// come from the local plan. Briefings are a separate permission.
import {householdAnswer,payReportAnswer} from './household-chat.mjs';
import {orb} from './mobile.mjs';
import {purchaseAmount,datedPurchase,paycheckMention,project as projectPurchase} from './purchase.mjs';
import {simulate} from './projection.mjs';
import {bankAligned} from './bank-refresh.mjs';
import {billStatus} from './bill-status.mjs';
import {categoryGroups} from './spending.mjs';
import {address} from './coach-voice.mjs';

const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd = n => Number.isSafeInteger(n) ? money.format(n/100) : 'unavailable';
const date = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const day = s => s && Number.isFinite(Date.parse(s)) ? date.format(new Date(s)) : 'unknown date';
const billDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const clock = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const reply = (text,view,cta,extra) => ({text,view,cta,...extra});
const budget = (text,extra) => reply(text,'budget','View budget',extra);
const prompts = {weekend:'What can I spend this weekend?',savings:'How much should I save?',outlook:'Will I be better off next month?',priorities:'What should I protect first?',goal:'Help me set a savings goal',
  noPay:'What if there are no deposits?',math:'Show the math',onTime:'What if it’s on time?',spend:'What can I spend?',bills:'Any bills due?',pay:'When is payday?',late:'What if pay is late?',
  food:'Gas and groceries?',buy:'Can I spend $40?',explain:'Show the math',month:'What about last month?',dining:'Dining this month?',today:'How am I doing?'};

function bankHold(c) {
  const {plan:p,state,bank:b,source}=c, selected=state?.planning;
  if(!source || !selected?.primaryAccountId)
    return reply('Let’s start with a checking account so I can see your plan.','accounts','Set up checking');
  if(c.waiting || c.bankError || selected.source!==source || !bankAligned(p,b,selected))
    return reply('Let’s refresh checking first. I’ll wait for current bank data before quoting amounts or confirming a payment.','accounts','Check connection');
  return null;
}

function planHold({plan:p,bank,state}) {
  if(p.paydayReview || bank.payday?.newIds?.length || p.forecast?.confirmPayday)
    return reply('A deposit may already be in your balance. Let’s check payday before counting it again.','payday','Review payday');
  if(p.creditHoldReasons?.length)
    return reply('We need to review a credit item before planning any extras.','credit','Review credit');
  if(p.status!=='ready' || !p.forecast || !state.planning.confirmed || !Number.isSafeInteger(p.safeToSpendCents) || p.safeToSpendCents<0)
    return reply(p.issues?.[0] || 'Let’s finish your plan before we talk about extra spending.','details','Review plan');
  return null;
}

function purchase(p,n) {
  const left=p.safeToSpendCents-n;
  const lower=p.paycheck?.lowBalanceCents;
  const low=Number.isSafeInteger(lower) && !p.paycheckHold ? lower-n : null;
  const short=low!=null && low<p.cushionCents;
  const context={amount:n};
  const statement=!p.safeToSpendCents
    ? `I’d wait on the ${usd(n)}. There’s no room for extras through ${day(p.periodEnd)}. Want to try a later date?`
    : left<0
    ? `${usd(n)} is ${usd(-left)} over your ${usd(p.safeToSpendCents)} extras budget through ${day(p.periodEnd)}.`
    : `Spending ${usd(n)} would leave ${usd(left)} for extras through ${day(p.periodEnd)}.`;
  const warning=short && p.safeToSpendCents ? ` I’d hold off. Checking could dip ${usd(p.cushionCents-low)} below your cushion on ${day(p.paycheck.lowDate)}.` :
    p.actions?.some(a=>a.decision==='verify') ? ' Some bills still need a check.' : '';
  return budget(statement+warning,{context,next:['late','explain','bills']});
}

function paycheck(p,scenario,amount=0) {
  const pay=p.paycheck;
  if(!pay && !p.paycheckHold && scenario==='late') {
    const index=(p.forecast.days||[]).findIndex(d=>d.date===p.periodEnd);
    const delay=p.forecast.delayDays;
    if(index>=0 && Number.isSafeInteger(delay) && p.forecast.days[index+delay])
      return missedPay(p,amount,p.forecast.days[index+delay].date);
  }
  if(!pay || p.paycheckHold || pay.date!==p.periodEnd) return reply(p.paycheckHold ||
    `Your next payday is set for ${day(p.periodEnd)}. I need a take-home estimate and the following payday to test how far it’ll stretch.`,'payday','Review payday');
  const late=scenario==='late';
  const when=late?pay.stressDate:pay.date, income=late?pay.stressIncomeCents:pay.incomeCents;
  const low=(late?pay.stressLowCents:pay.lowBalanceCents)-amount;
  const lowDate=late?pay.stressLowDate:pay.lowDate;
  const gap=low-pay.cushionCents;
  const lead=late ? (when>pay.followingDate ?
    `A late check on ${day(when)} would fall outside this window. I’m counting no deposits through ${day(pay.followingDate)}.` :
    `Let’s test a smaller check of ${usd(income)} arriving on ${day(when)}.`) :
    `We’re expecting about ${usd(income)} on ${day(when)}. I won’t count it as spending money until it posts.`;
  const risk=gap===0?'right at your cushion':`${usd(Math.abs(gap))} ${gap<0?'below':'above'} your cushion`;
  const detail=amount?`With that ${usd(amount)} purchase, checking`:'Checking';
  const costs=!late && !amount ? ` We’ve planned for ${usd(pay.billsCents)} in bills and ${usd(pay.essentialsCents)} in essentials through ${day(pay.followingDate)}.` : '';
  return reply(`${lead}${costs} ${detail} could reach a low of ${usd(low)} on ${day(lowDate)}, ${risk}.`,
    'payday','See paycheck preview',{context:{amount,late},next:[late?'buy':'late','food','bills']});
}

function missedPay(p,amount=0,delayThrough) {
  const end=delayThrough || p.paycheck?.followingDate || p.protectThrough;
  const days=(p.forecast.days||[]).filter(d=>d.date<=end);
  if(!days.length)return reply('Test the no-income scenario in your forecast.','forecast','View forecast');
  const {low,headroomCents}=simulate({...p.forecast,days},{scenario:'none',cadence:'once',amountCents:0,purchaseCents:amount});
  const cost=amount?' after that '+usd(amount)+' purchase':'';
  const risk=headroomCents?' '+usd(Math.abs(headroomCents))+(headroomCents<0?' below':' above'):' right at';
  const note=delayThrough ? 'Payday is set for '+day(p.periodEnd)+'. Let’s allow '+p.forecast.delayDays+' extra days. ' : '';
  return reply(note+'With no deposits through '+day(days.at(-1).date)+cost+', checking could drop to '+usd(low.lowCents)+' on '+day(low.date)+','+risk+' your cushion.','forecast','View forecast',{context:{amount,late:!!delayThrough}});
}

function essentials({plan:p,state}) {
  const split=state.coach?.essentials, profile=state.profile;
  if(!split || !profile || ![split.gasCents,split.groceriesCents,split.otherCents].every(Number.isSafeInteger) ||
    split.gasCents+split.groceriesCents+split.otherCents!==profile.essentialsCents)
    return budget(`Your plan budgets ${usd(p.essentialsCents)} for essentials through ${day(p.protectThrough)}. I don’t have a separate gas and grocery breakdown yet.`);
  return budget(`Your ${profile.horizonDays}-day budget includes ${usd(split.gasCents)} for gas and ${usd(split.groceriesCents)} for groceries. Those are planned amounts. Actual spending can change how much you have left.`,
    {next:['spend','pay','dining']});
}

const categories=[
  [/\b(eating out|dining|restaurants?|fast food|dinner|takeout|coffee|drinks?)\b/,'Dining & drinks'],
  [/\b(grocer\w*|supermarket)\b/,'Groceries'],[/\b(gas|fuel|gasoline)\b/,'Fuel'],
  [/\bsubscriptions?\b/,'Memberships & subscriptions'],[/\bshopping\b/,'Shopping'],
  [/\bentertainment\b/,'Entertainment'],[/\binsurance\b/,'Insurance']
];
function spending(bank,label,prior) {
  const report=bank.spending, months=report?.months || [];
  const i=months.findIndex(m=>m.month===report.currentMonth);
  const m=months[i-(prior?1:0)];
  if(!m?.transactionCount || !m.byCategory)
    return reply('I don’t see enough posted activity for that month to give you a total.','activity','Check transactions',{context:{label,prior}});
  const title=new Date(m.month+'-01T12:00Z').toLocaleDateString('en-US',{month:'long',timeZone:'UTC'});
  const groups=categoryGroups(m);
  const entry=groups.find(g=>g.label===label);
  if(label && !entry) return reply(`I don’t see posted charges under “${label}” for ${title}. The bank may have grouped them differently.`,
    'spending','Check categories',{context:{label,prior}});
  const n=label?entry.amountCents:m.spendingCents;
  const explanation=!label && groups[0]?.amountCents>0 ? ` The largest category was ${groups[0].label} at ${usd(groups[0].amountCents)}.` : '';
  return reply(`${title}${prior?'':' so far'} · ${label||'All categories'}\n${usd(Math.abs(n))} in ${n<0?'net refunds':'posted spending'} across selected accounts.${explanation} Pending charges and transfers are excluded.`,
    'spending','See spending',{context:{label,prior},next:prior?['dining','spend','food']:['month','dining','spend']});
}


// Offer all matching occurrences rather than inferring which month a user
// meant or conflating the user's record, bank posting and biller receipt.
function billAnswer(c,q,prior) {
  const cash=c.state.planning.primaryAccountId;
  const bills=(c.bills||[]).filter(b=>(!b.bankAccountId||b.bankAccountId===cash) &&
    (b.bankSource===c.source||!b.bankSource&&c.source==='sample'));
  const tokens=new Set(q.split(' '));
  const rank=b=>{
    let score=0;
    for(const name of [norm(b.label),norm(b.bankMerchant)]) {
      const words=name.split(' ').filter(w=>w.length>1 && !/^(and|or|a|bill|payment|the|monthly|for|of|on|to|in|my)$/.test(w));
      const hits=words.filter(w=>tokens.has(w)).length;
      if(hits)score=Math.max(score,hits+(hits===words.length?0.5:0));
    }
    return score;
  };
  const scores=bills.map(rank), best=Math.max(0,...scores);
  const follow=prior.billId && /\b(when|which|it|that|details|more)\b/.test(q) && !/\b(bills|other|else)\b/.test(q);
  const generic=/\b(pay my|pay the|go through|come out|bills?|payments?|due|paid|cleared?|posted|pending|rent|mortgage|electric|utility|utilities|returned|reversed)\b/.test(q);
  if(!best && !generic && !follow)return null;
  const matches=new Map((c.bank.matches||[]).map(m=>[m.billId,m]));
  const actions=new Map((c.plan.actions||[]).map(a=>[a.billId,a]));
  const named=!!best || !!follow;
  let items=bills.filter((b,i)=>best?scores[i]===best:!follow || b.id===prior.billId).map(b=>{
    const m=matches.get(b.id);
    const status=billStatus(b,m,actions.get(b.id));
    return {id:b.id,label:b.label,due:b.dueDate,amount:b.amountCents,status,match:m};
  });
  if(!named && (/\b(rent|mortgage|electric|utility|utilities|insurance|phone|internet)\b/.test(q) ||
    /\b(clear|come out|go through|pay my|pay the)\b/.test(q)))
    return reply('I couldn’t match that name to a bill in this checking account. Try the name from your register.','bills','Find a bill');
  if(!named) {
    if(items.length && items.every(x=>x.status.group==='posted') && /\b(due|all paid|bills paid|my bills|any bills)\b/.test(q))
      return reply('Every bill in this checking register has a posted bank match. Check with the billers if you need confirmation they credited the payments.','bills','See all bills');
    if(/\b(pending|in progress)\b/.test(q)) items=items.filter(x=>x.status.group==='pending'||x.match?.pendingCents>0);
    else if(/\b(returned|reversed)\b/.test(q)) items=items.filter(x=>['returned','reversed'].includes(x.status.key));
    else if(/\b(posted|cleared)\b/.test(q)) items=items.filter(x=>x.status.group==='posted');
    else items=items.filter(x=>x.status.group!=='posted');
  }
  if(!items.length)return reply('I don’t see a matching item in this checking account’s bill register. Check the register and bank activity before assuming a bill is settled.','bills','See all bills');
  items.sort((a,b)=>a.status.rank-b.status.rank||String(a.due).localeCompare(b.due));
  const first=items[0],single=items.length===1;
  const dates=(first.match?.matches||[]).filter(tx=>!tx.pending && tx.amountCents>0 && tx.date).map(tx=>tx.date).sort();
  const detail=first.status.key==='matched' && dates.length ?
    `The latest matching debit posted on ${day(dates.at(-1))}. Check with the biller to confirm they credited it.` : first.status.detail;
  const text=single?detail:named?'I found a few possible matches. Open one to check the payment history.':
    `I found ${items.length} bills. ${items.length>3?'Here are the first three. ':''}${first.status.group==='review'?'Let’s start with the ones that need a check.':''}`;
  return reply(text,'bills','All bills',{items:items.slice(0,3).map(({match,...summary})=>summary),context:single?{billId:first.id}:{},next:['spend','pay','bills']});
}

function breakdown(p) {
  const parts=[['Available checking',p.availableCents],['Bills reserved',p.billsReservedCents],
    ['Unreflected pending debits',p.pendingOutflowCents],['Collections in transit',p.creditPaymentsReservedCents],
    ['Living costs',p.essentialsCents],['Checking cushion',p.cushionCents],['Later bills',p.futureReserveCents],
    ['Gap including cushion',p.shortfallCents]];
  return reply(`We protect bills, essentials and your cushion through ${day(p.protectThrough)}. Your goals and monthly spending also limit extras to ${usd(p.safeToSpendCents)} through ${day(p.periodEnd)}.`,
    'details','See full plan',{parts:parts.filter(([_,n],i)=>i===0||n>0),next:['bills','food','late']});
}

export function answerPenney(question,c,prior={},intent='',analysis={}) {
  const raw=String(question||'').trim().slice(0,320), q=norm(raw), p=c.plan;
  const checkHistory=/\b(did i|did we|have i|have we|did you|was|were)\b/.test(q);
  const describingPay=/\b(?:my|our|next|expected|take home) pay\b|\bpay (?:is|comes|will be|ends up)\b/.test(q);
  if(!checkHistory && (/\b(send|submit|transfer|wire|move money|make a payment|set up autopay|schedule a|autopay|cancel|pay (my|the|this|it|now))\b/.test(q) ||
    /\bschedule\b.*\d/.test(q) || !describingPay && (/^pay\b/.test(q) || /\bpay\b.*\d/.test(q))))
    return reply('I can check a payment or show you a bill. I can’t send, schedule or change payments here.','bills','View bills');
  if(/\b(privacy|share|openai|sharing)\b/.test(q))
    return reply(c.askAI?'With chat enabled, OpenAI gets your message, up to two earlier shared questions and your tone.'+
      (c.state.analyst?.planChatEnabled?' You also enabled a summary of plan totals, dates, pay estimates and risks.':' Your plan totals stay here.')+
      ' I calculate the numbers here.':'Your questions stay in this tab. Chat sharing and OpenAI briefings have separate controls.','privacy','AI privacy');
  const offline=bankHold(c);
  if(offline)return offline;
  const payroll=/\b(paycheck|payday|payroll|direct deposit|my check|my deposit)\b/.test(q);
  if(!/\b(rent|mortgage|electricity|phone|bills?|payment)\b/.test(q) && (intent==='pay_report' || payroll &&
      /\b(posted|post|come in|hit|landed|arrived|report|compared|compare|received)\b/.test(q) && !/\b(will|if|expected to)\b/.test(q))) {
    const receipt=payReportAnswer(c);
    if(receipt)return receipt;
  }
  const held=planHold(c);
  if(!held) {
    const income=paycheckMention(raw,c,prior);
    if(income)return income;
    const planned=householdAnswer(raw,q,c,prior,intent,analysis);
    if(planned)return planned;
    const projected=datedPurchase(raw,p,prior,intent);
    if(projected)return projected;
  }
  const spendCategory=categories.find(([rx])=>rx.test(q))?.[1];
  const lastMonth=/\b(last|previous) month\b/.test(q);
  const historical=/\b(spent|did i spend|have i spent|spending on|transactions|where did|where is my money going|eating out|how much went|spending by)\b/.test(q);
  const period=lastMonth||/\bthis month\b/.test(q);
  const changeCategory=spendCategory && Object.hasOwn(prior,'label') && /\b(what about|how about|and)\b/.test(q) && !/\b(budget|planned|left)\b/.test(q);
  if(historical || intent==='spending' || changeCategory || period && (spendCategory || Object.hasOwn(prior,'label') || /\bspending\b/.test(q))){
    if(/\b(at|from)\b/.test(q) || !spendCategory && /\b(on|for)\b/.test(q))
      return reply('I can total spending by category. Search your transactions to check a specific merchant.','activity','Search transactions');
    if(/\b(yesterday|today|week|daily|year|weekend)\b/.test(q))
      return reply('I can compare posted spending by month. For specific days, check your transactions.','activity','See transactions',{next:['dining','month','spend']});
    return spending(c.bank,spendCategory||(period && !historical?prior.label:null),lastMonth||!!(changeCategory && !period && prior.prior));
  }
  const pay=intent==='income_estimate' || /\b(paychecks?|payday|pay day|payroll|deposits?|income|salary|commission|pay check|get paid|got paid|my check|pay is|pay comes)\b/.test(q);
  const late=/\b(late|smaller|delayed|delay|slips)\b/.test(q);
  if(pay && /\b(post|posted|cleared|arrive|arrived|come in|come through|hit|received|got paid|get paid|landed|show up)\b/.test(q) && !/\b(when|will|expect|next|if|late)\b/.test(q)) {
    const last=(c.bank.payday.sources||[]).flatMap(s=>s.deposits).sort((a,b)=>b.date.localeCompare(a.date))[0];
    return reply(last?`The latest payroll I could identify posted on ${day(last.date)} for ${usd(last.amountCents)}. Check the deposit to see whether it’s the one you expected.`:
      'I haven’t identified posted payroll yet. Your bank may label it differently.','payday','Check pay history');
  }
  const targetedBill=/\b(due|clear|cleared|payments?|paid|post|posted|bills?|pending|reversed|returned|mortgage|rent|go through|come out)\b/.test(q);
  if((!pay || /\bbills?\b/.test(q)) && (targetedBill || prior.billId || !/\d/.test(q) && !spendCategory && !late)) {
    const answer=billAnswer(c,q,prior);
    if(answer)return answer;
  }
  if(held)return held;
  if(/\bneeds attention\b/.test(q))return billAnswer(c,'any bills due',{});
  if(/\b(missed|miss|no paycheck|never arrives|never comes|doesn t come|no pay|without pay)\b/.test(q))
    return missedPay(p,prior.amount);
  if(pay && /\d/.test(q) && !/\b(spend|buy|afford)\b/.test(q))
    return reply('You can test a different take-home amount in Forecast. Your current spending limit stays based on funds already available.','forecast','Test a paycheck');
  const testPurchase=/\d/.test(q) && (['purchase','purchase_amount'].includes(intent) || /\b(spend|buy|afford|purchase|dinner|what about|how about|instead|another|more|extra)\b/.test(q)||/^[\d$.,\s?]+$/.test(raw));
  if(testPurchase){
    let amount=purchaseAmount(raw);
    if(!amount) return budget('Try one purchase amount in dollars, like “Can I spend $40.50?”');
    if(/\b(another|more|extra)\b/.test(q) && prior.amount){
      amount+=prior.amount;
      if(amount>1e11)return budget('That’s outside the range I can test. Try a smaller purchase.');
    }
    if(late || prior.late && /\b(instead|what about|another|how about)\b/.test(q))
      return paycheck(p,'late',amount);
    return purchase(p,amount);
  }
  if(prior.amount && /\b(left|remaining|after that|what s left|still afford|leaves)\b/.test(q) &&
    !/\b(gas|grocer\w*|bills?|payday|budget|month)\b/.test(q))return purchase(p,prior.amount);
  if(intent==='essentials' || !late && /\b(gas|fuel|grocer\w*|food|essentials|living costs)\b/.test(q))return essentials(c);
  if(intent==='missed')return missedPay(p,prior.amount);
  if(intent==='late')return paycheck(p,'late',prior.amount);
  if(intent==='payday')return paycheck(p,'expected',prior.amount);
  if(intent==='bills')return billAnswer(c,q,prior) || billAnswer(c,'any bills due',{});
  if(late || (pay && !/\b(spend|afford|left|extras|budget|fun)\b/.test(q)) || /\b(on time|forecast)\b/.test(q))
    return paycheck(p,late?'late':'expected',/\b(without|ignore|forget|start over)\b/.test(q)?0:prior.amount);
  if(intent==='breakdown' || /\b(why|how come|breakdown|break down|show the math|math|broke|tight|zero|explain|cushion|details)\b/.test(q))return breakdown(p);
  if(/\b(allowance|fun|extras|spend|spending)\b/.test(q) && period)
    return budget(`You have ${usd(p.monthlyFunRemainingCents)} left in this month’s funded allowance. The amount for extras through ${day(p.periodEnd)} is ${usd(p.safeToSpendCents)}.`,{next:['explain','dining','bills']});
  if(/\b(savings|investing|debt|save)\b/.test(q))
    return reply('These are suggested amounts. Nothing has been moved.','details','Check set-asides',
      {parts:[['Savings',p.savingsCents],['Investing',p.investingCents],['Extra debt payment',p.debtCents]]});
  if(intent==='budget' || /\b(spend|afford|checking|budget|balance|safe|money|extras|fun|today|this week|plan|doing|left|situation|cash|summary|available|how am i)\b/.test(q)){
    const extra=p.safeToSpendCents?`You have ${usd(p.safeToSpendCents)} for extras through ${day(p.periodEnd)}.`:`There’s no room for extras through ${day(p.periodEnd)}.`;
    const pay=p.paycheck;
    const preview=pay && !p.paycheckHold && pay.date===p.periodEnd && Number.isSafeInteger(pay.marginCents);
    const gap=preview?
      ` If the ${usd(pay.incomeCents)} check arrives on ${day(pay.date)}, we’d be ${usd(Math.abs(pay.marginCents))} ${pay.marginCents<0?'short of':'above'} your cushion after bills and essentials through ${day(pay.followingDate)}.`+
        (pay.lowBalanceCents<pay.cushionCents && pay.marginCents>=0?` Watch ${day(pay.lowDate)} though. Checking could dip below it that day.`:''):
      p.shortfallCents>0 ? ` Without another deposit, we’re ${usd(p.shortfallCents)} short of covering planned costs and keeping your cushion through ${day(p.protectThrough)}.`:
      ` That’s after bills, everyday needs and your cushion.`;
    return budget(`${extra}${gap}`,{parts:[['Available checking',p.availableCents],['Safe for extras',p.safeToSpendCents]],next:['explain','buy','food']});
  }
  if(/^(?:hi|hello|hey|hey bro|hey penney|good morning|good evening)$/.test(q))
    return {text:address(c.state.coach?.personal,'What are we figuring out today?'),next:['buy','bills','pay']};
  return {text:'I’m not sure what you meant. Are we checking a purchase, looking for a payment, or planning around payday?',context:prior,clarify:true,next:['buy','bills','pay']};
}

let session;
export function clearPenney() {session=null;}
// An explicit Income save reloads the plan. Carry only the pending purchase
// through that save, never the old balance, chat history or trial pay.
export function recheckAfterPay(c) {
  const active=conversation(c);
  const answer=active.turns.at(-1)?.answer;
  const {amount,date,item,testPayDate}=answer?.context||{};
  if(active.held || !c.key || !answer?.editPay || !date || !amount || testPayDate)return;
  const payday=c.plan.forecast.nextPayday, key=c.key;
  return fresh=>{
    if(fresh.key!==key || fresh.plan?.paycheck?.source!=='manual' ||
      fresh.plan.paycheck.date!==payday || fresh.plan.paycheckHold || fresh.plan.previewOnly ||
      fresh.plan.forecast?.nextPayday!==payday || fresh.state.profile?.nextPayday!==payday)return;
    const next=conversation(fresh);
    if(next.held || next.turns.length || next.pending)return;
    const result=projectPurchase(fresh.plan,{amount,date,item,scenario:'expected'});
    if(!result.projection || result.context.awaitingPay)return;
    next.turns.push({answer:result});
    next.notify?.();
    return result;
  };
}
function conversation(c) {
  // Reset after a fresh workspace load or a hold, even without navigation.
  const held=bankHold(c)||planHold(c);
  const marker=JSON.stringify([c.key,!!c.askAI,!!c.state.analyst?.planChatEnabled,c.plan?.asOf,c.plan?.observedAt,c.plan?.transactionsSyncedAt,held?.text,c.canBrief]);
  if(!session || session.marker!==marker || session.plan!==c.plan || session.bank!==c.bank)
    session={marker,plan:c.plan,bank:c.bank,turns:[],held};
  return session;
}

export function askPenney(question,c) {
  const q=String(question||'').trim().slice(0,320);
  const {turns}=conversation(c);
  if(!q)return;
  const result=answerPenney(q,c,turns.at(-1)?.answer.context);
  turns.push({q,answer:result});
  if(turns.length>20)turns.shift();
  return result;
}


// Quick suggestions stay local. Only explicitly opted-in typed questions go
// to chat. A late response cannot re-open a cleared tab or cross plans.
export async function submitQuestion(question,getContext,typed=true) {
  const q=String(question||'').trim().slice(0,320);
  const c=getContext(),active=conversation(c);
  if(!q || active.pending)return;
  if(!typed || !c.askAI || active.held)return askPenney(q,c);
  const {turns}=active;
  const prior=turns.at(-1)?.answer.context;
  const history=turns.filter(t=>t.shared).slice(-2).map(t=>t.q);
  const turn={q,answer:{text:'Let me check…',next:[],pending:true}};
  active.pending=true;
  turns.push(turn);
  if(turns.length>20)turns.shift();
  active.notify?.();
  const snapshot=c.state.analyst.snapshot;
  let response,error;
  try {
    response=await c.askAI(q,history);
  } catch(e) {error=e;}
  if(session!==active || !turns.includes(turn))return;
  const current=getContext();
  if(conversation(current)!==active)return;
  const valid=response && response.snapshot===snapshot && current.state.analyst?.snapshot===snapshot;
  const local=answerPenney(q,current,prior,valid?response.intent:'',valid?response.analysis:undefined);
  turn.shared=!!valid;
  // Keep a single answer. If the plan already answers the question, a
  // provider error or a duplicate acknowledgment adds no information.
  turn.answer=local;
  if(valid && response.message && ['conversation','unknown'].includes(response.intent) && (local.clarify||!local.view))
    turn.answer={...local,text:response.message,context:prior};
  else if(error?.status===400)
    turn.answer={text:'Please leave out private identifiers, passwords and account numbers. Can you rephrase that?',context:prior,next:[]};
  else if(!valid && local.clarify)
    turn.answer={...local,text:'I couldn’t understand that message. Try asking about a bill, a purchase or your next check.'};
  active.pending=false;
  active.notify?.();
  return turn.answer;
}

const icons={
  up:'M12 19V5M5 12L12 5L19 12',
  forward:'M9 6L15 12L9 18',
  lock:'M6 10V8a6 6 0 1 1 12 0v2M4 10h16v11H4zM12 14v3',
  delete:'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  wallet:'M20 8H5a2 2 0 0 1 0-4h12v4M3 6v12a2 2 0 0 0 2 2h15V8m0 4h-4a2 2 0 1 0 0 4h4',
  receipt:'M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 8h6M9 12h4',
  time:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  spark:'M10 5c0 6 3 8 8 8-5 0-8 3-8 8 0-5-3-8-8-8 5 0 8-2 8-8ZM18 2v6M15 5h6'
};
const icon=(name,size=19)=>`<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="${icons[name]}"/></svg>`;
const card=(label,value,sub='')=>`<span>${esc(label)}${sub?`<small>${esc(sub)}</small>`:''}</span><b>${esc(value)}</b>`;
const jump=answer=>answer.goalDraft?
  `<button type="button" class="pn-link" data-action="goal-edit" data-id="${esc(answer.goalDraft.id)}" data-draft="${esc(JSON.stringify(answer.goalDraft))}">${esc(answer.cta)}${icon('forward',15)}</button>`:
  answer.outlookMode?
  `<button type="button" class="pn-link" data-action="open-outlook" data-mode="${esc(answer.outlookMode)}">${esc(answer.cta)}${icon('forward',15)}</button>`:
  answer.projection?
  `<button type="button" class="pn-link" data-action="purchase-forecast" data-amount="${answer.projection.amount}" data-date="${esc(answer.projection.date)}" data-scenario="${esc(answer.projection.scenario)}" data-test-pay="${answer.projection.testPay||''}" data-test-pay-date="${esc(answer.projection.testPayDate)}">${esc(answer.cta)}${icon('forward',15)}</button>`:
  !answer.view?'':`<button class="pn-link" type="button" data-action="nav" data-view="${esc(answer.view)}">${esc(answer.cta)}${icon('forward',15)}</button>`;
function message(answer) {
  const summary=answer.parts?.map(([key,amount])=>`<div>${card(key,usd(amount))}</div>`).join('');
  const estimate=answer.context?.testPayday && !answer.context.testPayDate?answer.context.testPay:'';
  const items=answer.items?.map(b=>`<button type="button" data-action="bill" data-id="${esc(b.id)}">${card(b.label,usd(b.amount),b.status.label+' · Due '+(Number.isFinite(Date.parse(b.due))?billDate.format(new Date(b.due)):'unknown'))}${icon('forward',16)}</button>`).join('');
  return `<div class="pn-answer"><div class="pn-text">${esc(answer.text)}</div>
    ${summary||items?`<div class="pn-data">${summary||items}</div>`:''}
    ${answer.note?`<small>${esc(answer.note)}</small>`:''}
    ${answer.editPay?`<button class="pn-link" type="button" data-action="coach" data-tab="income" data-estimate="${esc(estimate)}">${estimate?'Review pay estimate':'Plan paycheck'}</button>`:''}
    ${jump(answer)}</div>`;
}
const starters=[
  ['outlook','time','Will I be better off next month?'],
  ['weekend','wallet','What can I spend this weekend?'],
  ['priorities','receipt','What should I protect first?']
];
function welcome(c,hold) {
  const greeting=address(c.state.coach?.personal,'What’s on your mind?');
  return `<div class="pn-welcome">
    ${orb}
    <h2>${esc(greeting)}</h2>
    ${hold?`<p>${esc(hold.text)}</p>${jump(hold)}`:`<p>Ask about your budget, a payment or your next check.</p>
    <div class="pn-examples">${starters.map(([key,glyph,label])=>`<button type="button" data-ask="${key}">
      <span>${icon(glyph,21)}</span>${label}${icon('forward',16)}</button>`).join('')}</div>`}
    </div>`;
}

function messages(c,turns,held) {
  if(!turns.length)return welcome(c,held);
  return turns.map(({q,answer})=>`<div class="pn-turn">${q?`<div class="pn-you">${esc(q)}</div>`:''}
    <div class="pn-who">${orb} Penney</div>${message(answer)}</div>`).join('');
}
function choices(c,turns,held) {
  if(turns.at(-1)?.answer.pending)return '';
  const next=held?[]:turns.length ? turns.at(-1).answer.next || ['spend','bills','pay'] : ['savings','goal','bills'];
  const briefing=!held&&c.canBrief?`<button type="button" data-action="analyst" aria-haspopup="dialog">${icon('spark',17)} My briefing</button>`:'';
  return next.map(key=>`<button type="button" data-ask="${key}">${esc(prompts[key])}</button>`).join('')+briefing;
}
function label(c,held) {
  if(!c.source)return 'No plan yet';
  const source=c.source==='live'?'Checking':c.source==='sample'?'Sample plan':'Test bank';
  return source+' · '+(held?'Guidance paused':clock.format(new Date(c.plan.observedAt)));
}

export function penneyPage(c) {
  const {turns,held}=conversation(c);
  return `<section class="pn-chat" aria-labelledby="pn-title" data-penney>
    <header class="pn-header">
      <div><h1 id="pn-title">Penney</h1><span data-pn-stamp>${esc(label(c,held))}</span></div>
      <button type="button" data-action="nav" data-view="privacy">${icon('lock',15)} Privacy</button>
      <button type="button" data-pn-clear aria-label="Clear conversation" title="Clear conversation" ${turns.length?'':'hidden'}>${icon('delete',18)}</button>
    </header>
    <div class="pn-feed" role="log" tabindex="0" aria-label="Conversation with Penney" aria-live="polite">${messages(c,turns,held)}</div>
    <div class="pn-entry">
      <div class="pn-choices">${choices(c,turns,held)}</div>
      <form class="pn-form" autocomplete="off">
        <input type="text" aria-label="Ask Penney" placeholder="Ask Penney…" autocomplete="off" autocorrect="off" maxlength="320" spellcheck="false" enterkeyhint="send" required>
        <button type="submit" aria-label="Send question">${icon('up',24)}</button>
      </form>
      <small>${c.askAI&&!held?'AI-assisted chat · No payments sent':'Questions stay in this tab · No payments sent'}</small>
    </div>
  </section>`;
}

export function wirePenney(app,getContext) {
  const root=app.querySelector('[data-penney]');
  if(!root)return;
  const feed=root.querySelector('.pn-feed'), form=root.querySelector('.pn-form'), input=form.querySelector('input');
  const suggestions=root.querySelector('.pn-choices');
  function scroll() {
    const turn=feed.lastElementChild;
    if(turn?.classList.contains('pn-turn'))feed.scrollTop+=turn.getBoundingClientRect().top-feed.getBoundingClientRect().top-10;
    else feed.scrollTop=0;
  }
  let active=conversation(getContext());
  const pending=()=>{form.querySelector('button').disabled=!!active.pending;};
  active.notify=()=>{if(root.isConnected)update();};
  pending();
  scroll();
  function update(q) {
    const c=getContext();
    if(q)askPenney(q,c);
    const {turns,held}=conversation(c);
    root.querySelector('[data-pn-stamp]').textContent=label(c,held);
    root.querySelector('[data-pn-clear]').hidden=!turns.length;
    feed.innerHTML=messages(c,turns,held);
    suggestions.innerHTML=choices(c,turns,held);
    suggestions.scrollLeft=0;
    pending();
    scroll();
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    event.stopPropagation();
    if(conversation(getContext()).pending)return;
    const q=input.value.trim();
    input.value='';
    if(q) {
      void submitQuestion(q,getContext);
      update();
    }
  });
  root.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button)return;
    if(button.hasAttribute('data-pn-clear')){
      clearPenney();
      const fresh=conversation(getContext());
      active=fresh;
      active.notify=()=>{if(root.isConnected)update();};
      input.value='';
      update();
    }else if(button.dataset.ask)update(prompts[button.dataset.ask]);
  });
}
