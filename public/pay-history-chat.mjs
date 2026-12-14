import {PAY_HISTORY_DAYS,payByDate,postedPayHistory,payRange,paydayRange} from './pay-history.mjs';
import {addMonths} from './saving.mjs';
import {periods} from './spending-chat.mjs';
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

const shift=(date,n)=>new Date(Date.parse(date)+n*86400000).toISOString().slice(0,10);

// Use the same pay-date grouping for the latest deposit, a history
// question and a receipt lookup. Never pick one arbitrary check from a draw
// and a commission that arrived together.
export function lastPayroll(c,h=postedPayHistory(c)) {
  const answer={...payrollLink,context:{postedPay:true},next:['month','monthlyPay','spend']};
  const rows=c.bank.payday.sources?.flatMap(s=>s.deposits||[])||[];
  // On review holds the forecast is unavailable but the selected checking
  // account's server-verified payroll report is still usable as evidence.
  const {daily,dayCounts}=!h || rows.every(d=>!d.id)?payByDate(rows.filter(d=>d.date && !d.pending &&
    Number.isSafeInteger(d.amountCents) && d.amountCents>0 && (!c.bank.payday.through || d.date<=c.bank.payday.through))):h;
  const last=[...daily.keys()].sort().at(-1);
  if(!last)return {...answer,text:'I haven’t identified posted payroll yet. Check the deposit labels in Transactions.'};
  const count=dayCounts.get(last);
  return {...answer,text:'The latest payroll I could identify posted on '+day(last)+' for '+usd(daily.get(last))+
    (count>1?' across '+count+' posted payroll deposits':'')+'. Check the deposits to see whether they’re the ones you expected.'};
}

// Resolve a request for posted pay before any future-date, trial amount or
// outlook parser sees its numbers. Use the same reconciled daily totals as
// the forecast. A partial history must never masquerade as a complete month.
function postedIncome(q,c,prior) {
  const follow=(prior.postedPay || prior.historyMonth) && /^(?:and|what about|how about|now) (?:(?:this|last|previous) month|(?:last|past) \d+ days?|[a-z]+(?: \d{4})?)$/.test(q);
  const payroll=/\b(?:pay\s?checks?|payday|payroll|income|take home|brought home|bring home|earn(?:ed)?|wages?|salary|got paid|get paid|paid me|was i paid|were we paid|(?:i|we) (?:make|made)|(?:my|our|last|recent) pay|(?:last|previous|latest|most recent) check)\b/.test(q);
  if(!follow && !payroll || /\b(?:spend|spent|spending|bill\w*|payments?|owe|buy|purchase|afford|save|savings|rent|mortgage|budget|balance|left|paid for|pending|if|next|expect\w*|project\w*|estimate\w*|predict\w*|forecast\w*|would|will|might|assume|typical|average|usually|optimistic|conservative|gross|saved|on file|compare\w*)\b/.test(q))return;
  const latest=/\b(?:last|previous|most recent|latest) (?:pay\s?check|check|payday|payroll|pay)\b|\bwhen (?:was i|were we|did (?:i|we) get) paid\b/.test(q);
  const trailing=/\b(?:last|past|previous|prior|trailing) (\d+) days?\b/.exec(q);
  const relative=/\b(this|last|previous) month\b/.exec(q);
  const named=periods(q);
  const today=/\b(?:today|yesterday)\b/.exec(q);
  if(!latest && !trailing && !relative && !today && !named.length)return;
  const retrospective=/\b(?:did|was|were|earned|made|received|paid|posted|deposited|so far|actual|total|already|history)\b/.test(q);
  if(!follow && !latest && !retrospective && !trailing && !relative)return;
  if(/\b(?:what|how much) (?:can|should|could|do) (?:i|we) (?:make|earn|expect)\b/.test(q))return;
  const h=postedPayHistory(c);
  if(!h)return;
  const answer={...payrollLink,context:{postedPay:true},next:['month','monthlyPay','spend']};
  if(h.pending)return pending();
  const clarify={...answer,text:'Which one period should I total? Try this month, last month or the past 30 days.'};
  if([latest,trailing,relative,today,...named].filter(Boolean).length>1 ||
      /\d/.test(q.replace(trailing?.[0]||'','').replace(named[0]?.year||'','')))return clarify;
  let start=h.start, end=h.end;
  if(latest)return lastPayroll(c,h);
  if(today) {
    start=end=today[0]==='today'?h.end:shift(h.end,-1);
  } else if(trailing) {
    const days=Number(trailing[1]);
    if(days<1 || days>PAY_HISTORY_DAYS)return {...answer,text:'I can check up to '+PAY_HISTORY_DAYS+' days of posted payroll. Which shorter period should I total?'};
    start=shift(h.end,1-days);
  } else {
    const current=h.end.slice(0,7)+'-01';
    if(relative)start=relative[1]==='this'?current:addMonths(current,-1);
    else {
      const {number,year}=named[0];
      const y=year || Number(current.slice(0,4))-Number(number>current.slice(5,7));
      start=y+'-'+number+'-01';
    }
    if(start>current)return clarify;
    if(start<current)end=shift(addMonths(start,1),-1);
  }
  if(end<h.start)return {...answer,text:'The checking history I can use starts '+day(h.start)+'. I can’t verify that earlier period.'};
  const partial=start<h.start;
  if(partial)start=h.start;
  let total=0,count=0;
  for(const [date,cents] of h.daily)if(date>=start && date<=end){
    total+=cents;
    count+=h.dayCounts.get(date);
  }
  const window=start===end?'on '+day(start):'from '+day(start)+' through '+day(end);
  const checks=count+' posted payroll '+(count===1?'deposit':'deposits');
  const summary=count?'I found '+usd(total)+' across '+checks+' in checking '+window+'.':
    'I couldn’t identify posted payroll in checking '+window+'. Check the deposit labels in Transactions.';
  return {...answer,text:summary,note:partial?'Only part of that period is available. This includes the dates shown.':
    'Posted take-home pay only. Deposits on the same date are combined.'};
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
  if(absentPay(raw))return;
  const posted=postedIncome(q,c,prior);
  if(posted)return posted;
  if(/\b(?:spend|spent|afford|purchase|buy|overdraft|save|savings|bills? due|late|delayed|gross|annual|yearly|withdraw|transfers?|payments?|owe|last month|last paycheck|saved|on file|this month|next week|pending)\b/.test(q))return;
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
  if(!monthlyAsk && !singleCheck.test(q) && /\b(?:usually|normally|typically)\b/.test(q) &&
     /\b(?:earn|bring home|take home|make|get paid)\b/.test(q))return perPayday(c,q,detail);
  if(!monthlyAsk && singleCheck.test(q)){
    if(requested || withHistory || (!payBasis(c) && !prior.amount && !prior.testPay && /\b(?:how much|expect|estimate|project|what will)\b/.test(q)))return perPayday(c,q,detail);
    return;
  }
  const futureReply=prior.postedPay && monthlyAsk && /^(?:and|what about|how about|now) (?:the )?next (?:month|\d+ days?)$/.test(q);
  if(!futureReply && !asksAboutIncome && !(requested && /\b(?:scenarios?|forecasts?|next month|estimates?)\b/.test(q)))return;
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
