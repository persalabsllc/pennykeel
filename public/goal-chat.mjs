import {parsePurchaseDate} from './purchase-date.mjs';
import {purchaseAmount} from './purchase.mjs';
import {addMonths,goalPace} from './saving.mjs';
import {roadmapData} from './roadmap.mjs';

const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=cents=>currency.format(cents/100);
const day=date=>new Date(date+'T12:00Z').toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const words='one two three four five six seven eight nine ten eleven twelve'.split(' ');
const duration=/\b(\d{1,3}|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[ -]+(months?|weeks?|years?|days?)\b/gi;
const vacation=/\b(vacation|trip|holiday|getaway|cruise|honeymoon)\b/i;
const saving=/\b(saving up|saving for|save up|save for|savings? goal|goal|set aside|put away|put aside|already saved|saved up)\b/i;
const cost=/\b(cost|price|target|budget|instead|goal is)\b/i;
const paid=/\b(payroll|paychecks?|deposits?|take.home|income|salary|commission|get paid|spent|paid|owe)\b/i;
const perCheck=/\b(?:(?:each|per|every|a|from each|from every|out of each|out of every) (?:pay ?day|pay ?check|check)|every time i get paid)\b/i;
const frequencies=[
  ['biweekly',/\b(?:bi[ -]?weekly|every (?:other week|two weeks|2 weeks|14 days))\b/i],
  ['semimonthly',/\b(?:semi[ -]?monthly|twice (?:a |each |per )?month)\b/i],
  ['weekly',/\b(?:weekly|every week|every (?:7|seven) days)\b/i],
  ['monthly',/\b(?:monthly|once a month|every month)\b/i]
];

// Count opportunities to save, never future income. A single manual amount
// and its following date alone do not establish a recurring pay schedule.
function paycheckPace(c,goal,pace,frequency,count) {
  const {forecast:f,paycheck:pay,paycheckHold}=c.plan;
  if(paycheckHold || f.incomeHold)return {text:'Review payday before planning a contribution from each check.'};
  const start=f.nextPayday;
  const pattern=pay?.source==='history' && f.pattern?.nextDate===start ? f.pattern:null;
  const schedule=frequency||pattern?.cadence;
  let checks=count;
  if(!checks && start && start>=f.days[0].date){
    const days=(Date.parse(goal.dueDate)-Date.parse(start))/86400000;
    if(days<=0)return {text:'The next payday is on or after your target date. I can’t count it toward this goal.'};
    if(!frequency && pattern?.payDates?.length && goal.dueDate<=f.days.at(-1).date)
      checks=pattern.payDates.filter(d=>d>=start && d<goal.dueDate).length;
    else if(schedule==='weekly' || schedule==='biweekly')checks=Math.ceil(days/(schedule==='weekly'?7:14));
    else if(schedule==='monthly'){
      const months=(+goal.dueDate.slice(0,4)- +start.slice(0,4))*12+ +goal.dueDate.slice(5,7)- +start.slice(5,7);
      checks=months+Number(addMonths(start,months)<goal.dueDate);
    }else if(!schedule && pay?.followingDate>=goal.dueDate)checks=1;
  }
  if(!checks)return {text:schedule==='semimonthly' || !start?
    'How many paychecks will arrive before the goal date? Two paydays a month can fall on different dates.':
    'How often are you paid, or how many paychecks will arrive before the goal date? I won’t assume a schedule from one check.'};
  const rate=Math.ceil(pace.remainingCents/checks);
  const timing=count?'': ' starting '+day(start);
  return {rate,text:'That takes '+usd(rate)+' per paycheck across '+checks+' expected '+(checks===1?'payday':'paydays')+
    timing+' before the deadline. That’s the target pace. Recheck available cash each payday.'};
}

// Durations, prices and savings have separate roles. Never read the "6"
// in "6 months" as a second price or change the target on a savings update.
function deadline(raw,today,pending) {
  raw=raw.replace(/\bhow much a (month|week)\b/i,'how much');
  const spans=[...raw.matchAll(duration)];
  if(!spans.length)return parsePurchaseDate(raw,today,pending) || {text:raw};
  const [s]=spans;
  const count=s[1].toLowerCase();
  const n=count==='a'?1:Number(count)||words.indexOf(count)+1;
  const text=raw.replace(s[0],' ').replace(/\bfrom today\b/i,' ');
  if(!n || spans.length!==1 || /[-.$]\s*$/.test(raw.slice(0,s.index)) || parsePurchaseDate(text,today))return {error:true};
  const unit=s[2][0].toLowerCase();
  const date=unit==='d'||unit==='w'?
    new Date(Date.parse(today)+86400000*n*(unit==='w'?7:1)).toISOString().slice(0,10):
    addMonths(today,n*(unit==='y'?12:1));
  return {date,text};
}

function amounts(text) {
  const values=[...text.matchAll(/\$?\s*\d(?:[0-9,.]*\d)?k?\b/gi)];
  const parts={};
  if(!values.length)return /\d/.test(text)?null:parts;
  if(values.length>2 || /[%/€£]|[-−]\s*\$?\d|\b(?:thousand|million|hundred|per|each|every|cents?|or)\b/i.test(text))return null;
  for(const [i,v] of values.entries()) {
    const left=text.slice(0,v.index).trim();
    const right=text.slice(v.index+v[0].length).trim();
    const saved=/^(?:already )?(?:saved|set aside|put away|earmarked)\b/i.test(right) ||
      /\b(?:saved|saved up|already set aside|already put away|earmarked|already have)(?: about| roughly| around)?$/i.test(left);
    const key=saved?'savedCents':'targetCents';
    if(Object.hasOwn(parts,key) || (i && /\b(?:more|extra|additional)\b/i.test(text)))return null;
    const number=v[0].trim().replace(/^(\$?\d+)k$/i,(_,digits)=>digits+'000');
    const cents=purchaseAmount(number);
    if((!cents && !(saved && /^\$?0(?:\.00?)?$/.test(number))) || cents>1e10)return null;
    parts[key]=cents||0;
  }
  return parts;
}

function goalName(raw) {
  if(vacation.test(raw))return 'Vacation';
  const match=raw.match(/\b(?:saving|save|save up|saving up|goal)(?: \$?[\d,.]+k?)? for (?:an? |the |my |our )?([a-z][a-z -]{1,42}?)(?= (?:in|by|within|before|for|and|with|that|worth)\b|[.?!,]|$)/i);
  return match?match[1][0].toUpperCase()+match[1].slice(1).trimEnd():'Savings goal';
}

function numbers(d,goal,pace) {
  const others=d.goals.filter(g=>g.id!==goal.id);
  const assigned=others.reduce((sum,g)=>sum+g.savedCents,goal.savedCents);
  if(d.savingsCents!==null && assigned>d.savingsCents)
    return 'The amounts marked for goals exceed the savings I can see. Let’s check those balances first.';
  if(pace.complete)return 'You’ve marked the full amount as saved. Check the balance before spending it.';
  if(d.saveNowCents===0)return 'I’d hold off on setting money aside today. Let’s cover bills, gas and groceries first.';
  const otherRate=others.reduce((sum,g)=>sum+(!g.overdue?g.monthlyCents:0),0);
  const combined=otherRate+pace.monthlyCents;
  const group=otherRate?'Including your other goals, that’s about '+usd(combined)+' a month. ':'';
  if(d.saveNowCents<combined)
    return group+'Right now, '+usd(d.saveNowCents)+' is available for all savings. That leaves '+usd(combined-d.saveNowCents)+' of this month’s target to revisit after payday.';
  if(otherRate)return group+'Your plan suggests '+usd(d.saveNowCents)+' for all savings right now.';
  return 'Your plan suggests '+usd(d.saveNowCents)+' for all savings right now. Let’s recheck after payday before counting on that every month.';
}

// This only prepares a draft. A goal is persisted by the member reviewing
// and submitting the standard savings form. Never reclassify checking as savings.
export function goalAnswer(raw,c,prior={},intent='',analysis={}) {
  if(!c?.state || c.waiting || c.bankError || c.ready===false || c.source && c.source!==c.state.planning?.source)return null;
  const previous=prior?.goal;
  const asksPerCheck=perCheck.test(raw);
  const timing=frequencies.find(([,pattern])=>pattern.test(raw));
  const counted=raw.match(/\b(\d{1,3}) (?:pay ?checks?|pay ?days?|checks?)(?: left| remaining)?\b/i);
  const scheduleReply=!!prior.perCheck && !!(timing || counted);
  const trip=vacation.test(raw);
  if(trip && /\b(?:grocery|groceries|store|shopping|errand|gas station)\b/i.test(raw) && !saving.test(raw))return null;
  const explicit=trip || saving.test(raw) || /\bsave\s+(?:up\s+)?\$?\d/i.test(raw) || asksPerCheck && /\bsave\b/i.test(raw);
  const follow=previous && (/^(?:what about|how about|instead|actually|by |in |around |the |\$?\d)/i.test(raw) ||
    /\b(?:months?|weeks?|years?|saved|set aside|target|instead|goal|that trip|monthly|weekly)\b/i.test(raw) ||
    (!previous.dueDate && !!parsePurchaseDate(raw,c.plan?.forecast?.days?.[0]?.date)?.date));
  if(!explicit && !follow && !scheduleReply && !(previous && asksPerCheck) && !(intent==='goal' && /\d/.test(raw)))return null;
  if(!explicit && !scheduleReply && !asksPerCheck && /\b(?:buy|spend|afford|bills?|rent|gas|groceries|weekend|purchase|checking|payment|payday)\b/i.test(raw))return null;
  if(!trip && !asksPerCheck && /\b(?:how much|what) (?:can|could|should) (?:i|we) (?:save|set aside|put away|put aside)\b/i.test(raw) && !/\d|for (?:a|the|my) /i.test(raw))return null;
  const d=roadmapData({...c,ready:true});
  if(!d.ready)return null;
  const names=d.goals.filter(g=>raw.toLowerCase().includes(g.label.toLowerCase()) || trip && vacation.test(g.label));
  const status=/\b(how|doing|progress|track|left|so far|my goal|goals|status|already saved)\b/i.test(raw);
  const label=goalName(raw);
  const selected=names.length===1?names[0]:!previous && status && !trip && label==='Savings goal' && d.goals.length===1?d.goals[0]:null;
  const same=previous && (label==='Savings goal'||label===previous.label||trip&&vacation.test(previous.label));
  const draft=same && (!selected || selected.id===previous.id)?previous:selected;
  const goal={label:draft?.label||label,savedCents:draft?.savedCents??0,targetCents:draft?.targetCents,dueDate:draft?.dueDate,
    ...(draft?.id?{id:draft.id}:{}),...(draft?.budget?{budget:draft.budget}:{})};
  const perPay=asksPerCheck || same && prior.perCheck;
  const frequency=perPay && (timing?.[0] || same && prior.frequency);
  const context=perPay?{goal,perCheck:true,frequency}:{goal};
  const reply=(text,extra={})=>({text,view:'roadmap',cta:'Goals & savings',context,next:[],...extra});
  if(names.length>1 || !draft && !trip && status && !/\d/.test(raw) && d.goals.length>1)
    return {text:'Which savings goal should we look at? You can check each one in Goals & savings.',view:'roadmap',cta:'Goals & savings'};
  if(perPay){
    const contribution=raw.match(/(\$?\s*\d[\d,.]*)\s+(?:each|per|every|a) (?:pay ?check|pay ?day|check)\b/i);
    if(contribution){
      const rate=purchaseAmount(contribution[1]);
      if(!rate || !goal.targetCents || !goal.dueDate || /\d/.test(raw.replace(contribution[0],'')))
        return reply('What total do you need and by what date? I’ll keep the contribution separate.');
      const pace=goalPace(goal,d.today);
      if(pace.complete||pace.overdue)return reply('Let’s check your target and date before testing a contribution.');
      const needed=paycheckPace(c,goal,pace,frequency,prior.checks);
      return reply(needed.text+(needed.rate?' '+usd(rate)+(rate>=needed.rate?' would meet that pace.':' would leave you '+usd(needed.rate-rate)+' short per check.'):''));
    }
    raw=raw.replace(perCheck,' ');
    if(timing)raw=raw.replace(timing[1],' ');
    if(counted)raw=raw.replace(counted[0],' ');
    if(scheduleReply && !/\d/.test(raw))raw='';
  }
  if(paid.test(raw) && /\d/.test(raw))return reply('How much do you want to save in total, and by what date? I’ll keep income separate.');
  const contribution=raw.match(/(\$?\s*\d[\d,.]*)\s+(?:(?:a|per|each|every) (?:month|week)|monthly|weekly)\b/i);
  if(contribution) {
    const amount=purchaseAmount(contribution[1]);
    if(!amount || !goal.targetCents || !goal.dueDate || /\d/.test(raw.replace(contribution[0],'')))return reply('Let’s work back from the total you want to save and when you need it. What are those two details?');
    const pace=goalPace(goal,d.today);
    if(pace.complete||pace.overdue)return reply('Let’s check your target and date before testing a contribution.');
    const weekly=/week/i.test(contribution[0]);
    const needed=weekly?pace.weeklyCents:pace.monthlyCents;
    const period=weekly?' a week':' a month';
    return reply(usd(amount)+period+(amount>=needed?' would meet the target pace.':' would leave you '+usd(needed-amount)+period+' short of the target pace.')+' '+numbers(d,goal,pace));
  }
  const parsed=deadline(raw,d.today,draft?.pendingMonth);
  if(parsed.error)return reply('What date should we aim for? Try a month and day or a time frame like six months.');
  const values=amounts(parsed.text);
  if(!values)return reply('What’s the total goal? We can work out what you’ve already saved separately.');
  const changed=!!(parsed.date || parsed.month || Object.keys(values).length);
  if(values.targetCents && draft?.targetCents && !trip && !cost.test(raw) && /\b(have|another|extra|more|added|additional|set aside|put away)\b/i.test(raw))
    return reply('Is that a new target, or how much you’ve already saved?');
  Object.assign(goal,values);
  if(parsed.month) {
    goal.pendingMonth=parsed.month;
    delete goal.dueDate;
    return reply('What day in '+new Date(parsed.month+'-01T12:00Z').toLocaleDateString('en-US',{month:'long',timeZone:'UTC'})+' do you need the money?');
  }
  if(parsed.date)goal.dueDate=parsed.date;
  else if(draft?.pendingMonth)goal.pendingMonth=draft.pendingMonth;
  if(!goal.targetCents)return reply('What’s the total you want to have saved'+(trip?' for the trip':'')+'?');
  if(goal.savedCents>goal.targetCents)return reply('That’s more than the target. How much of your savings belongs to this goal?');
  if(!goal.dueDate)return reply('When do you want to have '+usd(goal.targetCents)+' ready?');
  const pace=goalPace(goal,d.today);
  if(pace.overdue)return reply('The target date has passed with '+usd(pace.remainingCents)+' left to save. What date should we work toward now?');
  const rate=pace.days>30?usd(pace.monthlyCents)+' a month':pace.days>7?usd(pace.weeklyCents)+' a week':usd(pace.remainingCents)+' in total';
  const purpose=vacation.test(goal.label)?' for your trip':goal.label==='Savings goal'?'':' for “'+goal.label+'”';
  const text=(pace.complete?goal.label+' · '+usd(goal.targetCents)+'.':
    'To have '+usd(goal.targetCents)+purpose+' by '+day(goal.dueDate)+', you’d need about '+rate+(goal.savedCents?' after the '+usd(goal.savedCents)+' already set aside.':' starting from zero.'))+
    ' '+numbers(d,goal,pace);
  if(perPay)context.checks=counted?Number(counted[1]):!parsed.date && !timing && same?prior.checks:undefined;
  const check=perPay && !pace.complete?paycheckPace(c,goal,pace,frequency,context.checks):null;
  return reply(text+(check?' '+check.text:''),{parts:[['Target',goal.targetCents],['Still to save',pace.remainingCents],
    ...(check?.rate?[['Needed per paycheck',check.rate]]:[])],
    ...(!goal.id || changed?{goalDraft:goal,cta:goal.id?'Review goal changes':'Review goal'}:{})});
}
