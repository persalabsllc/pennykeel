import {parsePurchaseDate} from './purchase-date.mjs';
import {initialPay,forecastScenario,purchaseCalendar} from './forecast.mjs';

const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=value=>money.format(value/100);
const dateLabel=(iso,options)=>new Date(iso+'T12:00Z').toLocaleDateString('en-US',{timeZone:'UTC',...options});
const day=iso=>dateLabel(iso,{month:'short',day:'numeric'});
const month=iso=>dateLabel(iso+'-01',{month:'long'});
const add=(d,n)=>new Date(Date.parse(d)+86400000*n).toISOString().slice(0,10);
const endOfMonth=d=>new Date(Date.UTC(+d.slice(0,4),+d.slice(5,7),0)).toISOString().slice(0,10);

// Parse one unambiguous amount. Never guess at ranges, grouping, percentages,
// dates, recurring purchases, or unsupported abbreviations such as "$5k".
export function purchaseAmount(s) {
  const amounts=s.match(/[0-9,.]*\d[\d,.]*/g);
  if(!amounts || amounts.length!==1 || /[-−%/]|\d(?:[a-z]|\s*(?:thousand|million|hundred|k\b|m\b))|\b(?:daily|weekly|monthly|per|each|every|cents?|a (?:day|week|month|year)|annually|yearly|biweekly|twice|recurring)\b/i.test(s)) return null;
  const amount=amounts[0].replace(/[.,]$/,'');
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d?)?$/.test(amount)) return null;
  const [whole,fraction='']=amount.replaceAll(',','').split('.');
  const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return Number.isSafeInteger(n) && n>0 && n<=1e11 ? n : null;
}

// Labels are only used in a reply. They never enter the calculations.
function itemLabel(text) {
  const label=(text.match(/\b(?:buy|buying|afford|get|purchase)\s+(?:a |an |the )?([\p{L}][\p{L} -]{0,45}?)\s+for\s+\$/iu)?.[1] ||
    text.match(/\$[\d,.]+\s+(?:(?:on|for)\s+)?(?:(?:a|an|the)\s+)?([\p{L}][\p{L} -]{0,45})/iu)?.[1])?.split(/\b(?:on|in|for|by|if|this|next|at|instead|and|tomorrow|with|before|after)\b/i)[0]?.trim();
  if(!label || /\b(?:paycheck|pay|deposit|was|is|from|would|more|extra|or|less|but|dollars)\b/i.test(label))return '';
  return label.replace(/\bfishtank\b/i,'fish tank');
}
function request(text,context,view='forecast',cta='Open forecast'){
  return {text,context,view,cta,next:[]};
}

const incomeWords=/\b(?:income|my pay|our pay|pay is|pay ?checks?|take[ -]home|deposits?|net pay|(?:my|next|expected) checks?|get paid|i make|payroll|salary|commission|coming in|comes in|earnings|bring home|i(?:’|'| wi)ll receive)\b/i;
const enteredPay=/\b(?:input(?:ted)?|entered|put in|typed|filled in|already (?:told|gave|added|saved|provided|did|put))\b/i;
const periodTotal=/\b(?:by|through|before|between|deposits|paychecks|total|combined|altogether|in all)\b/i;
const bankCredit=/\b(?:posted|pending|cleared|received|got paid|already (?:paid|in checking)|was paid|deposited|in my account|hit|landed|arrived)\b/i;
const validAmount=n=>Number.isSafeInteger(n) && n>0 && n<=1e11;
export const oneCheck=(prior,f)=>prior?.testPayday && prior.testPayday===f.nextPayday && !prior.testPayDate && validAmount(prior.testPay)
  ? {testPay:prior.testPay,testPayday:prior.testPayday} : {};

// The same negation must have the same meaning in a purchase, a cash outlook
// and a direct payroll question. A skipped check can differ from zero income
// when the calendar contains several deposits.
export function absentPay(raw) {
  const q=raw.toLowerCase().replace(/[’']/g,'').replace(/\s+/g,' ');
  if(/\b(?:without (?:any )?(?:pay|income|deposits?|pay ?checks)|(?:no|zero) (?:pay|income|deposits?|pay ?checks)|no money coming in)\b/.test(q))return 'none';
  if(/\b(?:(?:dont|do not|wont|will not|never) (?:get|receive|see)|without|no|skip|miss) (?:(?:that|this|the|a|an|our|my|next|first|payroll|direct) )*(?:pay ?check|payday|check|deposit|pay)\b/.test(q))return 'missed';
  const pay=/\b(?:paychecks?|pay ?day|payroll|deposit|income|pay|paid|check)\b/.test(q);
  if(/\b(?:no paycheck|never (?:comes|arrives|hits)|(?:doesnt|does not|wont|will not) (?:come|arrive|hit|post|land|show up)|(?:dont|do not|wont|will not|never) get paid)\b/.test(q) ||
      pay && (/\b(?:miss(?:ed|ing)?|skip(?:ped)?|falls through|doesnt happen|does not happen|never happens)\b/.test(q) ||
        /\b(?:is|of|paid|receive|get|be|was) (?:only )?(?:zero\b|\$?0(?:\.00?)?(?![\d.,]))/.test(q)))return 'missed';
  return null;
}

export const priceEdit=/\b(?:actually|i meant|make that|change (?:it|that) to|add|tip|cheaper|less)\b/i;
export function revisedPrice(text,cents,previous) {
  if(!previous || !cents)return cents;
  if(/\b(?:another|more|extra|add|plus|tip)\b/i.test(text))return previous+cents;
  if(/\b(?:less|cheaper|subtract)\b/i.test(text))return previous-cents;
  return cents;
}

// A difference is only meaningful against a known single check. Never
// substitute the size of a raise or reduction for an entire paycheck.
export function trialAmount(text,plan,prior) {
  const cents=purchaseAmount(text.replace(/take-home/ig,'take home'));
  const less=/\b(?:less|lower|smaller|reduced by|drops by|cut by)\b/i.test(text);
  const more=/\b(?:more|higher|larger|extra|increased by|goes up by)\b/i.test(text);
  if(!less&&!more)return cents;
  const pay=plan.paycheck;
  const base=oneCheck(prior,plan.forecast).testPay || (pay?.date===plan.forecast.nextPayday && pay?.incomeCents);
  if(!cents || less===more || !validAmount(base) || prior?.testPayDate ||
      /\b(?:than(?! expected\b)|by the|total|combined|deposits|at least|at most)\b/i.test(text))return null;
  const adjusted=base+(less?-cents:cents);
  return validAmount(adjusted)?adjusted:null;
}

// Resolve the payday before the purchase parser can move an existing purchase.
// Only the server's checked projection can identify a saved paycheck. An older
// receipt or the user's raw Income form can still exist while a check is held.
export function paycheckMention(raw,{plan:p,state},prior={}) {
  const f=p.forecast, date=f.nextPayday;
  if(!date || !f.days?.length || absentPay(raw) || /\b(?:buy|spend|afford|purchase|costs?|rent|mortgage|bills?|gas|groceries|late|miss(?:ed)?|delayed|without|paycheck to paycheck|save|saving|savings|goal|put aside|put away|set aside|overdraft|overdrawn)\b/i.test(raw))return;
  const entered=enteredPay.test(raw);
  const pending=prior.awaitingPay;
  const pay=incomeWords.test(raw) || /\b(?:payday|pay day|expected pay|next check)\b/i.test(raw);
  const expecting=/\b(?:expect|expecting|should get|will get)\b/i.test(raw);
  const correcting=oneCheck(prior,f).testPay && !prior.amount && !prior.outlook &&
    /^(?:(?:actually|i meant|make that|instead|about|around|roughly)[, ]+)*\$?[\d,.]+(?: (?:instead|more|less))?[!?]?$/i.test(raw);
  const amountReply=correcting || pending && /^(?:(?:about|around|roughly)\s+)?\$?[\d,.]+[!?]?$/i.test(raw);
  if(!pay && !expecting && !amountReply && !(entered && pending))return;
  if(bankCredit.test(raw) && pay && prior.amount)
    return request('Let’s check whether that money is already in checking before counting it again.',prior,'payday','Check deposits');
  if(bankCredit.test(raw) || /\b(?:post|report|compare|spent|balance|historical|last)\b/i.test(raw))return;
  const parsed=parsePurchaseDate(raw.replace(/\bnext payday\b/i,'next check'),f.days[0].date,amountReply?undefined:date.slice(0,7));
  const text=parsed?.text??raw;
  const numbered=/\d/.test(text);
  // Dated purchase and outlook replies each have their own total-income tests.
  if(numbered && (prior.outlook || prior.amount && (prior.date || prior.month)))return;
  const lookup=pay && /\b(?:how much|what(?:’s|'s| is) (?:my|our) next)\b/i.test(raw);
  if(!entered && !parsed && !amountReply && !lookup && !(pay && (numbered || /\b(?:saved|on file)\b/i.test(raw))))return;
  const basis=initialPay(p,f);
  if(basis.early || p.paycheckHold)
    return request(p.paycheckHold || 'Let’s check recent deposits first so we don’t count pay twice.',prior,'payday','Check deposits');
  const when=day(date);
  const review=(message,context=prior)=>({...request(message,context,'payday','Review payday'),editPay:true});
  if(date!==p.periodEnd || date!==state.profile?.nextPayday || parsed?.error || parsed?.month || parsed?.date && parsed.date!==date)
    return review('Your next payday is set for '+when+'. Review the date and take-home amount in Income.');
  if(numbered) {
    if(periodTotal.test(raw))return request('A total across deposits can include several checks. I can test that total with a dated purchase or in your outlook.',prior);
    const cents=trialAmount(text,p,prior);
    if(!cents || /\b(?:gross|before tax|did|already paid|taxes|per|yearly|annual)\b/i.test(raw) || !f.days.some(d=>d.date===date))
      return review('I can test one take-home amount for '+when+'. Please leave out taxes and money already in checking.');
    const context={testPay:cents,testPayday:date,...(prior.amount?{amount:prior.amount}:{})};
    return {...request('I’ll test '+usd(cents)+' once on '+when+' in this chat. This doesn’t change your saved plan or today’s spending limit.',context,'payday','Review payday'),
      editPay:true};
  }
  const trial=oneCheck(prior,f);
  const active=trial.testPay?' This chat is testing '+usd(trial.testPay)+' once for that date.':'';
  if(basis.manual && validAmount(basis.amountCents))
    return request('Your saved take-home estimate is '+usd(basis.amountCents)+' on '+when+'.'+active+' It stays out of today’s spending limit.',prior,'payday','Review paycheck');
  if(state.coach?.income || p.paycheck?.source==='manual')
    return review('I see an income entry, but I can’t include it in this forecast yet. Review the date and amount in Income.');
  if(validAmount(basis.amountCents))
    return review('I’m estimating '+usd(basis.amountCents)+' for '+when+' from posted pay. You can set your own estimate in Income.'+active);
  const purchase=prior.amount && prior.date?' I’m still checking the '+usd(prior.amount)+' '+(prior.item||'purchase')+' on '+day(prior.date)+'.':'';
  return review('I have '+when+' saved as your payday, but no take-home amount is saved for that date.'+active+purchase+
    (active?' You can save the estimate in Income.':' Review it in Income or tell me the amount to test here.'),{...prior,awaitingPay:!trial.testPay});
}

// Check the low after the proposed purchase separately from a cash gap
// it couldn't have caused. The chart and the chat use the same daily math.
export function project(p,context) {
  const f=p.forecast,{amount,date,item,testPay,testPayDate}=context;
  const index=f.days.findIndex(d=>d.date===date);
  const last=f.days.at(-1).date;
  if(index<0)return request('My forecast runs through '+day(last)+'. Which date in that window should I check?',{amount,item});
  const pay=initialPay(p,f);
  if(pay.early || p.paycheckHold)
    return request('Before I test '+usd(amount)+' on '+day(date)+', let’s check your pay. '+(p.paycheckHold||'That deposit may already be in checking.'),context,'payday','Check payday');
  const scenario=context.scenario||'expected';
  const deposit=testPay?{amountCents:testPay,cadence:'once'}:pay;
  const label=usd(amount)+' '+(item||'purchase');
  const title='For the '+label+' on '+day(date);
  const options={scenario,purchaseCents:amount,purchaseDate:date,testPayDate};
  const calendar=purchaseCalendar(p,f);
  const {result:{series}}=forecastScenario(calendar,deposit,options);
  const target=series[index];
  const following=series.slice(index+1).find(d=>d.payCents);
  // Cover at least the days up to the next deposit, or a clearly stated
  // window if the plan has no further income. Don't invent another check.
  const boundary=!testPayDate && following?.date || (!testPayDate && p.paycheck?.followingDate>date?p.paycheck.followingDate:
    [endOfMonth(date),add(date,14)].sort().at(-1));
  const through=boundary>last?last:boundary;
  const window=series.slice(index).filter(d=>d.date<=through);
  const low=window.reduce((a,b)=>a.lowCents<=b.lowCents?a:b);
  const earlier=series.slice(0,index).find(d=>d.lowCents<f.cushionCents);
  const gap=f.cushionCents-low.lowCents;
  const beforePay=series.filter(d=>d.date<=through && d.payCents>0);
  const income=beforePay.reduce((sum,d)=>sum+d.payCents,0);
  const hasPay=deposit.amountCents>0;
  const over=date<=p.periodEnd && amount>p.safeToSpendCents;
  const missing=!over && !hasPay && !['none','missed'].includes(scenario) && f.nextPayday<=through;
  const ctx={...context,scenario,awaitingPay:missing};
  const button={view:'forecast',cta:'See this forecast',projection:{amount,date,scenario,testPay,testPayDate},context:ctx,
    ...(calendar.goalReserveCents?{note:'Balances exclude '+usd(calendar.goalReserveCents)+' protected for savings goals.'}:{})};
  const notes=earlier?' Checking could dip below your cushion on '+day(earlier.date)+', even before the purchase.':'';
  if(missing) {
    const question='Your payday is saved, but the amount is missing. How much do you expect to take home on '+day(f.nextPayday)+'?';
    const intro=context.repeated?'I’m still looking at the '+label+' on '+day(date)+'.':'Let’s check the '+label+' for '+day(date)+'.';
    const prompt=context.repeated?' A rough estimate works.':date>f.nextPayday?' You can also give me the total deposits you expect by '+day(date)+'.':'';
    return {...button,text:intro+' '+question+prompt,editPay:true,next:['noPay']};
  }
  // A total "by" a date doesn't tell us when each paycheck clears. Compare
  // the end balances separately from the low before that money arrives.
  if(testPayDate && scenario==='expected') {
    const end=window.at(-1), margin=end.closingCents-f.cushionCents;
    const assumed='I’m counting '+usd(testPay)+' in total deposits by '+day(testPayDate)+'.';
    const reason=margin<0?'By '+day(through)+', you’d be '+usd(-margin)+' below your cushion after bills and essentials.':
      'You’d finish '+day(through)+' '+(margin?usd(margin)+' above':'right at')+' your cushion after bills and essentials.';
    const timingRisk=earlier || gap>0;
    const verdict=over || margin<0 || testPayDate>date && timingRisk?'I’d wait on the '+label+'.':
      timingRisk?'The '+label+' could work once the deposits clear.':'The '+label+' fits this estimate.';
    const caution=over?' It’s over your current spending limit through '+day(p.periodEnd)+'.':
      margin<0 && -margin>amount?' Even without the '+(item||'purchase')+', that gap would be '+usd(-margin-amount)+'.':
      timingRisk?' The exact deposit dates matter because bills can hit first.':'';
    return {...button,text:verdict+' '+assumed+' '+reason+caution,
      parts:[['Purchase · '+day(date),-amount],['Checking · '+day(date)+' close',target.closingCents],['Cushion',f.cushionCents]],
      next:['math','late','noPay']};
  }
  // The following payday marks the end of a check's budget window. A later
  // purchase can look short simply because no amount is known for that day.
  const nextCheck=p.paycheck?.followingDate;
  const limited=hasPay && !testPayDate && deposit.cadence==='once' && ['expected','stress'].includes(scenario) &&
    (nextCheck?date>=nextCheck:date>f.nextPayday);
  ctx.awaitingTotal=limited && gap>0;
  const later=limited? (nextCheck?' I don’t have an amount for '+day(nextCheck)+' or later checks.':' Later checks are left out.')+
    (ctx.awaitingTotal?' To test more income, tell me the total deposits you expect by '+day(date)+', including the '+day(f.nextPayday)+' check.':''):'';
  const basis=beforePay.length?
    (scenario==='stress'?'With the first check late and smaller, I’m counting ':scenario==='missed'?'Skipping the next check, I’m counting ':
      testPay?'Using your chat estimate, I tested ':pay.manual?'I’m counting your saved estimate of ':'I’m counting ')+usd(income)+
    (beforePay.length===1?' on '+day(beforePay[0].date)+' only.':' in estimated deposits through '+day(through)+'.'):
    'I’m counting no deposits through '+day(through)+'.';
  const result=over?'that’s '+usd(amount-p.safeToSpendCents)+' over your funded allowance through '+day(p.periodEnd)+'.':gap>0?
    (limited?'with just one estimated check, you could be '+usd(gap)+' below your cushion on '+day(low.date)+'.':
      gap>amount?'the plan already has a gap. With the purchase, checking could fall '+usd(gap)+' below your cushion on '+day(low.date)+'.':
      'I’d wait. Checking could dip '+usd(gap)+' below your cushion on '+day(low.date)+'.'):
    (earlier?'it could fit once we cover the earlier gap.':'you’d still have your cushion after bills and essentials.')+
      ' Your lowest balance from then through '+day(through)+' would be '+usd(low.lowCents)+'.';
  const timing=target.payCents?' I put the purchase before that day’s deposit.':'';
  const bills=p.actions?.some(a=>a.decision==='verify')?' Some bills are still estimates.':'';
  const caveat=boundary>last?' That’s the end of my forecast.':'';
  return {...button,text:title+', '+result+' '+basis+later+timing+notes+bills+caveat,editPay:!!testPay && !testPayDate,
    parts:[['Lowest balance · '+day(low.date),low.lowCents],['Cushion',f.cushionCents]],
    next:hasPay?[scenario==='expected'?'late':'onTime','noPay','math']:['math']};
}

// A dated what-if stays in this conversation. Nothing here writes to the
// household, changes the funded allowance or authorizes a payment.
export function datedPurchase(raw,p,prior={},intent='') {
  const f=p.forecast,today=f?.days?.[0]?.date;
  if(!today)return null;
  const q=raw.toLowerCase();
  const buying=/\b(?:spend|buy|buying|purchase|afford|splurge|costs?|get myself|pick up|swing (?:it|this|that|a|an)|can (?:i|we) (?:get|grab|order)|thinking (?:about|of) (?:buying|getting|a|an))\b/.test(q) ||
    /\benough for (?:an? )?\$?\d/.test(q);
  const follow=prior.amount || prior.date || prior.month;
  const timing=prior.date && prior.amount;
  const absence=absentPay(q);
  const noIncome=absence==='none';
  const missingCheck=absence==='missed' || intent==='missed';
  const wantsMath=/\b(?:show (?:the )?math|break (?:it|that) down|left(?: over)?|remaining|after that)\b/.test(q) || intent==='breakdown';
  const timingQuery=noIncome || missingCheck || wantsMath || intent==='late' ||
    /\b(?:what if|what about|how about|instead|on time|late|smaller|delayed)\b/.test(q);
  const paid=/\b(?:i spent|did i spend|have i spent|i paid|did i pay|have i paid)\b/.test(q);
  const priceHint=['purchase','purchase_amount','purchase_date'].includes(intent);
  if(paid || (!buying && !follow && !priceHint))return null;
  // “My paycheck on the 15th” refers to the pay month. “By the 15th”
  // can instead supply a total for the purchase month.
  const payDay=!buying && incomeWords.test(q) && !periodTotal.test(q);
  const pending=payDay?f.nextPayday?.slice(0,7):
    prior.month || (!prior.awaitingPay || /\d(?:st|nd|rd|th)\b/i.test(raw)?prior.date?.slice(0,7):undefined);
  const parsed=parsePurchaseDate(raw,today,pending);
  const normalized=parsed?.text??raw;
  const hasNumber=/\d/.test(normalized);
  let n=purchaseAmount(normalized.replace(/take-home/ig,'take home'));
  if(!n && /\b(how much(?: money)?|what) (?:can|could|do|should) (?:i|we) (?:afford|spend)\b/.test(q) &&
     (!parsed || parsed.date===today || parsed.month===today.slice(0,7)))return null;
  // Resolve what the number describes before applying a price or date edit.
  // An income date is independent of the purchase date, even when they match.
  const aboutPay=incomeWords.test(q) || /\b(?:i|we)(?:’re|'re|’m|'m)? expect(?:ing)?\b/.test(q) && !!parsed?.date;
  const sameItem=!!prior.item && q.includes(prior.item.toLowerCase());
  const expenseWords=/\b(?:price|costs?|cheaper|expensive|purchase|budget for|spend|buy)\b/.test(q) || sameItem || priceEdit.test(q) && hasNumber;
  const answerToPay=(prior.awaitingPay || prior.awaitingTotal) && !/\b(instead|what about|how about)\b/.test(q) &&
    (/^(?:(?:about|around|roughly|maybe|approximately|probably|i think|it[’']ll be|i should get)\s+)*\$?\s*[\d,.]+[.!?]?$/i.test(normalized.trim()) ||
      /\b(expect|check|net|paid|make)\b/.test(q) || enteredPay.test(q));
  const payInput=prior.amount && (prior.date || prior.month) && hasNumber && (!buying || /\b(?:with|if)\b/.test(q) && aboutPay) &&
    (aboutPay || !expenseWords && (intent==='income_estimate' || answerToPay));
  if(timing && hasNumber && !aboutPay && !expenseWords && /\b(?:have|balance|in checking|in the bank)\b/.test(q))
    return request('Is that how much you expect in new deposits, or your total checking balance? I only need new deposits for this estimate.',prior);
  if(payInput && !absence) {
    n=trialAmount(normalized,p,prior);
    if(bankCredit.test(q) || /\b(?:did|spent|gross|balance|in checking)\b/.test(q))
      return request('Let’s check whether that money is already in checking before counting it again.',prior,'payday','Check deposits');
    if(parsed?.error || parsed?.month || parsed?.date && !f.days.some(d=>d.date===parsed.date))
      return request('I’m keeping the price at '+usd(prior.amount)+'. What amount do you expect, and by which day within the forecast?',prior);
    if(!n || /\b(?:bill|rent|mortgage|down payment)\b/.test(q))
      return request('I’m keeping the price at '+usd(prior.amount)+'. How much new income do you expect in total, and by what date?',prior);
    const total=periodTotal.test(q) || prior.awaitingTotal && answerToPay && !aboutPay;
    const next=/\b(?:next (?:paycheck|check|payday)|pay on|on payday)\b/.test(q);
    const testPayDate=parsed?.date?
      (total || parsed.date!==f.nextPayday?parsed.date:undefined):
      next?undefined:prior.testPayDate || (total?prior.date:undefined);
    if(total && !testPayDate)
      return request('By what date do you expect that total? Include the amount and day together.',prior);
    const updated={...prior,testPay:n,testPayDate,testPayday:testPayDate?undefined:f.nextPayday,scenario:'expected'};
    if(!prior.date)return request('I’ll test '+usd(n)+' in deposits. Which day in '+month(prior.month)+' should I check for the '+usd(prior.amount)+' purchase?',updated);
    return project(p,updated);
  }
  const continuation=!!follow && !buying && (absence ||
    (parsed || timingQuery || expenseWords || /^\$[\d,.]+[?!.]?$/.test(q)) &&
    !/\b(?:bills?|rent|mortgage|transactions|spent|paid|subscriptions|dining|gas|groceries)\b/.test(q));
  if(!buying && !continuation && !priceHint)return null;
  if(!parsed && !prior.date && !prior.month) {
    if(buying && /\b(?:after|before|next|later|in a few|when i get paid|on payday|christmas|birthday|soon|weekend)\b/.test(q) && n)
      return request('What date should I check for that '+usd(n)+' purchase?',{amount:n,item:itemLabel(normalized)});
    return null;
  }
  if(parsed?.error){
    const price=raw.match(/\$[\d,.]+/g);
    const amount=price?.length===1?purchaseAmount(price[0]):prior.amount;
    const period=/\b(?:mid|early|late)[ -]+([a-z]+)/i.exec(raw);
    const month=period?parsePurchaseDate(period[1],today)?.month:undefined;
    return request(parsed.error,{...prior,amount,month:month||prior.month,item:itemLabel(raw)||prior.item});
  }
  const newQuestion=buying && !sameItem && !/\b(it|that|instead|still|meant|actually|what if|how about|what about)\b/.test(q);
  if(!parsed && newQuestion && hasNumber)return null;
  if(parsed?.date===today && n && /\b(?:today|tonight)\b/.test(q))return null;

  if(hasNumber && !n && !(absence && prior.amount && !buying))
    return request('Which single price should I use for this purchase?',{date:parsed?.date||prior.date,month:parsed?.month||prior.month});
  const amount=absence && !buying?prior.amount:n?revisedPrice(q,n,!newQuestion && prior.amount):prior.amount;
  if(amount>1e11 || amount<=0)return request('That price is outside the range I can test. What amount should I use?',{date:parsed?.date||prior.date});
  const item=itemLabel(normalized) || (!newQuestion || prior.amount===amount?prior.item:'');
  const keepEstimate=!newQuestion || amount===prior.amount && item===prior.item;
  const date=parsed?.date || (parsed?.month && (!keepEstimate || !prior.date?.startsWith(parsed.month))?null:prior.date);
  const selected=parsed?.month || prior.month;
  const trial=oneCheck(prior,f);
  if(!amount) {
    if(!date && !selected)return null;
    return request('What price should I use for '+(date?day(date):month(selected))+'?',{date,month:selected,item,...trial});
  }
  if(!date && selected) {
    if(selected>f.days.at(-1).date.slice(0,7))
      return request('My forecast runs through '+day(f.days.at(-1).date)+'. What earlier date should I check?',{amount,item});
    return request('Which day in '+month(selected)+' are you thinking for the '+usd(amount)+' '+(item||'purchase')+'?',{amount,item,month:selected,...trial});
  }
  if(!date)return null;
  if(timing && wantsMath && !parsed && !hasNumber && !noIncome && !missingCheck && !/\b(?:late|smaller|delayed)\b/.test(q)) {
    const priorResult=project(p,prior);
    if(!priorResult.projection)return priorResult;
    const pay=prior.testPay?{amountCents:prior.testPay,cadence:'once'}:initialPay(p,f);
    const calendar=purchaseCalendar(p,f);
    const {result}=forecastScenario(calendar,pay,{scenario:prior.scenario,purchaseCents:amount,purchaseDate:date,testPayDate:prior.testPayDate});
    const rows=result.series.filter(d=>d.date<=date);
    const sum=k=>rows.reduce((s,d)=>s+d[k],0);
    return {...priorResult,text:'After the '+usd(amount)+' purchase, I’d expect '+usd(rows.at(-1).closingCents)+' in checking at the end of '+day(date)+'.'+
      (prior.awaitingPay?' I still need a take-home estimate, so this leaves out future deposits.':''),
      parts:[['Starting cash',f.openingCents],['Estimated deposits',sum('payCents')],
        ...(calendar.goalReserveCents?[['Protected goals',-calendar.goalReserveCents]]:[]),
        ['Bills',-sum('billsCents')],['Essentials',-sum('essentialsCents')],['Purchase',-amount],['Projected close',rows.at(-1).closingCents]]};
  }
  const scenario=noIncome?'none':missingCheck?'missed':
    /\b(late|smaller|delayed)\b/.test(q) || intent==='late'?'stress':/\bon time\b/.test(q)?'expected':
    !newQuestion&&prior.scenario||'expected';
  const estimate=keepEstimate && prior.testPayDate?{testPay:prior.testPay,testPayDate:prior.testPayDate}:trial;
  return project(p,{amount,date,item,scenario,...estimate,
    repeated:prior.date===date && prior.amount===amount && prior.awaitingPay});
}
