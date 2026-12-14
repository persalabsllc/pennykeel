import {postedPayHistory,payRange,paydayRange} from './pay-history.mjs';
import {addMonths} from './saving.mjs';
import {purchaseCalendar} from './forecast.mjs';
import {absentPay} from './purchase.mjs';

const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=cents=>money.format(cents/100);
const label=(d,options)=>new Date(d+'T12:00:00Z').toLocaleDateString('en-US',{...options,timeZone:'UTC'});
const day=d=>label(d,{month:'short',day:'numeric'});
const month=d=>label(d,{month:'long'});
const payrollLink={view:'payday',cta:'See pay history'};
const scenarioNames=['Conservative','Typical','Optimistic'];
const scenarios=/\b(conservative|typical|optimistic)\b/;
const singleCheck=/\b(?:next (?:paycheck|pay check|check)|typical (?:check|paycheck)|per (?:check|paycheck|payday)|each (?:check|paycheck|payday)|average paycheck)\b/;
const explanation=/\b(?:assumptions?|assuming|assume|how did you|how do you|why|breakdown|based on what|what(?: is| s)? (?:that|this|it) based on|base that on|basing|calculate|explain|show (?:me )?(?:the |your )?(?:math|work|numbers))\b/;
const words=/\b(?:income|payroll|paychecks?|earnings|salary|take home|pay|deposits?|wages|commissions?|bring (?:home|in)|make a month|earn|(?:i|we) (?:will |ll |could |might |usually |normally )?(?:make|made|get paid))\b/;
const outlook=/\b(?:better off|worse off|financially|checking balance|cash flow|breathing room|left over|money left|how much (?:will|would) (?:i|we) have)\b/;
const lookback=/\b(?:(?:last|past|previous|prior|trailing)\s+120[ -]+days?|120[ -]+days?(?= (?:of|history|payroll|income|lookback|pay history)))\b/gi;
export const withoutLookback=text=>text.replace(lookback,' ').replace(/\s+/g,' ').trim();
const focusFor=(q,prior)=>scenarioNames.filter(k=>q.includes(k.toLowerCase())).length>1?'typical':
  scenarios.exec(q)?.[1]||prior||'typical';
const payBasis=c=>c.plan.paycheck?.source==='manual'?c.plan.paycheck:null;

function basis(r,days) {
  return 'I’m assuming future pay follows your recent pattern. I found '+r.depositCount+' payroll deposits totaling '+usd(r.totalCents)+' from '+day(r.start)+' to '+day(r.end)+
    '. I grouped pay by date and ranked overlapping '+(days?days+'-day':'one-month')+
    ' totals. The three estimates are the 25th, 50th and 75th percentiles.';
}
function cautions(r) {
  return [r.warning,'Estimates only. No change to today’s spending limit.'].filter(Boolean).join(' ');
}
function pending() {
  return {...payrollLink,text:'I see a pending deposit that may be pay. Let’s check it before projecting another deposit. I haven’t added it to what you can spend.'};
}
function shortHistory(h) {
  if(!h)return {...payrollLink,text:'I need a current, matching checking history before estimating income. Let’s check the latest bank update.'};
  if(h.pending)return pending();
  return {...payrollLink,text:h.dayCount?
    'I found '+usd(h.totalCents)+' in posted payroll on '+h.dayCount+' '+(h.dayCount===1?'date':'dates')+
    '. I need at least two pay dates and enough history to compare full months before giving a range.':
    'I couldn’t identify posted payroll in up to 120 days of checking history. Let’s check how your bank labeled the deposits.'};
}

function perPayday(c,q,detail) {
  const h=postedPayHistory(c);
  const range=paydayRange(h);
  if(!range)return;
  const saved=payBasis(c);
  const intro=saved?'Your saved estimate for '+day(saved.date)+' is '+usd(saved.incomeCents)+'. ':
    'I’d use '+usd(range[focusFor(q)])+' as a rough guide per payday. ';
  const note=detail?' I added split checks on each date, then ranked those totals from lowest to highest.':'';
  return {...payrollLink,text:intro+'I found '+h.depositCount+' deposits on '+h.dayCount+
    ' pay dates. A commission can make one payday much larger than another.'+note,
    parts:scenarioNames.map(k=>[k,range[k.toLowerCase()]]),context:{historyCheck:true},
    note:cautions(h),next:['monthlyPay','outlook','spend']};
}

function monthly(c,q,detail,actual,days=0) {
  const h=postedPayHistory(c);
  if(actual && h?.depositCount) {
    return {...payrollLink,text:'I found '+usd(h.totalCents)+' across '+h.depositCount+' posted payroll '+
      (h.depositCount===1?'deposit':'deposits')+' in checking from '+day(h.start)+' through '+day(h.end)+
      '. That’s take-home pay I could identify, before any spending.',next:['monthlyPay','outlook']};
  }
  const r=payRange(h,days);
  if(!r && days && payRange(h))return {...payrollLink,text:'I can compare whole months, but there isn’t enough history to estimate '+days+' days reliably.',next:['monthlyPay']};
  if(!r)return shortHistory(h);
  const focus=focusFor(q);
  const period=days?'the next '+days+' days':month(r.month);
  const saved=payBasis(c);
  const overlaps=saved && (days?Date.parse(saved.date)<Date.parse(h.end)+days*86400000:saved.date.slice(0,7)===r.month.slice(0,7));
  const same=r.conservative===r.optimistic;
  const range=same?'The three estimates match because the middle half of past totals were the same.':'';
  const intro=detail?basis(r,days):
    'For '+period+', my '+focus+' estimate is '+usd(r[focus])+' in take-home pay. I used '+
      r.depositCount+' posted payroll deposits across '+h.days+' days.';
  const note=overlaps?'Your saved '+day(saved.date)+' check is a separate estimate. I didn’t add it on top.':'';
  return {...payrollLink,text:[intro,detail?'Here’s the range for '+period+'.':'',range,note].filter(Boolean).join(' '),
    parts:scenarioNames.map(k=>[k,r[k.toLowerCase()]]),note:cautions(r),
    context:{historyMonth:true,days},next:['outlook','assumptions','spend']};
}

// Distinguish requests about actual income, total future receipts and a
// balance comparison from a payment instruction, purchase or single check.
export function payHistoryQuestion(raw,q,c,prior) {
  if(absentPay(raw) || /\b(?:spend|spent|afford|purchase|buy|overdraft|save|savings|bills? due|late|delayed|gross|annual|yearly|withdraw|transfers?|payments?|owe|last month|last paycheck|saved|on file|this month|next week|pending)\b/.test(q))return;
  if(/\b(?:rent|mortgage|utilities|insurance|pay for|how much (?:will|did|do|would|should) (?:i|we) pay)\b/.test(q))return;
  const stripped=withoutLookback(q);
  const hasDays=stripped!==q;
  const duration=/\b(?:next|in|over) (30|60|90) days\b/;
  const days=Number(duration.exec(stripped)?.[1]||0);
  if(/\d/.test(stripped.replace(duration,'')) || /\b(?:when|did .* (?:arrive|post|hit)|has .* (?:arrived|posted))\b/.test(q))return;
  const withHistory=hasDays || /\b(?:history|historical|past|recent|based on|previous|normally|usually|average)\b/.test(q);
  const requested=scenarios.test(q);
  const detail=explanation.test(q);
  const asksAboutIncome=words.test(q) || /\b(?:how much(?: money)? (?:do|did|will|could|would|should|can) (?:i|we) (?:expect to )?(?:make|earn|take home|get paid)|money coming in)\b/.test(q);
  const forward=/\b(?:next month|estimate|forecasts?|project|projections?|predict|expect|assume|might|will|would)\b/.test(q);
  const today=c.plan.forecast?.days?.[0]?.date;
  const named=/\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/.exec(q)?.[0];
  if(named && (!today || named!==month(addMonths(today.slice(0,7)+'-01',1)).toLowerCase()))return;
  const monthlyAsk=days || named || /\b(?:monthly|a month|per month|next month|how much do (?:i|we) (?:make|earn|bring home))\b/.test(q);
  if(outlook.test(q) && (withHistory || requested || monthlyAsk || asksAboutIncome))return 'outlook';
  if(!monthlyAsk && !singleCheck.test(q) && (detail || requested) && !/\b(?:budget|bills?|account|goal|payday)\b/.test(q)){
    if(prior.historyPurchase && prior.awaitingPay && !prior.testPay)return purchaseHistory(c,q,prior);
    if(prior.outlook?.history)return 'outlook';
    if(prior.historyMonth)return monthly(c,q,detail,false,prior.days);
    if(prior.historyCheck)return perPayday(c,q,detail);
  }
  if(!monthlyAsk && singleCheck.test(q)){
    if(requested || withHistory || (!payBasis(c) && !prior.amount && !prior.testPay && /\b(?:how much|expect|estimate|project|what will)\b/.test(q)))return perPayday(c,q,detail);
    return;
  }
  if(!asksAboutIncome && !(requested && /\b(?:scenarios?|forecasts?|next month|estimates?)\b/.test(q)))return;
  const actual=hasDays && !forward && !requested && !monthlyAsk;
  if(!actual && !monthlyAsk && !requested && !(withHistory && forward) &&
     !/\b(?:(?:estimate|forecast|project|predict) (?:my |our )?(?:income|earnings|payroll|take home|deposits)|(?:payroll|income|paycheck|pay|earnings) (?:forecast|estimate|projection))\b/.test(q))return;
  return monthly(c,q,detail,actual,days);
}

// Compare ending cash only. The bank balance is already net of posted pay.
// Start from the no-deposit ledger and substitute ONE history total. Never
// add planned pay to that total, invent posting dates or infer a daily low.
function rangeThrough(c,through) {
  const f=c.plan.forecast, today=f.days[0].date;
  const days=through===addMonths(today,1)?0:Math.round((Date.parse(through)-Date.parse(today))/86400000)+1;
  if(days && days<28)return;
  const h=postedPayHistory(c);
  const r=payRange(h,days);
  if(!r)return;
  const rows=f.days.filter(d=>d.date<=through);
  const bills=rows.reduce((sum,d)=>sum+d.billsCents,0);
  const essentials=rows.reduce((sum,d)=>sum+d.essentialsCents,0);
  return {f,days,r,rows,bills,essentials};
}

function balances(r,net) {
  return scenarioNames.map(k=>[k,net+r[k.toLowerCase()],usd(r[k.toLowerCase()])+' in pay']);
}

// When there is no dated pay estimate, show the closing range on the
// purchase day. A positive close does not establish that the money clears first.
export function purchaseHistory(c,q,ctx) {
  if(!ctx?.awaitingPay || ctx.scenario!=='expected' || ctx.testPay || !ctx.date || !ctx.amount)return;
  const frame=rangeThrough(c,ctx.date);
  if(!frame)return;
  const {f,r,days,bills,essentials}=frame;
  const goals=purchaseCalendar(c.plan,f).goalReserveCents||0;
  const mode=focusFor(q,ctx.historyPurchase);
  const net=f.openingCents-goals-bills-essentials-ctx.amount;
  const margin=net+r[mode]-f.cushionCents;
  const item=usd(ctx.amount)+' '+(ctx.item||'purchase');
  const detail=explanation.test(q);
  const parts=detail?[['Starting cash',f.openingCents],['Estimated pay · '+mode,r[mode]],
    ...(goals?[['Protected goals',-goals]]:[]),['Bills',-bills],['Essentials',-essentials],['Purchase',-ctx.amount],
    ['After purchase',net+r[mode]]]:balances(r,net);
  const result=margin<0?'you’d be '+usd(-margin)+' below your cushion':
    margin===0?'you’d be right at your cushion':'you’d have '+usd(margin)+' above your cushion';
  const text=detail?basis(r,days)+' Here’s the '+mode+' math for the '+item+' on '+day(ctx.date)+'.':
    'If my '+mode+' estimate of '+usd(r[mode])+' arrives by '+day(ctx.date)+', '+result+' after the '+item+
    ', bills and essentials. I’d wait for deposits to clear and check the bills that follow.'+
    '\n\nAfter the purchase on '+day(ctx.date);
  return {...payrollLink,text,parts,context:{...ctx,historyPurchase:mode},editPay:true,
    note:'This checks the end of that day. Pay could arrive after bills are due. '+cautions(r),next:['math','noPay','monthlyPay']};
}

export function historyComparison(c,q,through,context) {
  const frame=rangeThrough(c,through);
  if(!frame)return;
  const {f,days,r,rows,bills,essentials}=frame;
  const costs=bills+essentials;
  const net=f.openingCents-costs;
  const mode=focusFor(q,context.outlook.history);
  const change=net+r[mode]-(c.plan.availableCents??f.openingCents);
  const margin=net+r[mode]-f.cushionCents;
  const saved=payBasis(c);
  const focus=context.outlook.concern;
  const urgent=focus==='fuel' || focus==='groceries';
  const untilPay=rows.filter(d=>d.date<=f.nextPayday);
  const gap=untilPay.reduce((n,d)=>n+d.billsCents+d.essentialsCents,0)-f.openingCents;
  const risk=gap>0 && f.nextPayday<=through?
    'Before pay, bills and essentials through '+day(f.nextPayday)+' could leave a '+usd(gap)+' gap.':
    'Bills can still come due before pay arrives.';
  const intro=urgent?'Let’s protect gas and groceries first. ':'';
  const trend=change?usd(Math.abs(change))+(change>0?' higher':' lower'):'about the same';
  const selected='My '+mode+' estimate is '+usd(r[mode])+' in new pay by '+day(through)+'. After '+
    usd(costs)+' in bills and essentials, checking could be '+trend+(change?' than today.':' as today.');
  const cushion=margin<0?'That’s still '+usd(-margin)+' below your cushion.':
    'That leaves '+usd(margin)+' above your cushion.';
  const manual=saved && saved.date<=through?'I’m using history instead of adding your '+usd(saved.incomeCents)+' '+day(saved.date)+' estimate.':'';
  const detail=explanation.test(q);
  const parts=detail?[['Starting cash',f.openingCents],['Estimated pay · '+mode,r[mode]],['Bills',-bills],['Essentials',-essentials],
    ['Checking · '+day(through),net+r[mode]]]:balances(r,net);
  const reserves=(c.plan.availableCents??f.openingCents)-f.openingCents;
  const note=[manual,reserves>0?'Starting cash already sets aside '+usd(reserves)+' for pending debits or credit payments.':'',c.plan.actions?.some(a=>a.decision==='verify')?'Some bills need review.':'',
    'Before extras or transfers.',cautions(r)].filter(Boolean).join(' ');
  return {...payrollLink,text:detail?basis(r,days)+' Here’s the '+mode+' math through '+day(through)+'.':
    intro+selected+' '+cushion+' '+risk+'\n\nProjected checking on '+day(through),
    parts,note,context:{outlook:{...context.outlook,history:mode}},next:['math','noPay','monthlyPay']};
}
