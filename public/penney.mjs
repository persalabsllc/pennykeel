// Penney answers from the same account, feed and plan as the rest of the app.
// Chat interpretation is optional. All amounts, dates, and payment evidence
// come from the local plan. Briefings are a separate permission.
import {savingsTime,calculateTimeline,isTimeline} from './savings-time.mjs';
import {householdAnswer,payReportAnswer} from './household-chat.mjs';
import {lastPayroll,payHistoryQuestion,purchaseHistory,withoutLookback} from './pay-history-chat.mjs';
import {orb} from './mobile.mjs';
import {purchaseAmount,datedPurchase,paycheckMention,project as projectPurchase,oneCheck,absentPay,priceEdit,revisedPrice} from './purchase.mjs';
import {simulate} from './projection.mjs';
import {bankAligned,transactionTiming} from './bank-refresh.mjs';
import {billStatus} from './bill-status.mjs';
import {spendingAnswer,billWindow,periods} from './spending-chat.mjs';
import {outlookData} from './outlook.mjs';
import {purchaseCalendar} from './forecast.mjs';
import {address} from './coach-voice.mjs';
import {creditDay,creditSummary,payoffRoom} from './credit-plan.mjs';

const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd = n => Number.isSafeInteger(n) ? money.format(n/100) : 'unavailable';
const date = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const day = s => s && Number.isFinite(Date.parse(s)) ? date.format(new Date(s)) : 'unknown date';
const billDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const clock = (iso,timeZone)=>new Date(iso).toLocaleString('en-US',{timeZone:timeZone || 'UTC',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const norm = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const reply = (text,view,cta,extra) => ({text,view,cta,...extra});
const budget = (text,extra) => reply(text,'budget','View budget',extra);
const prompts = {timeline:'How long to save $10,000?',half:'What if I save $500 a month?',year:'What about 12 months?',otherTime:'What about 24 months?',
  score:'How can I improve my credit score?',cards:'What’s my card utilization?',collections:'Which collection should I pay off first?',
  monthlyPay:'Estimate my income next month',assumptions:'What are you assuming?',weekend:'What can I spend this weekend?',savings:'How much should I save?',outlook:'Will I be better off next month?',priorities:'What should I protect first?',goal:'Help me set a savings goal',
  noPay:'What if there are no deposits?',math:'Show the math',onTime:'What if it’s on time?',spend:'What can I spend?',bills:'Any bills due?',pay:'When is payday?',late:'What if pay is late?',
  food:'Gas and groceries?',buy:'Can I spend $40?',explain:'Show the math',month:'What about last month?',dining:'Dining this month?',today:'How am I doing?'};

function bankHold(c) {
  const {plan:p,state,bank:b,source}=c, selected=state?.planning;
  if(!source || !selected?.primaryAccountId)
    return reply('Let’s start with a checking account so I can see your plan.','accounts','Set up checking');
  if(c.waiting && c.autoUpdate!==false && selected.source===source && !b?.historyTooLarge)
    return reply('I’ll check this here when the bank refresh finishes. You can still work out a savings timeline while we wait.','accounts','View accounts',{updating:true});
  if(c.waiting || c.bankError || selected.source!==source || !bankAligned(p,b,selected))
    return reply('Let’s check your bank update in Accounts before using a balance or confirming payments.','accounts','View accounts');
  return null;
}

function planHold({plan:p,bank,state,ready}) {
  if(p.paydayReview || bank.payday?.newIds?.length || p.forecast?.confirmPayday)
    return reply('A deposit may already be in your balance. Let’s check payday before counting it again.','payday','Review payday');
  if(p.paycheckHold || p.forecast?.incomeHold)
    return reply(p.paycheckHold || 'Check deposits before including another paycheck.','payday','Review payday');
  if(p.creditHoldReasons?.length)
    return reply('We need to review a credit item before planning any extras.','credit','Review credit');
  if(ready===false || p.status!=='ready' || p.issues?.length || !p.forecast?.days?.length || !state.planning.confirmed || !Number.isSafeInteger(p.safeToSpendCents) || p.safeToSpendCents<0)
    return reply(p.issues?.[0] || 'Let’s finish your plan before we talk about extra spending.','details','Review plan');
  return null;
}

// Keep the privacy filter broader than the intents. A question about a
// card bill should still use bill evidence, without sharing its nickname.
const mentions=(q,row)=>row.label && (' '+q+' ').includes(' '+norm(row.label)+' ');
function privateCredit(q,ledger) {
  if(/\b(?:credit|scores?|fico\d*|vantage(?:score)?\d*|equifax|transunion|experian|collections?|collectors?|creditors?|utili[zs]ation|charge offs?)\b/.test(q))return true;
  return [ledger?.collections,ledger?.cards].some(rows=>rows?.some(row=>mentions(q,row)));
}

function creditQuestion(q,prior,ledger) {
  if(/\b(?:clear|cleared|posted|reversed|returned|pending|go through|come out|when is .+ due|did (?:i|we) pay|bills? due)\b/.test(q))return;
  if(/\b(?:collections?|collectors?)\b/.test(q) || ledger?.collections?.some(row=>mentions(q,row)) &&
    /\b(?:priority|first|why|what about|how about|pay off|payoff|settle|should i pay|rank)\b/.test(q))return 'collections';
  if(/\b(?:utili[zs]ation|card balances?|credit limits?|how much (?:of )?(?:my |our )?credit (?:am i|are we) using)\b/.test(q))return 'cards';
  if(/\b(?:credit (?:scores?|reports?|rating|health|history)|fico\d*|vantagescore\d*|(?:my|our) scores?|(?:build|fix|improve|raise|boost|repair|rebuild|check|track|help) (?:my |our )?credit)\b/.test(q) ||
     /\b(?:my|our) credit(?: doing)?$/.test(q))return 'score';
  if(prior?.credit && /^(?:why|why that one|what about that one|how long|how many points|how do i improve it|will that help|show the math|explain|(?:what about |how about )?\d+(?: points)?)$/.test(q))return prior.credit;
}

function creditAnswer(c,q,topic,held) {
  const {planning,ledger}=c.state;
  const collections=topic==='collections';
  const show=(text,note)=>reply((c.source==='live'?'':'Practice only. ')+text,collections?'collections':'credit',collections?'View collections':'Open Credit',{
    context:{credit:topic},note,next:['score','cards','collections'].filter(key=>key!==topic).concat('bills')});
  if(!planning?.confirmed || !planning.primaryAccountId || c.source!==planning.source ||
    c.plan?.source!==c.source || c.bank?.source!==c.source || c.bank?.payday?.accountId!==planning.primaryAccountId)
    return held || reply('Check the selected account before opening credit records.','accounts','View accounts');
  if(!ledger)return show('Open Credit to start tracking your own scores, card balances and collections.');
  // The user’s saved observations can still be read during a refresh.
  // Never quote a collector or payoff until we can also check for debits.
  if(collections && (held || c.plan.shortfallCents>0 || c.plan.goalFunding?.gapCents>0))
    return show(held?'Review the cash plan before choosing a collection. You can still check your records in Credit.':
      'There’s a shortfall in the cash plan. Protect essentials, required payments and goals before considering a collection.');
  const today=c.plan.forecast?.days?.[0]?.date || creditDay(c.state);
  const s=creditSummary(ledger,today,{bills:c.bills,bank:c.bank,checking:planning.primaryAccountId,now:Date.now()});
  const use=s.utilization==null?'Add a card balance and limit to track utilization.':
    'Your saved balances use '+s.utilization+'% of the combined limits on the cards you entered.';
  if(topic==='cards')return show(use+(s.limit?' That’s '+usd(s.balance)+' out of '+usd(s.limit)+'.':''),
    'Lower balances relative to your limits can help. You don’t need to carry a balance to build credit.');
  if(topic==='score'){
    const change=s.delta==null?'':s.delta===0?' That matches your previous entry for this model and bureau.':
      ' That’s '+(s.delta>0?'up ':'down ')+Math.abs(s.delta)+' point'+(Math.abs(s.delta)===1?'':'s')+' from the previous entry for this model and bureau.';
    const latest=s.score?'You recorded '+s.score.value+' for '+s.scoreLabel+' on '+billDate.format(new Date(s.score.date))+'.'+change:
      'Add a dated score in Credit to track changes from the same model and bureau.';
    return show(latest+' '+use,'Keep minimum payments on time, lower card balances and check reports for errors. I can’t predict a point change.');
  }
  const excluded=[...s.review,...s.sent,...s.resolved].find(row=>mentions(q,row));
  if(excluded)return show(excluded.label+' is outside the payoff order. '+excluded.reason);
  if(!s.ranked.length)return show(s.review.length?'No collection is ready to rank. Review the creditor, debt age, dispute status and written payoff terms in Credit.':
    s.sent.length?'Check the payments marked sent with the bank and collector before considering another payment.':
    s.resolved.length?'Your tracked collections are marked resolved. Check your reports for updates.':
    'Add a collection and verify its written payoff terms to build a priority list.');
  const note='This scenario reserves no cash and can’t predict a score change. Protect essentials and minimums first.';
  if(/\b(?:total|all of them|all my collections|how long)\b/.test(q)) {
    const time=s.months?' At '+usd(s.monthlyCents)+' a month, that would take '+s.months+' month'+(s.months===1?'':'s')+'.':'';
    return show('Your ranked payoffs total '+usd(s.total)+'.'+time+' Review and recheck written amounts before paying.',note);
  }
  const index=Math.max(0,s.ranked.findIndex(row=>mentions(q,row)));
  const target=s.ranked[index], place=index?'#'+(index+1):'first';
  const pace=target.months?' At '+usd(s.monthlyCents)+' a month, the plan reaches this payoff in month '+target.months+'.':'';
  const gap=target.payoffCents-payoffRoom(c.plan);
  const warning=index===0 && gap>0 && Number.isSafeInteger(c.plan.monthlyFunRemainingCents)?
    ' The full payoff is '+usd(gap)+' above what today’s plan can spare.':'';
  return show(target.label+' ranks '+place+' in your collection plan at '+usd(target.payoffCents)+'. '+target.reason+pace+warning,note);
}

// A saved form is a record, never evidence of a posted deposit. On a hold
// only answer direct lookups of that record, with no forecast or advice.
function recordedPay(c,q,hold) {
  const income=c.state.coach?.income, selected=c.state.planning;
  if(!hold || !income || !selected?.confirmed || !selected.primaryAccountId ||
    !c.source || c.source!==selected.source || c.plan?.source!==c.source || c.bank?.source!==c.source ||
    c.bank?.payday?.accountId!==selected.primaryAccountId || income.date!==c.state.profile?.nextPayday ||
    !/^\d{4}-\d\d-\d\d$/.test(income.date) || !Number.isFinite(Date.parse(income.date)) ||
    !/\b(?:how much|what|when|saved|on file|entered|input)\b/.test(q) ||
    !/\b(?:paycheck|pay check|payday|take home|my pay|next check|income|salary)\b/.test(q) ||
    /\b(?:if|late|miss|missed|no|without|spent|spend|buy|afford|left|budget|save|bills?|last|post|posted|received|cleared|arrived|hit|paid|pending|months?|days|actual|previous|earned|made|historical|forecast|typical|optimistic|conservative)\b/.test(q))return;
  const parts=[income.baseCents,income.commissionCents,income.otherCents];
  const amount=parts.reduce((sum,n)=>sum+n,0);
  if(!parts.every(n=>Number.isSafeInteger(n)&&n>=0) || !Number.isSafeInteger(amount) || amount<=0 || amount>1e10)return;
  const reason=hold.view==='accounts'?'Refresh checking to verify the latest bank activity.':hold.text;
  return reply('You saved a take-home estimate of '+usd(amount)+' for '+billDate.format(new Date(income.date))+
    '. '+reason+' I’m leaving it out of projections until review. This entry doesn’t confirm a deposit.',
    hold.view,hold.cta);
}

function protection(calendar) {
  return calendar.goalReserveCents?{note:'Balances exclude '+usd(calendar.goalReserveCents)+' protected for savings goals.'}:{};
}

function purchase(p,n,prior={}) {
  const f=purchaseCalendar(p);
  const left=p.safeToSpendCents-n;
  const lower=p.paycheck?.lowBalanceCents;
  const low=Number.isSafeInteger(lower) && !p.paycheckHold ? lower-n-(f.goalReserveCents||0) : null;
  const short=low!=null && low<p.cushionCents;
  const context={amount:n,...oneCheck(prior,p.forecast)};
  const statement=!p.safeToSpendCents
    ? `I’d wait on the ${usd(n)}. There’s no room for extras through ${day(p.periodEnd)}. Want to try a later date?`
    : left<0
    ? `${usd(n)} is ${usd(-left)} over your ${usd(p.safeToSpendCents)} extras budget through ${day(p.periodEnd)}.`
    : `Spending ${usd(n)} would leave ${usd(left)} for extras through ${day(p.periodEnd)}.`;
  const warning=short && p.safeToSpendCents ? ` I’d hold off. Checking could dip ${usd(p.cushionCents-low)} below your cushion on ${day(p.paycheck.lowDate)}.` :
    p.actions?.some(a=>a.decision==='verify') ? ' Some bills still need a check.' : '';
  return budget(statement+warning,{context,next:['late','explain','bills'],...(short?protection(f):{})});
}

function paycheck(p,scenario,amount=0,prior={}) {
  const pay=p.paycheck;
  const f=amount?purchaseCalendar(p):p.forecast;
  const trial=oneCheck(prior,f);
  if(trial.testPay && !p.paycheckHold && trial.testPayday===p.periodEnd){
    const late=scenario==='late';
    const through=pay?.followingDate || p.protectThrough || f.days.at(-1).date;
    const days=f.days.filter(d=>d.date<=through);
    if(!days.length || !Number.isInteger(f.delayDays))
      return reply('Let’s check the forecast dates before testing pay.','payday','Review payday');
    const result=simulate({...f,days},{cadence:'once',amountCents:trial.testPay,scenario:late?'stress':'expected',purchaseCents:amount});
    const deposit=result.series.find(r=>r.payCents);
    const gap=result.headroomCents;
    const when=deposit?'I tested '+usd(deposit.payCents)+' once on '+day(deposit.date)+'.':'No deposits land in this window.';
    const risk=gap===0?'right at your cushion':usd(Math.abs(gap))+(gap<0?' below':' above')+' your cushion';
    return reply('Using your '+usd(trial.testPay)+' chat estimate'+(late?' with a smaller, delayed check':'')+', '+when+
      ' Through '+day(days.at(-1).date)+(amount?', after that '+usd(amount)+' purchase':'')+
      ', checking could reach a low of '+usd(result.low.lowCents)+' on '+day(result.low.date)+', '+risk+'.',
      'forecast','See this forecast',{...protection(f),context:{...trial,amount,late,
        preview:{through:days.at(-1).date,deposit:deposit?.payCents||0,date:deposit?.date}},next:[late?'onTime':'late','noPay','math'],
        projection:{amount,date:days[0].date,scenario:late?'stress':'expected',testPay:trial.testPay}});
  }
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
  const low=(late?pay.stressLowCents:pay.lowBalanceCents)-amount-(f.goalReserveCents||0);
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
    'payday','See paycheck preview',{...protection(f),context:{amount,late,
      preview:{through:pay.followingDate,deposit:when>pay.followingDate?0:income,date:when}},next:[late?'buy':'late','food','bills']});
}

function missedPay(p,amount=0,delayThrough,prior={}) {
  const end=delayThrough || p.paycheck?.followingDate || p.protectThrough;
  const days=(p.forecast.days||[]).filter(d=>d.date<=end);
  if(!days.length)return reply('Test the no-income scenario in your forecast.','forecast','View forecast');
  const f=amount?purchaseCalendar(p):p.forecast;
  const {low,headroomCents}=simulate({...f,days},{scenario:'none',cadence:'once',amountCents:0,purchaseCents:amount});
  const cost=amount?' after that '+usd(amount)+' purchase':'';
  const risk=headroomCents?' '+usd(Math.abs(headroomCents))+(headroomCents<0?' below':' above'):' right at';
  const note=delayThrough ? 'Payday is set for '+day(p.periodEnd)+'. Let’s allow '+p.forecast.delayDays+' extra days. ' : '';
  return reply(note+'With no deposits through '+day(days.at(-1).date)+cost+', checking could drop to '+usd(low.lowCents)+' on '+day(low.date)+','+risk+' your cushion.','forecast','View forecast',{
    ...protection(f),context:{amount,late:!!delayThrough,noPay:!delayThrough,preview:{through:days.at(-1).date,deposit:0},...oneCheck(prior,p.forecast)},
    projection:{amount,date:days[0].date,scenario:'none'},next:['onTime','late','bills']});
}

function essentials(c,q) {
  const {plan:p,state}=c;
  if(/\b(?:payday|paycheck|paid|enough|cover)\b/.test(q)){
    const e=outlookData(c,'none')?.essentials;
    if(e && e.through===p.periodEnd){
      const amounts=e.gasCents!==null && e.groceriesCents!==null?
        usd(e.gasCents)+' for gas and '+usd(e.groceriesCents)+' for groceries':usd(e.totalCents)+' for essentials';
      const covered=e.totalCents-e.coveredCents;
      return budget('Through '+day(e.through)+', the plan includes '+amounts+'. '+
        (covered?'After bills and your cushion, you’re short '+usd(covered)+' for essentials.':
        'Current funds cover those planned amounts after bills and your cushion.'),{next:['spend','pay','dining']});
    }
  }
  const split=state.coach?.essentials, profile=state.profile;
  if(!split || !profile || ![split.gasCents,split.groceriesCents,split.otherCents].every(Number.isSafeInteger) ||
    split.gasCents+split.groceriesCents+split.otherCents!==profile.essentialsCents)
    return budget(`Your plan budgets ${usd(p.essentialsCents)} for essentials through ${day(p.protectThrough)}. I don’t have a separate gas and grocery breakdown yet.`);
  return budget(`Your ${profile.horizonDays}-day budget includes ${usd(split.gasCents)} for gas and ${usd(split.groceriesCents)} for groceries. Those are planned amounts. Actual spending can change how much you have left.`,
    {next:['spend','pay','dining']});
}

// A check can read the same transaction feed even after the balance changes.
// Keep missing-activity questions and user-reported payments in this tab.
function activityQuestion(c,q) {
  if(c.source!=='live' || /\b(what if|if i|if we|would|afford|budget|estimate|forecast)\b/.test(q))return;
  const today=/\b(today|this morning|this afternoon|this evening)\b/.test(q);
  if(today && /\b(i|we) (?:already |just )?paid\b/.test(q) && !/\b(was i|were we) paid\b/.test(q))return 'payment';
  const missing=/\b(missing|where|not (seeing|showing)|isn t showing|aren t showing|can t see|don t see|refresh\w*|updat\w*|sync\w*|delay\w*|behind|lag\w*)\b/.test(q);
  if(missing && /\b(transactions?|activity|deposits?|deposited|charges?|debits?|payments?|pending)\b/.test(q))return 'missing';
  if(today && /\b(transactions?|activity|deposits?|deposited|charges?|debits?)\b/.test(q) ||
    /\b(pending (transactions?|payments?|charges?|debits?|activity)|anything pending)\b/.test(q))return 'activity';
}

function reportedPayment(c,raw,today,item) {
  const amounts=raw.match(/\$\s*\d[\d,.]*/g);
  const amount=amounts?.length===1 && !/\$\s*[\d,.]+(?:[a-z%/]|\s+(?:(?:late )?fee|thousand|hundred|million)\b)/i.test(raw)
    ? purchaseAmount(amounts[0]) : null;
  if(!amount)return item.status.detail;
  const debit=c.bank.transactions?.find(t=>t.accountId===c.state.planning.primaryAccountId && t.date===today && t.amountCents===amount);
  const entry=item.status.key==='paid'?`You marked the ${day(item.due)} bill paid. `:'';
  const evidence=debit?`I see a ${debit.pending?'pending':'posted'} ${usd(amount)} debit dated today. The amount alone can’t confirm it belongs to this bill.`:
    `I don’t see a pending or posted ${usd(amount)} checking debit dated today.`;
  const difference=amount>item.amount?` Your total is ${usd(amount-item.amount)} above the saved bill amount.`:'';
  return entry+evidence+difference;
}

function activityAnswer(c,raw,q,prior,kind) {
  const timeZone=c.state.profile?.timeZone || 'UTC';
  const {previousDay,latestDate}=transactionTiming(c.bank,timeZone);
  if(!previousDay && kind==='activity')return;
  const updated=clock(c.bank.providerUpdatedAt,timeZone);
  const timing=`Plaid last updated transactions on ${updated}. Your balance updates separately, so ${previousDay?'today’s':'more recent'} activity may still be missing.`;
  const today=c.bank.payday.through || c.plan.forecast.days[0].date;
  if(kind==='payment'){
    const bill=billAnswer(c,q,prior,today);
    if(bill?.items){
      const item=bill.items[0];
      const entryOnly=bill.items.length===1 && ['paid','open','submitted','issued','scheduled','unverified'].includes(item.status.key);
      const text=entryOnly?reportedPayment(c,raw,today,item)+' I haven’t linked a payment or changed the bill.':bill.text;
      return {...bill,text,note:timing,view:'activity',cta:'See transactions'};
    }
  }
  const latest=latestDate?`The newest transaction in your list is dated ${day(latestDate)}. `:'';
  return reply(timing,'activity','See transactions',{note:latest+'“Check now” can return the same list until Plaid has another update.'});
}

// A bank posting and a biller receipt are still different facts.
function billAnswer(c,q,prior,paidToday) {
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
  items=billWindow(items,q,c.plan);
  if(paidToday){
    if(!named)return;
    // A reported payment today usually concerns the most recent installment.
    // Preserve the user's requested month and ties between different bills.
    if(items.length>1 && periods(q).length<2 && items.every(row=>norm(row.label)===norm(items[0].label))){
      const due=items.map(row=>row.due).filter(date=>date<=paidToday).sort().at(-1);
      if(due)items=items.filter(row=>row.due===due);
    }
  }
  if(!named && (/\b(rent|mortgage|electric|utility|utilities|insurance|phone|internet)\b/.test(q) ||
    /\b(clear|come out|go through|pay my|pay the)\b/.test(q)))
    return reply('I couldn’t match that name to a bill in this checking account. Try the name from your register.','bills','Find a bill');
  if(!named) {
    if(items.length && items.every(x=>x.status.group==='posted') && /\b(due|all paid|bills paid|my bills|any bills)\b/.test(q))
      return reply('Every matching bill has a posted bank match. Check with the billers if you need confirmation they credited the payments.','bills','See all bills');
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
  const text=single?(/\bdue\b/.test(q)?first.label+' is due '+day(first.due)+'. ':'')+detail:named?'I found a few possible matches. Open one to check the payment history.':
    `I found ${items.length} bills. ${items.length>3?'Here are the first three. ':''}${first.status.group==='review'?'Let’s start with the ones that need a check.':''}`;
  return reply(text,'bills','All bills',{items:items.slice(0,3).map(({match,...summary})=>summary),context:single?{billId:first.id}:{},next:['spend','pay','bills']});
}

function breakdown(p,prior) {
  if(prior.preview){
    const {through,deposit,date}=prior.preview;
    const amount=prior.amount||0;
    const calendar=amount?purchaseCalendar(p):p.forecast;
    const days=calendar.days.filter(d=>d.date<=through);
    const sum=k=>days.reduce((n,d)=>n+d[k],0);
    const goals=calendar.goalReserveCents||0;
    const close=calendar.openingCents+deposit-sum('billsCents')-sum('essentialsCents')-amount;
    return reply('By '+day(through)+', the projected close is '+usd(close)+
      (deposit?' with one check of '+usd(deposit)+' on '+day(date)+'.':' with no deposits.')+
      ' The low during this period can be lower than the closing balance.','forecast','View forecast',
      {context:prior,...protection(calendar),parts:[['Starting cash',p.forecast.openingCents],
        ['Expected deposits',deposit],['Bills',-sum('billsCents')],['Essentials',-sum('essentialsCents')],
        ...(goals?[['Protected goals',-goals]]:[]),...(amount?[['Purchase',-amount]]:[]),['Projected close',close]],
        next:['onTime','late','noPay']});
  }
  if(prior.amount && !prior.date){
    const left=p.safeToSpendCents-prior.amount;
    return budget('Your funded extras through '+day(p.periodEnd)+' are '+usd(p.safeToSpendCents)+
      '. After '+usd(prior.amount)+', '+(left>=0?usd(left)+' would remain.':'you’d be '+usd(-left)+' over.')+
      ' Expected pay is separate from this allowance.',{context:prior,
      parts:[['Funded extras',p.safeToSpendCents],['Purchase',-prior.amount],['Remainder',left]],next:['late','noPay','bills']});
  }
  const parts=[['Available checking',p.availableCents],['Bills reserved',p.billsReservedCents],
    ['Unreflected pending debits',p.pendingOutflowCents],['Collections in transit',p.creditPaymentsReservedCents],
    ['Living costs',p.essentialsCents],['Checking cushion',p.cushionCents],['Later bills',p.futureReserveCents],
    ['Gap including cushion',p.shortfallCents]];
  return reply(`We protect bills, essentials and your cushion through ${day(p.protectThrough)}. Your goals and monthly spending also limit extras to ${usd(p.safeToSpendCents)} through ${day(p.periodEnd)}.`,
    'details','See full plan',{context:prior,parts:parts.filter(([_,n],i)=>i===0||n>0),next:['bills','food','late']});
}

export function answerPenney(question,c,prior={},intent='',analysis={}) {
  // An optional classification can help with unfamiliar wording. It cannot
  // override a local date, a negative scenario, a ledger match or a hold.
  const local=resolveQuestion(question,c,prior,'',{});
  if(!intent || !local.clarify || intent==='conversation' || intent==='unknown')return local;
  return resolveQuestion(question,c,prior,intent,analysis);
}

function resolveQuestion(question,c,prior,intent,analysis) {
  const raw=String(question||'').trim().slice(0,320), q=norm(raw), p=c.plan;
  const checkHistory=/\b(did i|did we|have i|have we|did you|was|were)\b/.test(q);
  const describingPay=/\b(?:my|our|next|expected|take home) pay\b|\bpay (?:is|comes|will be|ends up|forecast|estimate|history|projection)\b/.test(q);
  const checkingCost=/\b(?:can|could|should) (?:i|we) (?:afford to )?pay\b|\b(?:enough|on track|afford) to pay\b/.test(q);
  if(!checkHistory && (/\b(send|submit|transfer|wire|move money|make a payment|set up autopay|schedule a|autopay|cancel)\b/.test(q) ||
    /\bschedule\b.*\d/.test(q) || !checkingCost && (/\bpay (my|the|this|it|now)\b/.test(q) ||
      !describingPay && (/^pay\b/.test(q) || /\bpay\b.*\d/.test(withoutLookback(q).replace(/\b(?:next|in|over|last|past|previous|trailing) \d+ days?\b/,''))))))
    return reply('I can check a payment or show you a bill. I can’t send, schedule or change payments here.','bills','View bills');
  if(/\b(privacy|share|openai|sharing)\b/.test(q))
    return reply(c.askAI?'With chat enabled, OpenAI gets your message, up to two earlier shared questions and your tone.'+
      (c.state.analyst?.planChatEnabled?' You also enabled a summary of plan totals, dates, pay estimates and risks.':' Your plan totals stay here.')+
      ' I calculate the numbers here.':'Your questions stay in this tab. Chat sharing and OpenAI briefings have separate controls.','privacy','AI privacy');
  const offline=bankHold(c);
  const held=offline || planHold(c);
  const credit=creditQuestion(q,prior,c.state.ledger);
  if(credit)return creditAnswer(c,q,credit,held);
  const timeline=savingsTime(raw,c,prior.timeline,held);
  if(timeline)return timeline;
  if(offline)return recordedPay(c,q,offline) || offline;
  const activity=activityQuestion(c,q);
  if(activity && !held){
    const answer=activityAnswer(c,raw,q,prior,activity);
    if(answer)return answer;
  }
  const history=!held && payHistoryQuestion(raw,q,c,prior);
  if(history && history!=='outlook')return history;
  if(history==='outlook'){
    const comparison=householdAnswer(withoutLookback(raw),withoutLookback(q),c,prior,'outlook',analysis);
    if(comparison)return comparison;
  }
  const payroll=/\b(paycheck|payday|payroll|direct deposit|my check|my deposit|last check|last pay)\b/.test(q);
  const previousPay=payroll && /\b(last|previous|most recent)\b/.test(q) || /\bwhen (?:was i|did i get) paid\b/.test(q);
  const absence=absentPay(raw);
  if(!/\b(rent|mortgage|electricity|phone|bills?|payment)\b/.test(q) && (intent==='pay_report' || payroll &&
      /\b(posted|post|come in|hit|landed|arrived|report|compared|compare|received)\b/.test(q) && !/\b(will|if|expected to)\b/.test(q))) {
    const receipt=payReportAnswer(c);
    if(receipt)return receipt;
  }
  const fact=recordedPay(c,q,held);
  if(fact)return fact;
  const spending=spendingAnswer(c,q,prior,intent);
  if(spending)return spending;
  if(/\bpending\b/.test(q) && /\b(?:anything|what s|transactions?|charges?|debits?|activity)\b/.test(q) &&
      !/\b(?:bill|payment|payroll|paycheck|deposit|rent|mortgage)\b/.test(q)){
    const amount=p.pendingOutflowCents;
    return reply(!held && amount>0?'The plan reserves '+usd(amount)+' for pending debits beyond the bill reserves. Open transactions for all pending activity.':
      'Check transactions for pending charges, including any already reflected in your balance.','activity','See transactions');
  }
  if(!held) {
    const goalSchedule=prior.perCheck && /\b(?:checks|paychecks|paydays|weekly|biweekly|monthly|every|twice)\b/.test(q);
    const income=!goalSchedule && paycheckMention(raw,c,prior);
    if(income)return income;
    const planned=householdAnswer(raw,q,c,prior,intent,analysis);
    if(planned)return planned;
    const untilPayday=/\b(?:before|until|through|by) (?:my |our |the )?(?:next )?(?:payday|paycheck|i get paid)\b/.test(q);
    const generalLimit=untilPayday && !/\d/.test(q) && /\b(?:how much|what) (?:can|could|should) (?:i|we) (?:afford|spend)\b/.test(q);
    const projected=!generalLimit && datedPurchase(raw,p,prior,intent);
    if(projected?.projection && projected.context?.awaitingPay)return purchaseHistory(c,q,projected.context) || projected;
    if(projected)return projected;
  }
  const pay=intent==='income_estimate' || /\b(paychecks?|payday|pay day|payroll|deposits?|income|salary|commission|pay check|get paid|got paid|my check|pay is|pay comes)\b/.test(q);
  const late=/\b(late|smaller|delayed|delay|slips)\b/.test(q);
  if(!absence && (previousPay || pay && /\b(post|posted|cleared|arrive|arrived|come in|come through|hit|received|got paid|get paid|landed|deposited|show up)\b/.test(q) && !/\b(when|will|expect|next|if|late)\b/.test(q))) {
    return lastPayroll(c);
  }
  const targetedBill=/\b(due|clear|cleared|payments?|paid|post|posted|bills?|pending|reversed|returned|mortgage|rent|go through|come out)\b/.test(q);
  if(!absence && (!pay || /\bbills?\b/.test(q)) && (targetedBill || prior.billId || !/\d/.test(q) && !late)) {
    const answer=billAnswer(c,q,prior);
    if(answer)return answer;
  }
  if(held)return held;
  if(/\b(?:upcoming|future|next|planned)\b.*\bexpenses\b/.test(q))
    return billAnswer(c,q+' bills due',prior);
  if(/\bneeds attention\b/.test(q))return billAnswer(c,'any bills due',{});
  if(absence || intent==='missed'){
    const extra=/\b(?:spend|buy|afford|purchase)\b/.test(q) && /\d/.test(q)?purchaseAmount(raw):prior.amount;
    if(extra===null)return budget('What is the single purchase amount to test without pay?');
    return missedPay(p,extra,undefined,prior);
  }
  if(pay && /\d/.test(q) && !/\b(spend|buy|afford)\b/.test(q))
    return reply('You can test a different take-home amount in Forecast. Your current spending limit stays based on funds already available.','forecast','Test a paycheck');
  const testPurchase=/\d/.test(q) && (['purchase','purchase_amount'].includes(intent) || prior.amount && priceEdit.test(q) ||
    /\b(spend|buy|afford|purchase|dinner|what about|how about|instead|another|more|extra)\b/.test(q)||/^[\d$.,\s?]+$/.test(raw));
  if(testPurchase){
    let amount=purchaseAmount(raw);
    if(!amount) return budget('Try one purchase amount in dollars, like “Can I spend $40.50?”');
    amount=revisedPrice(q,amount,prior.amount);
    if(amount>1e11 || amount<=0)return budget('That’s outside the range I can test. Try a positive purchase amount.');
    const correction=priceEdit.test(q) || /\b(instead|what about|another|how about)\b/.test(q);
    if(late || prior.late && correction)return paycheck(p,'late',amount,prior);
    if(prior.noPay && correction)return missedPay(p,amount,undefined,prior);
    return purchase(p,amount,prior);
  }
  if(prior.preview && /\b(left|remaining|after that|what s left|show the math|explain)\b/.test(q) &&
    !/\b(gas|grocer\w*|bills?|budget|month)\b/.test(q))return breakdown(p,prior);
  if(prior.amount && /\b(left|remaining|after that|what s left|still afford|leaves)\b/.test(q) &&
    !/\b(gas|grocer\w*|bills?|payday|budget|month)\b/.test(q))return purchase(p,prior.amount,prior);
  if(intent==='essentials' || !late && /\b(gas|fuel|grocer\w*|food|essentials|living costs)\b/.test(q))return essentials(c,q);
  if(intent==='late')return paycheck(p,'late',prior.amount,prior);
  if(intent==='payday')return paycheck(p,'expected',prior.amount,prior);
  if(intent==='bills')return billAnswer(c,q,prior) || billAnswer(c,'any bills due',{});
  if(late || (pay && !/\b(spend|afford|left|extras|budget|fun)\b/.test(q)) || /\b(on time|forecast)\b/.test(q))
    return paycheck(p,late?'late':'expected',/\b(without|ignore|forget|start over)\b/.test(q)?0:prior.amount,prior);
  if(intent==='breakdown' || /\b(why|how come|breakdown|break down|show the math|math|broke|tight|zero|explain|cushion|details)\b/.test(q))return breakdown(p,prior);
  if(/\b(allowance|fun|extras|spend|spending)\b/.test(q) && /\bthis month\b/.test(q))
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
// Only carry an explicit purchase input into a temporary update. The
// estimate, receipt, computed balances and model context all expire.
function purchaseInput(input) {
  if(!input?.amount || input.testPay || input.preview || input.awaitingPay || input.awaitingTotal)return;
  const {amount,date,month,item,scenario}=input;
  return {amount,date,month,item,scenario};
}

// Re-evaluate the uninterrupted sequence of waiting questions locally, in
// order. A short reply such as "the 18th" needs its original purchase. Never
// call the model again, replay UI actions or retain old financial answers.
function refreshTurns(active,c,held) {
  const turns=[];
  let resume;
  const past=active.turns;
  if(held?.updating || active.held?.updating){
    let start=past.length;
    while(start && (past[start-1].answer.updating || held?.updating && past[start-1].answer.pending))start--;
    const input=start?purchaseInput(past[start-1].answer.context):active.resume;
    if(held?.updating)resume=input;
    for(const {q} of past.slice(start)){
      const prior=turns.length?turns.at(-1).answer.context:input;
      turns.push({q,answer:answerPenney(q,c,prior)});
    }
  }
  if(!turns.length){
    for(const turn of past.slice().reverse()){
      const input=turn.answer.context?.timeline;
      if(!input)break;
      turns.unshift({q:turn.q,answer:calculateTimeline(input,c,held)});
    }
  }
  return {turns,resume};
}

function conversation(c) {
  // Reset after a fresh workspace load or a hold, even without navigation.
  const held=bankHold(c)||planHold(c);
  const scope=JSON.stringify([c.key,c.source,c.state.planning?.primaryAccountId,c.state.planning?.savingsAccountIds,
    c.state.analyst?.chatEnabled,c.state.analyst?.planChatEnabled]);
  const marker=JSON.stringify([scope,c.state.coach?.version,c.state.ledger?.version,c.state.profile?.nextPayday,
    !!c.askAI,c.plan?.asOf,c.plan?.observedAt,c.plan?.transactionsSyncedAt,held?.text,c.canBrief]);
  if(!session || session.marker!==marker || session.plan!==c.plan || session.bank!==c.bank){
    const local=c.key && session?.scope===scope?refreshTurns(session,c,held):{turns:[]};
    session={marker,scope,plan:c.plan,bank:c.bank,held,...local};
  }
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
  const normalized=norm(q);
  if(activityQuestion(c,normalized) || isTimeline(q,prior?.timeline) || privateCredit(normalized,c.state.ledger) || prior?.credit || creditQuestion(normalized,prior,c.state.ledger))
    return askPenney(q,c);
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
  if(conversation(current)!==active){
    active.notify?.();
    return;
  }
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
  const summary=answer.parts?.map(([key,amount,detail])=>{
    const row=answer.monthlyExamples?card(usd(amount).replace(/\.00$/,'')+' / month',key):card(key,usd(amount),detail);
    return `<div>${row}</div>`;
  }).join('');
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
    ${hold?.updating?`<p>We can plan a savings goal while your bank updates.</p>`:hold?`<p>${esc(hold.text)}</p>${jump(hold)}`:`<p>Ask about your budget, a payment or your next check.</p>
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
  const last=turns.at(-1)?.answer;
  const next=last?.context?.timeline?last.next:held?(held.updating?['timeline']:[]):
    last?last.next || ['spend','bills','pay']:c.state.ledger?.collections?.length?['collections','savings','bills']:['savings','goal','bills'];
  const briefing=!held&&c.canBrief?`<button type="button" data-action="analyst" aria-haspopup="dialog">${icon('spark',17)} My briefing</button>`:'';
  return next.map(key=>`<button type="button" data-ask="${key}">${esc(prompts[key])}</button>`).join('')+briefing;
}
function label(c,held) {
  if(!c.source)return 'No plan yet';
  const source=c.source==='live'?'Balance':c.source==='sample'?'Sample plan':'Test bank';
  if(held?.updating)return c.updateLabel || 'Savings planning available';
  return source+' · '+(held?'Review needed':clock(c.plan.observedAt,c.state.profile?.timeZone));
}

export function penneyPage(c) {
  const {turns,held}=conversation(c);
  return `<section class="pn-chat" aria-labelledby="pn-title" data-penney>
    <header class="pn-header">
      <div><h1 id="pn-title">Penney</h1><span data-pn-stamp role="status">${esc(label(c,held))}</span></div>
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
    if(!turn?.classList.contains('pn-turn')){feed.scrollTop=0;return;}
    const question=turn.querySelector('.pn-you');
    const target=question?.offsetHeight>feed.clientHeight/2?turn.querySelector('.pn-who'):turn;
    feed.scrollTop+=target.getBoundingClientRect().top-feed.getBoundingClientRect().top-10;
  }
  const pending=()=>{
    const active=conversation(getContext());
    active.notify=()=>{if(root.isConnected)update();};
    form.querySelector('button').disabled=!!active.pending;
  };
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
      input.value='';
      update();
    }else if(button.dataset.ask)update(prompts[button.dataset.ask]);
  });
}
