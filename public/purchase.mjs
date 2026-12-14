import {parsePurchaseDate} from './purchase-date.mjs';
import {initialPay,forecastScenario} from './forecast.mjs';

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
  if(!amounts || amounts.length!==1 || /[-−%/]|\d(?:[a-z]|\s*(?:thousand|million|hundred|k\b|m\b))|\b(?:daily|weekly|monthly|per|each|every|cents?)\b/i.test(s)) return null;
  const amount=amounts[0].replace(/[.,]$/,'');
  if(!/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d\d?)?$/.test(amount)) return null;
  const [whole,fraction='']=amount.replaceAll(',','').split('.');
  const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return Number.isSafeInteger(n) && n>0 && n<=1e11 ? n : null;
}

// Labels are only used in a reply. They never enter the calculations.
function itemLabel(text) {
  const label=(text.match(/\$[\d,.]+\s+([\p{L}][\p{L} -]{0,45})/u)?.[1] ||
    text.match(/\b(?:buy|buying|afford|get|purchase)\s+(?:a |an |the )?([\p{L}][\p{L} -]{0,45}?)\s+for\s+\$/iu)?.[1])?.split(/\b(?:on|in|for|by|if|this|next|at|instead|and|tomorrow|with|before|after)\b/i)[0]?.trim();
  if(!label || /\b(?:paycheck|pay|deposit|was|is|from|would|more|extra|or|less|but|dollars)\b/i.test(label))return '';
  return label.replace(/\bfishtank\b/i,'fish tank');
}
function request(text,context,view='forecast',cta='Open forecast'){
  return {text,context,view,cta,next:[]};
}

// Check the low after the proposed purchase separately from a cash gap
// it couldn't have caused. The chart and the chat use the same daily math.
function project(p,context) {
  const f=p.forecast,{amount,date,item,testPay}=context;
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
  const options={scenario,purchaseCents:amount,purchaseDate:date};
  const {result:{series}}=forecastScenario(f,deposit,options);
  const target=series[index];
  const following=series.slice(index+1).find(d=>d.payCents);
  // Cover at least the days up to the next deposit, or a clearly stated
  // window if the plan has no further income. Don't invent another check.
  const boundary=following?.date || (p.paycheck?.followingDate>date?p.paycheck.followingDate:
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
  const button={view:'forecast',cta:'See this forecast',projection:{amount,date,scenario,testPay},context:ctx};
  const notes=earlier?' Checking could dip below your cushion on '+day(earlier.date)+', even before the purchase.':'';
  if(missing) {
    const question='How much do you expect to take home on '+day(f.nextPayday)+'?';
    const need=gap>0?'Without another deposit, we’d need '+usd(gap)+' more to cover it, bills, essentials and your cushion through '+day(through)+'.':
      'Even with no deposits, the projection stays '+usd(-gap)+' above your cushion from then through '+day(through)+'.';
    const intro=context.repeated?'I’m still looking at the '+label+' on '+day(date)+'.':title+', the missing piece is your next check.';
    return {...button,text:intro+' '+question+(context.repeated?' A rough estimate works.':gap<=0 && earlier?notes:' '+need),editPay:true,next:['noPay']};
  }
  const basis=beforePay.length?
    (scenario==='stress'?'With the first check late and smaller, I’m counting ':scenario==='missed'?'Skipping the next check, I’m counting ':testPay?'I tested ':'I’m counting ')+usd(income)+
    (beforePay.length===1?' on '+day(beforePay[0].date)+' only.':' in estimated deposits through '+day(through)+'.'):
    'I’m counting no deposits through '+day(through)+'.';
  const result=over?'that’s '+usd(amount-p.safeToSpendCents)+' over your funded allowance through '+day(p.periodEnd)+'.':gap>0?
    (gap>amount?'the plan already has a gap. With the purchase, checking could fall '+usd(gap)+' below your cushion on '+day(low.date)+'.':
      'I’d wait. Checking could dip '+usd(gap)+' below your cushion on '+day(low.date)+'.'):
    (earlier?'it could fit once we cover the earlier gap.':'you’d still have your cushion after bills and essentials.')+
      ' Your lowest balance from then through '+day(through)+' would be '+usd(low.lowCents)+'.';
  const timing=target.payCents?' I put the purchase before that day’s deposit.':'';
  const bills=p.actions?.some(a=>a.decision==='verify')?' Some bills are still estimates.':'';
  const caveat=boundary>last?' That’s the end of my forecast.':'';
  return {...button,text:title+', '+result+' '+basis+timing+notes+bills+caveat,editPay:!!testPay,
    parts:[['Lowest balance · '+day(low.date),low.lowCents],['Cushion',f.cushionCents]],
    next:hasPay?[scenario==='expected'?'late':'onTime','noPay','math']:['math']};
}

// A dated what-if stays in this conversation. Nothing here writes to the
// household, changes the funded allowance or authorizes a payment.
export function datedPurchase(raw,p,prior={},intent='') {
  const f=p.forecast,today=f?.days?.[0]?.date;
  if(!today)return null;
  const q=raw.toLowerCase();
  const buying=/\b(?:spend|buy|buying|purchase|afford|splurge|costs?|get myself|pick up|swing (?:it|this|that|a|an)|can (?:i|we) (?:get|grab|order)|thinking (?:about|of) (?:buying|getting|a|an))\b/.test(q);
  const follow=prior.amount || prior.date || prior.month;
  const timing=prior.date && prior.amount;
  const noIncome=/\b(?:without (?:any )?(?:pay|income|deposits?)|no (?:pay|income|deposits?))\b/.test(q);
  const missingCheck=/\b(?:miss(?:ed)?|no paycheck|never (?:comes|arrives|hits)|doesn['’]?t (?:come|arrive|hit))\b/.test(q) || intent==='missed';
  const wantsMath=/\b(?:show (?:the )?math|break (?:it|that) down|left(?: over)?|remaining|after that)\b/.test(q) || intent==='breakdown';
  const timingQuery=noIncome || missingCheck || wantsMath || intent==='late' ||
    /\b(?:what if|what about|how about|instead|on time|late|smaller|delayed)\b/.test(q);
  const paid=/\b(?:i spent|did i spend|have i spent|i paid|did i pay|have i paid)\b/.test(q);
  if(paid || (!buying && !follow && intent!=='purchase'))return null;
  const parsed=parsePurchaseDate(raw,today,prior.month||(!prior.awaitingPay || /(?:st|nd|rd|th)\b/i.test(raw)?prior.date?.slice(0,7):undefined));
  const normalized=parsed?.text??raw;
  const hasNumber=/\d/.test(normalized);
  const n=purchaseAmount(normalized.replace(/take-home/ig,'take home'));
  if(!n && /\b(how much|what) (?:can|could|do|should) (?:i|we) (?:afford|spend)\b/.test(q) &&
     (!parsed || parsed.date===today || parsed.month===today.slice(0,7)))return null;
  const explicitPay=/\b(?:my pay|our pay|pay is|paycheck|take[ -]home|deposit|net pay|my check|get paid|i make|payroll)\b/.test(q);
  const payInput=timing && !buying && n && !/\b(?:bill|rent|mortgage|posted|did|spent)\b/.test(q) &&
    (explicitPay || prior.awaitingPay && !/\b(instead|what about|how about)\b/.test(q) &&
      (/^(?:about |around |roughly |maybe |approximately |probably |i think )?\$?\s*[\d,.]+[.!?]?$/i.test(normalized.trim()) ||
       /\b(expect|check|net|paid|make)\b/.test(q)));
  if(payInput && !parsed?.error && (!parsed || parsed.date===f.nextPayday) && !p.paycheckHold && !initialPay(p,f).early)
    return project(p,{...prior,testPay:n,scenario:'expected'});
  if(payInput && parsed)
    return request('The next payday in your plan is '+day(f.nextPayday)+'. Let’s check the date before testing that deposit.',prior,'payday','Check payday');
  const continuation=!!follow && !buying &&
    (parsed || timingQuery || /^\$[\d,.]+[?!.]?$/.test(q)) &&
    !/\b(?:bills?|rent|mortgage|transactions|spent|paid|subscriptions|dining|gas|groceries)\b/.test(q);
  if(!buying && !continuation && intent!=='purchase')return null;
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
    return request(parsed.error,{amount,month,item:itemLabel(raw)||prior.item});
  }
  const newQuestion=buying && !/\b(it|that|instead|still|meant|actually|what if|how about|what about)\b/.test(q);
  if(!parsed && newQuestion && hasNumber)return null;
  if(parsed?.date===today && n && /\b(?:today|tonight)\b/.test(q))return null;

  if(hasNumber && !n)
    return request('Which single price should I use for this purchase?',{date:parsed?.date||prior.date,month:parsed?.month||prior.month});
  const amount=n && /\b(?:another|more|extra)\b/.test(q) && prior.amount && !newQuestion?prior.amount+n:n || prior.amount;
  if(amount>1e11)return request('That price is outside the range I can test. What amount should I use?',{date:parsed?.date||prior.date});
  const item=itemLabel(normalized) || (!newQuestion || prior.amount===amount?prior.item:'');
  const date=parsed?.date || (parsed?.month && !prior.date?.startsWith(parsed.month)?null:prior.date);
  const selected=parsed?.month || prior.month;
  if(!amount) {
    if(!date && !selected)return null;
    return request('What price should I use for '+(date?day(date):month(selected))+'?',{date,month:selected,item});
  }
  if(!date && selected) {
    if(selected>f.days.at(-1).date.slice(0,7))
      return request('My forecast runs through '+day(f.days.at(-1).date)+'. What earlier date should I check?',{amount,item});
    return request('Which day in '+month(selected)+' are you thinking for the '+usd(amount)+' '+(item||'purchase')+'? Payday timing can change the answer.',{amount,item,month:selected});
  }
  if(!date)return null;
  if(timing && wantsMath && !parsed && !hasNumber && !noIncome && !missingCheck && !/\b(?:late|smaller|delayed)\b/.test(q)) {
    const priorResult=project(p,prior);
    if(!priorResult.projection)return priorResult;
    const pay=prior.testPay?{amountCents:prior.testPay,cadence:'once'}:initialPay(p,f);
    const {result}=forecastScenario(f,pay,{scenario:prior.scenario,purchaseCents:amount,purchaseDate:date});
    const rows=result.series.filter(d=>d.date<=date);
    const sum=k=>rows.reduce((s,d)=>s+d[k],0);
    return {...priorResult,text:'After the '+usd(amount)+' purchase, I’d expect '+usd(rows.at(-1).closingCents)+' in checking at the end of '+day(date)+'.'+
      (prior.awaitingPay?' I still need a take-home estimate, so this leaves out future deposits.':''),
      parts:[['Starting cash',f.openingCents],['Estimated deposits',sum('payCents')],['Bills',-sum('billsCents')],['Essentials',-sum('essentialsCents')],['Purchase',-amount],['Projected close',rows.at(-1).closingCents]]};
  }
  const scenario=noIncome?'none':missingCheck?'missed':
    /\b(late|smaller|delayed)\b/.test(q) || intent==='late'?'stress':/\bon time\b/.test(q)?'expected':
    !newQuestion&&prior.scenario||'expected';
  return project(p,{amount,date,item,scenario,testPay:newQuestion && (amount!==prior.amount || item!==prior.item)?undefined:prior.testPay,
    repeated:prior.date===date && prior.amount===amount && prior.awaitingPay});
}
