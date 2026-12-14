import {historyComparison} from './pay-history-chat.mjs';
import {outlookData} from './outlook.mjs';
import {roadmapData} from './roadmap.mjs';
import {priorityAnswer} from './priority-chat.mjs';
import {goalAnswer} from './goal-chat.mjs';
import {addMonths} from './saving.mjs';
import {oneCheck,purchaseAmount,absentPay,trialAmount} from './purchase.mjs';
import {initialPay,forecastScenario,purchaseCalendar} from './forecast.mjs';
import {parsePurchaseDate} from './purchase-date.mjs';

const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=cents=>currency.format(cents/100);
const day=d=>new Date(d+'T12:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const plus=(d,n)=>new Date(Date.parse(d)+n*86400000).toISOString().slice(0,10);
const sum=(rows,field)=>rows.reduce((n,d)=>n+d[field],0);
const lowest=rows=>rows.reduce((a,b)=>a.lowCents<=b.lowCents?a:b);
const outlookLink={view:'outlook',cta:'See breathing room'};
const follow=/\b(what if|what about|how about|and if|instead|how come|why|explain|show the math|on time|late|without pay|no pay)\b/;
const income=/\b(deposits?|paychecks?|next payday|income|take home|paid|commission|payroll|expect|net pay|checks?|coming in|(?:i|we) (?:get|make|receive|earn|bring home))\b/;
const spent=/\b(did i|last month|spent|have i|have we|transactions?|paid for)\b/;
const price=/\b(buy|price|afford|purchase|spend|cost)\b/;
const worried=/\b(broke|struggling|stressed|stressful|tired|worried|scared|anxious|barely|rough|panicking|overwhelmed|sick of)\b/;
const specific=/\b(rent|mortgage|power|electricity|electric|lights|phone|cell|insurance|utilities|water|internet)\b/;
const saveRequest=/\b(how much (?:can|should|could|do) (?:i|we) (?:put away|put aside|save|set aside)|start saving|emergency fund|saving enough|recovery plan|build (?:my |our )?(?:reserve|savings)|savings plan)\b/;

function concernFor(q,analysis) {
  if(/\b(gas|fuel|tank)\b/.test(q))return 'fuel';
  if(/\b(groceries|food)\b/.test(q))return 'groceries';
  return analysis.concern||'none';
}
function opening(c,concern) {
  const me=c.state.coach?.personal;
  const name=me?.nickname?me.nickname+', ':'';
  if(me?.tone==='direct')return '';
  const response=concern==='fuel'?'having to worry about gas is exhausting.':
    concern==='groceries'?'it’s stressful wondering if there’s enough for food.':'it’s tough feeling squeezed between checks.';
  return (name?name+response:response[0].toUpperCase()+response.slice(1))+' ';
}

function throughPhrase(raw,base,prior,analysis) {
  const d=base.today, last=base.series.at(-1).date;
  const n=raw.match(/\b(\d{1,3})\s*[- ]?\s*(days?|weeks?|months?)\b/i);
  if(n){
    const unit=n[2][0].toLowerCase(), count=Number(n[1]);
    if(unit==='m')return addMonths(d,count);
    return plus(d,(unit==='w'?7:1)*count-1);
  }
  if(/\bend of next month\b/i.test(raw))return plus(addMonths(d.slice(0,7)+'-01',2),-1);
  if(/\b(next month|a month from|in a month)\b/i.test(raw))return addMonths(d,1);
  if(/\b(next year|in a year)\b/i.test(raw))return addMonths(d,12);
  if(/\b(end of (?:this |the )?month|month end|this month)\b/i.test(raw))return plus(addMonths(d.slice(0,7)+'-01',1),-1);
  if(/\b(when|how long)\b/i.test(raw) && !/\bby\b/i.test(raw))return last;
  const parsed=parsePurchaseDate(raw,d);
  if(parsed?.date)return parsed.date;
  if(parsed?.month)return plus(addMonths(parsed.month+'-01',1),-1);
  if(analysis.horizon==='next_month')return addMonths(d,1);
  if(analysis.horizon==='payday')return base.essentials.through;
  const count=Number(analysis.horizon?.split('_')[0]);
  return count?plus(d,count-1):prior?.through||plus(d,29);
}

// A reply to the income question replaces every earlier projection in this
// test. The period total is credited once, after the last day's debits.
function trialIncome(raw,q,c,prior,d) {
  if(!prior || !/\d/.test(q) || price.test(q) || /\b(days?|weeks?|months?)\b/.test(q))return;
  if(!income.test(q) && !/^(?:about |around |roughly |maybe )?[\d ]+$/.test(q))return;
  if(/\b(already|posted|got paid|was paid|in checking|in my account|balance|pending|gross|received|deposited|cleared)\b/.test(q))
    return {error:'Let’s check deposits first. I only want to count new take-home pay that isn’t already in checking.'};
  const next=/\bnext (paycheck|check|payday)\b/.test(q);
  const parsed=parsePurchaseDate(raw.replace(/\bnext payday\b/i,'next check'),d.today,prior.through.slice(0,7));
  const active=prior.estimate;
  const cents=trialAmount(parsed?.text??raw,c.plan,active?.single?
    {testPay:active.cents,testPayday:active.date}:active?{testPayDate:active.date}:{});
  const date=parsed?.date||(next?c.plan.forecast.nextPayday:prior.through);
  if(!cents || parsed?.error || parsed?.month || !d.series.some(r=>r.date===date))
    return {error:d.pay.manual?'I kept your saved paycheck. To test a change, give me one take-home amount and date.':
      'How much new take-home pay do you expect in total, and by what date? I’ll test it once.'};
  // Only a check explicitly tied to the next payday can travel to a
  // purchase or the income editor. A period total stays in this comparison.
  const single=date===c.plan.forecast.nextPayday && (next || !!parsed?.date && /\bon\b/.test(q)) &&
    !/\b(by|through|before|between|deposits|checks|paychecks|total|combined|altogether|in all)\b/.test(q);
  return {cents,date,single};
}

function comparison(raw,q,c,previous,a,prior) {
  let mode=absentPay(raw)?'none':
    /\b(late|smaller|delayed)\b/.test(q)?'stress':/\bon time\b/.test(q)?'expected':
    a.scenario==='stress'||a.scenario==='none'?a.scenario:previous?.mode||'expected';
  let d=outlookData(c,mode);
  if(!d)return {text:'Let’s check the next payday and refresh the plan before projecting a balance.',view:'payday',cta:'Check payday'};
  if(c.plan.paycheckHold)return {view:'payday',cta:'Review payday',
    text:'Your paycheck estimate is on hold. '+c.plan.paycheckHold+' I’ve left future pay out of the forecast.'};
  const trial=absentPay(raw)?null:trialIncome(raw,q,c,previous,d);
  if(trial?.error)return {...outlookLink,text:trial.error,context:{outlook:previous}};
  if(trial && !/\b(late|smaller|delayed)\b/.test(q))mode='expected';
  const check=oneCheck(prior,c.plan.forecast);
  const earlier=previous?.estimate;
  const reusable=!earlier?.single || earlier.date===c.plan.forecast.nextPayday;
  const estimate=trial || (reusable && earlier) || (check.testPay?
    {cents:check.testPay,date:check.testPayday,single:true}:undefined);
  const through=trial?previous.through:throughPhrase(raw,d,previous,a);
  if(!d.series.some(r=>r.date===through))
    return {...outlookLink,text:'I can compare checking through '+day(d.series.at(-1).date)+'. For a longer goal, tell me how much you need and when.'};
  if(estimate) {
    const f={...c.plan.forecast,nextPayday:estimate.date,pattern:null,manualPay:true};
    const check={source:'manual',date:estimate.date,incomeCents:estimate.cents};
    d=outlookData({...c,plan:{...c.plan,forecast:f,paycheck:check}},mode);
    if(!d)return {...outlookLink,text:'Let’s confirm payday before testing more income.'};
  }
  const focus=concernFor(q,a), concern=focus==='none'?previous?.concern||'none':focus;
  const context={outlook:{through,mode,concern,estimate}};
  const singleTrial=mode==='expected' && estimate?.single && estimate.date===c.plan.forecast.nextPayday;
  if(singleTrial)Object.assign(context,{testPay:estimate.cents,testPayday:estimate.date});
  if(!estimate && mode==='expected' && !/\b(?:on time|scheduled|as planned)\b/.test(q)){
    if(previous?.history)context.outlook.history=previous.history;
    const modeled=historyComparison(c,q,through,context);
    if(modeled)return modeled;
    delete context.outlook.history;
  }
  const rows=d.series.filter(r=>r.date<=through), low=lowest(rows), end=rows.at(-1);
  const deposits=rows.filter(r=>r.payCents>0), total=sum(deposits,'payCents');
  const bills=sum(rows,'billsCents'), living=sum(rows,'essentialsCents');
  const change=end.closingCents-d.openingCents;
  const limit=day(through);
  const short=Math.max(0,-end.marginCents);
  const needsPay=!d.pay.amountCents && mode!=='none';
  const intro=(worried.test(q)||a.mood==='worried')?opening(c,concern):'';
  const timing=/\b(when|how long)\b/.test(q) && !trial;
  const single=total && d.pay.cadence==='once';
  const following=d.pay.manual?.followingDate;
  const missingLater=single && following && following<=through && !estimate;
  const math=/\b(math|explain|how come|why)\b/.test(q);
  const lowGap=d.cushionCents-low.lowCents;
  const trend=change===0?'about where it started':usd(Math.abs(change))+(change>0?' higher':' lower');
  const fuel=concern==='fuel'||concern==='groceries'||a.related==='essentials';
  const e=d.essentials;
  const needs=concern==='fuel'?'gas':concern==='groceries'?'groceries':'essentials';
  const budget=concern==='fuel'?e.gasCents:concern==='groceries'?e.groceriesCents:null;
  const support=fuel && !estimate?(e.coveredCents<e.totalCents?
    'After bills and your cushion, you’re short '+usd(e.totalCents-e.coveredCents)+' for essentials'+(needs==='essentials'?'':' like '+needs)+' through '+day(e.through)+'.':
    'Current funds cover '+(budget===null?'planned essentials':usd(budget)+' budgeted for '+needs)+' through '+day(e.through)+'.'):'';
  let headline;
  if(needsPay) headline='I can’t tell yet if things will be easier by '+limit+'. I’m missing an income estimate.';
  else if(timing)headline=d.stableDate && d.stableDate<=through?
    (d.breach?'Checking could get back above your cushion on '+day(d.stableDate)+' and stay there through '+limit+'.':'Checking stays above your cushion through '+limit+' in this forecast.'):
    'I don’t see a sustained cushion through '+limit+' yet.';
  else headline='By '+limit+', checking would be '+trend+' after bills and essentials.'+
    (short?' That’s still '+usd(short)+' below your cushion.':' You’d be '+(end.marginCents?usd(end.marginCents)+' above':'right at')+' your cushion.');
  const incomeLine=needsPay?'':mode==='none'?'I left out every future deposit.':
    estimate && mode==='expected'?'I tested '+usd(estimate.cents)+' once on '+day(estimate.date)+', replacing projected pay.':
    mode==='stress'?(single?'I tested only one smaller, delayed check of '+usd(total)+' on '+day(deposits[0].date)+'.':
      'I tested the next check three days late and smaller.'+(!total?' No pay lands by '+limit+' in that case.':'')):
    single?'I counted only '+(d.pay.manual?'your saved':'one estimated')+' check of '+usd(total)+' on '+day(deposits[0].date)+'.':
    total?'That counts '+usd(total)+' in projected pay.':'No pay is projected by '+limit+'.';
  const risk=lowGap>0 && !needsPay && (low.date<through || low.payCents)?
    'Checking could dip '+usd(lowGap)+' below your cushion on '+day(low.date)+(low.payCents?' before that day’s deposit':'')+'.'+
    (estimate && !estimate.single && total && low.date<=estimate.date?' If it arrives sooner, give me the total and earlier date to test.':''):'';
  const later=missingLater?'I don’t have an amount for '+day(following)+' or later paydays.':'';
  const prompt=needsPay?'How much new take-home pay do you expect in total between now and '+limit+'?':'';
  const text=intro+[headline,support,incomeLine,later,risk,prompt].filter(Boolean).join(' ');
  const parts=math?[['Starting cash',d.openingCents],['Expected deposits',total],['Bills',-bills],['Essentials',-living],['Checking · '+limit,end.closingCents]]:
    needsPay?[['Bills through '+limit,bills],['Essentials',living]]:
    [['Starting cash',d.openingCents],['Checking · '+limit,end.closingCents],['Low · '+day(low.date),low.lowCents]];
  const link=estimate?{view:'forecast',cta:'See this estimate',projection:{amount:0,date:through,scenario:mode,testPay:estimate.cents,testPayDate:estimate.date}}:
    {...outlookLink,outlookMode:mode};
  const review=singleTrial && !c.state.coach?.income && c.plan.paycheck?.source!=='manual' && estimate.cents<=1e10;
  return {...link,context,text,parts,editPay:!!(needsPay||review),note:'Before optional spending or transfers.'+
    (c.plan.actions?.some(x=>x.decision==='verify')?' Some bills still need review.':''),
    next:needsPay?['priorities','noPay','food']:['math',mode==='expected'?'late':'onTime','priorities']};
}


// A cushion breach can occur well before an overdraft. Check actual daily
// lows (including debits before payday), not just the closing balance.
function overdraft(raw,q,{plan:p},prior) {
  const f=p.forecast;
  const basis=initialPay(p,f);
  if(basis.early || p.paycheckHold)return {text:p.paycheckHold || 'Review deposits before checking for overdrafts.',view:'payday',cta:'Review payday'};
  const trial=oneCheck(prior,f);
  const estimate=prior.outlook?.estimate;
  const testPay=trial.testPay || prior.testPayDate && prior.testPay || estimate?.cents;
  const testPayDate=prior.testPayDate || (!estimate?.single?estimate?.date:undefined);
  const pay=testPay?{amountCents:testPay,cadence:'once'}:basis;
  const date=parsePurchaseDate(raw,f.days[0].date);
  const until=/\b(?:until|through|before|by) (?:my |the )?(?:next )?(?:payday|paycheck|i get paid)\b/.test(q);
  const end=until?f.nextPayday:date?.date || prior.outlook?.through || p.paycheck?.followingDate || p.protectThrough;
  const days=f.days.filter(d=>d.date<=end);
  if(!days.length || days.at(-1).date!==end || !until && (date?.error || date?.month))
    return {text:'Which day in the forecast should I check for an overdraft?',view:'forecast',cta:'See forecast'};
  const amount=price.test(q)?purchaseAmount(date?.text??raw):prior.amount||0;
  const purchaseDate=price.test(q)?date?.date:prior.date;
  if(amount===null || amount && purchaseDate && !days.some(d=>d.date===purchaseDate))
    return {text:'What purchase amount and date should I include in this check?',view:'forecast',cta:'See forecast'};
  const mode=absentPay(raw) || until?'none':/\b(late|smaller|delayed)\b/.test(q)?'stress':
    /\bon time\b/.test(q)?'expected':prior.noPay?'none':prior.late?'stress':prior.scenario || prior.outlook?.mode || 'expected';
  const calendar=amount?purchaseCalendar(p,f):f;
  const {result}=forecastScenario(calendar,pay,{scenario:mode,purchaseCents:amount,purchaseDate,testPayDate});
  const rows=result.series.slice(0,days.length);
  const min=lowest(rows);
  const negative=rows.find(d=>d.lowCents<0);
  const outcome=negative?'Checking could go negative on '+day(negative.date)+'.':'I don’t see an overdraft through '+day(end)+' in this estimate.';
  const low=' The low is '+usd(min.lowCents)+' on '+day(min.date)+'.';
  const cushion=min.lowCents<f.cushionCents?' That’s '+usd(f.cushionCents-min.lowCents)+' below your cushion.':'';
  const deposits=sum(rows,'payCents');
  const basisLine=(deposits?' I counted '+usd(deposits)+' in estimated deposits':' I counted no future deposits')+
    (amount?' and a purchase of '+usd(amount):'')+'.';
  const limit=amount>p.safeToSpendCents && (!purchaseDate || purchaseDate<=p.periodEnd)?' That’s over your funded allowance.':'';
  return {text:outcome+low+cushion+basisLine+limit,view:'forecast',cta:'See forecast',next:['late','noPay','bills'],
    context:{...trial,amount,date:purchaseDate,scenario:mode,...(testPayDate?{testPay,testPayDate}:{})},
    ...(calendar.goalReserveCents?{note:'Balances exclude '+usd(calendar.goalReserveCents)+' protected for savings goals.'}:{}),
    projection:{amount,date:purchaseDate || days[0].date,scenario:mode,testPay,testPayDate}};
}

function weekend(raw,q,c,a) {
  const p=c.plan, f=p.forecast, today=f.days[0].date, weekday=new Date(today+'T00:00Z').getUTCDay();
  // Sunday is the remainder of this weekend. "Next weekend" means the
  // coming Saturday and Sunday, including when asked on the weekend.
  const sunday=plus(today,weekday===0 && /\bnext weekend\b/.test(q)?7:(7-weekday)%7);
  const rows=f.days.filter(r=>r.date<=sunday);
  const now=p.safeToSpendCents;
  const endsEarly=sunday>p.periodEnd;
  const explicit=/\d/.test(q), requested=explicit?purchaseAmount(raw):null;
  const next=['priorities','savings','outlook'];
  if(explicit&&!requested)return {text:'What’s the total cost of the weekend plan? I’ll check it against what’s available.',view:'budget',cta:'View budget',next};
  const unverified=p.actions?.some(x=>x.decision==='verify');
  const total=Math.max(0,purchaseCalendar(p,f).openingCents-sum(rows,'billsCents')-sum(rows,'essentialsCents')-f.cushionCents);
  const cap=Math.min(total,now);
  const limit='through '+day(endsEarly?p.periodEnd:sunday);
  let text=endsEarly?
    'Your current limit is '+usd(now)+' for extras through '+day(p.periodEnd)+'. I’d recheck after payday before committing money for '+day(sunday)+'.':
    !cap?'I’d skip extras this weekend. There’s no room left after the plan’s reserves.':
    requested?requested>cap?'I’d trim that by '+usd(requested-cap)+'. Your weekend limit is '+usd(cap)+'.':
    'Spending '+usd(requested)+' this weekend would leave '+usd(cap-requested)+' for other extras '+limit+'.':
    'Keep the weekend to '+usd(cap)+' or less. That’s your whole remaining allowance through '+day(p.periodEnd)+', including any extras before the weekend.';
  const bills=specific.test(q)||a.related==='bills'||a.related==='priorities';
  const check=bills?priorityAnswer(raw,c,a):null;
  if(check?.needsReview && cap)return {...check,text:'Let’s check that before counting on weekend spending. '+check.text};
  if(check)text+=' '+check.text;
  else if(unverified)text+=' Some bills still need a check.';
  if(!check && (saveRequest.test(q) || a.related==='savings')){
    const d=roadmapData(c);
    if(d.ready)text+=d.saveNowCents?' Your plan separately allows '+usd(d.saveNowCents)+' for savings right now.':
      ' I’d hold off on new savings for now.';
  }
  return {text,view:check?'bills':'budget',cta:check?'Review bills':'See budget',items:check?.items,next,
    context:{weekend:true},...(!check&&!endsEarly?{parts:[['Available for extras',cap],['Checking cushion',f.cushionCents]]}:{})};
}

function savings(c) {
  const d=roadmapData(c);
  if(!d.ready)return {text:'I need a current cash plan before I can suggest a savings amount.',view:'budget',cta:'Review budget'};
  const {saveNowCents:save,goalPaceCents:pace,next}=d;
  const goal=pace?' Your active goals need about '+usd(pace)+' a month in total.':'';
  const step=c.plan.shortfallCents?' Without another deposit, you’d need '+usd(c.plan.shortfallCents)+
    ' more for bills, essentials and your cushion through '+day(c.plan.protectThrough)+'.':
    next?.remainingCents?' You’re '+usd(next.remainingCents)+' away from '+({
    checking:'restoring your checking cushion', emergency:'your starter emergency fund',
    month:'one month of expenses in reserve',reserve:'your longer-term reserve'
  })[next.id]+'.':'';
  const text=(save?'I’d set aside up to '+usd(save)+' from current checking. The plan already allows for bills, essentials and your cushion.':
    'I’d keep the money in checking for now. Your plan has no surplus for savings today.')+step+goal;
  return {text,parts:[['Suggested savings now',save],['Remaining for extras',c.plan.safeToSpendCents]],
    view:'roadmap',cta:'Goals & savings',next:['weekend','goal','priorities']};
}

export function payReportAnswer(c) {
  const r=c.state.paydayReport, pay=c.bank?.payday;
  if(!r || r.accountId!==pay?.accountId || r.asOf!==c.bank.asOf || r.through!==pay.through ||
      (r.status==='review')!==!!pay.newIds?.length)return null;
  const link={view:'payday',cta:'Open payday report'};
  if(r.status==='changed')return {...link,text:'The earlier payroll match changed. Let’s check your bank activity before counting on that deposit.'};
  if(!r.deposits.length)return {...link,text:'I haven’t identified a new posted paycheck as of '+day(r.through)+'.'+
    (r.expectedDate?' Your expected date is '+day(r.expectedDate)+'.':'')+' Check transactions in case the bank used a different label.'};
  const delta=r.deltaCents;
  const actual=r.deposits.length===1?'One payroll deposit posted':'I see '+r.deposits.length+' posted payroll deposits';
  const dates=(r.deposits[0].date===r.deposits.at(-1).date?' on ':' from '+day(r.deposits[0].date)+' to ')+day(r.deposits.at(-1).date);
  const variance=delta==null?'':delta===0?' That matches the estimate.':
    ' That’s '+usd(Math.abs(delta))+(delta>0?' above':' below')+' the estimate.';
  return {...link,text:actual+' for '+usd(r.postedCents)+dates+'.'+variance+
    (r.status==='review'?' Confirm the next payday before planning extras.':' I’m using the bank balance without adding that pay again.'+
       (r.upcoming?.date?' The next check is expected '+day(r.upcoming.date)+'.':''))};
}

// Local calculations are the authority for every amount and status. Language
// interpretation can request a comparison or an additional check. It has no
// access to commands, account selection, saved goals or the payment ledger.
export function householdAnswer(raw,q,c,prior,intent,a={}) {
  if(c.ready===false || c.plan?.issues?.length || !c.plan?.forecast?.days?.length)return null;
  const ctx={...c,ready:true};
  if(/\b(?:overdraft|overdrawn|overdraw|go negative|below zero|run out of money)\b/.test(q) && !spent.test(q))
    return overdraft(raw,q,ctx,prior);
  if(/\bthis week\b/.test(q) && /\b(?:spend|extras|fun|allowance|budget)\b/.test(q) && !spent.test(q) && !/\d/.test(q)){
    const p=c.plan;
    const today=p.forecast.days[0].date;
    const sunday=plus(today,(7-new Date(today+'T00:00Z').getUTCDay())%7);
    const limit=p.safeToSpendCents?'The most you can use for extras this week is '+usd(p.safeToSpendCents)+'.':'There’s no room for extras this week.';
    return {text:limit+' That allowance covers all extras through '+day(p.periodEnd)+'.'+
      (sunday>p.periodEnd?' Recheck after payday for the rest of this week.':''),view:'budget',cta:'View budget',next:['math','weekend','bills']};
  }
  const previous=prior.outlook;
  const comparisonWords=/\b(better off|worse off|doing better|look like|where (?:will|would|am|do)|ahead|improv\w*|breathing room|room to breathe|outlook|recover|turn around|financially|comfortable|stop (?:being|living)|make (?:it|ends meet)|back on track|how (?:will|are|am) (?:i|we) (?:be|do|doing|look))\b/.test(q);
  const dated=/\b(next month|a month from|in a month|in (?:30|60|90) days|end of (?:the |this )?month|next (?:30|60|90) days)\b/.test(q);
  // "What will I have left after bills?" is a cash-flow question. Looking
  // up one matching bill cannot tell the user how much remains in checking.
  const afterBills=/\bafter (?:paying )?(?:all )?(?:(?:my|our|the) )?bills?\b/.test(q) &&
    /\b(?:left|remain\w*|balance|how much (?:will|would) (?:i|we) have)\b/.test(q) && !price.test(q);
  const wantsOutlook=!spent.test(q) && (afterBills || comparisonWords && (dated || !price.test(q)) ||
    dated && /\b(checking|balance|money|cash|standing|situation|struggling|broke|have|feel)\b/.test(q) && !price.test(q));
  const continued=previous && !price.test(q) && !spent.test(q) && !/\b(save|saving|savings|trip|vacation|rent|mortgage|phone|electricity|utilities|bills?)\b/.test(q) &&
    (follow.test(q)||dated||income.test(q)||/^(?:about |around |roughly |maybe )?[\d ]+$/.test(q));
  const week=/\bweekend\b/.test(q) && !spent.test(q) && !/\bwhat bills|bills due|which bills\b/.test(q);
  if(week || prior.weekend && /\d/.test(q) && /^(?:how about |what about |and |instead )?[\d ]+$/.test(q) ||
     intent==='weekend' && !dated && !spent.test(q) && !prior.amount)return weekend(raw,q,ctx,a);
  const scenarioFollow=previous?.history && intent==='outlook' && /\b(?:conservative|typical|optimistic|assum|basis|math|why|explain|how did|how do)\w*/.test(q);
  if(wantsOutlook || continued || scenarioFollow)return comparison(raw,q,ctx,continued||scenarioFollow?previous:null,a,prior);
  const goal=goalAnswer(raw,ctx,prior,intent,a);
  if(goal)return goal;
  const pastBill=/\b(did|have i|has|cleared|posted|paid|pending|go through)\b/.test(q) &&
    !/\b(keep|cut off|shut off|disconnect\w*|protect|evict\w*)\b/.test(q);
  const pricedItem=(price.test(q) || /\benough for\b/.test(q)) && /\d/.test(q) && !/\b(?:pay|bills?|payments?|cover|rent|mortgage|insurance)\b/.test(q);
  if(!pastBill && !pricedItem && (intent==='priorities' || /\b(priorities|prioritize|protect first|pay first|most urgent|most important|handle first|cut off|shut off|shutoff|disconnected|what needs attention)\b/.test(q) ||
     specific.test(q) && /\b(keep|make sure|covered|cover|afford|enough|protect|can i pay|due first)\b/.test(q)))
    return priorityAnswer(raw,ctx,a);
  if((intent==='savings' && !prior.amount || saveRequest.test(q))
      && !spent.test(q))return savings(ctx);
  if(intent==='outlook' && !prior.amount && !spent.test(q) && !(price.test(q)&&/\d/.test(q)))return comparison(raw,q,ctx,null,a,prior);
  if((worried.test(q)||a.mood==='worried') && !price.test(q) && !spent.test(q) && /\b(gas|groceries|money|broke)\b/.test(q))
    return comparison(raw,q,ctx,null,a,prior);
  return null;
}
