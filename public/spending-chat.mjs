import {categoryGroups} from './spending.mjs';
import {addMonths} from './saving.mjs';

const currency=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const usd=cents=>currency.format(cents/100);
const monthTitle=new Intl.DateTimeFormat('en-US',{month:'long',timeZone:'UTC'});
const monthName=m=>monthTitle.format(new Date(m+'-01T12:00Z'));
const namedMonths='jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const names=/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may(?! (?:i|we)\b)|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?: (\d{4}))?\b/g;
const activity=text=>({text,view:'activity',cta:'Check transactions'});
const byCategory=[
  [/\b(eating out|dining|restaurants?|fast food|dinner|takeout|coffee|drinks?)\b/,'Dining & drinks'],
  [/\b(grocer\w*|supermarket)\b/,'Groceries'],[/\b(gas|fuel|gasoline)\b/,'Fuel'],
  [/\b(subscriptions?|memberships?)\b/,'Memberships & subscriptions'],[/\bshopping\b/,'Shopping'],
  [/\bentertainment\b/,'Entertainment'],[/\binsurance\b/,'Insurance'],
  [/\b(health|healthcare|health care|medical|pharmacies|pharmacy)\b/,'Health'],
  [/\b(rent|housing|mortgage)\b/,'Housing'],[/\b(transportation|transit|parking)\b/,'Transportation'],
  [/\b(utilities|electricity|phone|internet)\b/,'Utilities & phone'],[/\b(travel|flights?)\b/,'Travel'],
  [/\b(bank fees|fees)\b/,'Bank fees'],[/\b(loans?|car payments?)\b/,'Loans'],
  [/\b(credit card payments?|card payments?)\b/,'Card payments'],[/\bcash withdrawals?\b/,'Cash withdrawals']
];

// The report is retrospective. "November" means the most recent observed
// November, not the next date the purchase calendar would choose.
export function periods(q) {
  return [...q.matchAll(names)].map(([,name,year])=>({
    number:String(namedMonths.indexOf(name.slice(0,3))+1).padStart(2,'0'),year
  }));
}
function relativeMonth(today,q){
  const offset=/\b(last|previous) month\b/.test(q)?-1:/\bnext month\b/.test(q)?1:
    /\bthis month\b/.test(q)?0:/\b(?:two|2) months ago\b/.test(q)?-2:null;
  return offset===null?null:addMonths(today.slice(0,7)+'-01',offset).slice(0,7);
}

// Filter the register before choosing a first match or counting bills.
// Multiple occurrences in the requested window stay visible to the user.
export function billWindow(items,q,plan) {
  const today=plan.forecast?.days?.[0]?.date || plan.asOf?.slice(0,10);
  if(!today)return items;
  const month=relativeMonth(today,q), named=periods(q);
  const before=/\bbefore (?:my |our |the )?(?:next )?(?:payday|paycheck|pay day|i get paid|we get paid)\b/.test(q);
  const through=/\b(?:by|until|through) (?:my |our |the )?(?:next )?(?:payday|paycheck|pay day|i get paid|we get paid)\b/.test(q);
  const week=/\bthis (?:week|weekend)\b/.test(q);
  const weekday=new Date(today+'T12:00Z').getUTCDay();
  const sunday=new Date(Date.parse(today)+(7-weekday)%7*86400000).toISOString().slice(0,10);
  const saturday=new Date(Date.parse(sunday)-86400000).toISOString().slice(0,10);
  return items.filter(({due})=>{
    if(before && due>=plan.periodEnd || through && due>plan.periodEnd)return false;
    if(week && (due<today || due>sunday || /weekend/.test(q) && due<saturday))return false;
    if(month && due.slice(0,7)!==month)return false;
    return !named.length || named.some(m=>due.slice(5,7)===m.number && (!m.year || due.startsWith(m.year)));
  });
}

function summary(month,labels) {
  const groups=categoryGroups(month);
  if(!labels.length) {
    const top=groups[0];
    return {amount:month.spendingCents,detail:top?.amountCents>0?' The largest category was '+top.label+' at '+usd(top.amountCents)+'.':''};
  }
  const selected=labels.map(label=>groups.find(g=>g.label===label));
  const missing=labels.filter((_,i)=>!selected[i]);
  if(missing.length)return {missing:missing.join(', ')};
  return {amount:selected.reduce((sum,g)=>sum+g.amountCents,0),
    detail:selected.length===1?'':' '+selected.map(g=>g.label+' '+usd(g.amountCents)).join(', ')+'.'};
}

export function spendingAnswer(c,q,prior,intent) {
  if(/\b(?:upcoming|future|next|planned)\b.*\bexpenses\b/.test(q))return;
  const labels=byCategory.filter(([rx])=>rx.test(q)).map(([,name])=>name);
  const named=periods(q), report=c.bank.spending;
  const months=report?.months||[], current=report?.currentMonth;
  const period=named.length || /\b(?:(?:this|last|previous) month|(?:two|2) months ago)\b/.test(q);
  const history=/\b(?:spent|did (?:i|we) spend|spending on|transactions|where did|where is my money going|how much went|spending by|expenses)\b/.test(q);
  const follow=Array.isArray(prior.categories) && (/\b(?:what about|how about|and|versus|compare)\b/.test(q) || period);
  const compare=/\b(?:compare|compared|versus|vs|than|difference|change)\b/.test(q);
  if(!history && (/\b(?:can|could|should|afford|budget|planned|left|due|paid|clear|posted|pending|cover|enough)\b/.test(q) ||
      !(intent==='spending' || follow || period && (labels.length || /\bspending\b/.test(q)) || compare && labels.length)))return;
  if(/\b(?:at|from)\b/.test(q) || !labels.length && /\b(?:on|for)\b/.test(q) && !follow)
    return activity('I can total spending by category. Search your transactions to check a specific merchant.');
  if(/\b(?:yesterday|today|week|daily|year|weekend|days?|weeks?)\b/.test(q) || /\b\d{1,2}(?:st|nd|rd|th)\b/.test(q))
    return activity('I can compare posted spending by month. For specific days, check your transactions.');
  if(!current)return activity('I don’t see enough posted activity for that month to give you a total.');
  const requested=labels.length?labels:follow?prior.categories:[];
  const relative=relativeMonth(current+'-01',q);
  const explicit=named.map(({number,year})=>months.find(m=>m.month.endsWith('-'+number) && (!year || m.month.startsWith(year)))?.month);
  const target=explicit[0] || relative || (follow?prior.reportMonth:null) || current;
  const comparison=compare || explicit.length>1;
  const other=explicit[1] || (explicit.length && relative) || (target===current?report.previousMonth:current);
  const keys=comparison && target!==other?[target,other].sort().reverse():[target];
  const picked=keys.map(k=>months.find(m=>m.month===k));
  if(explicit.includes(undefined) || explicit.length>2 || picked.some(m=>!m?.transactionCount || !m.byCategory))
    return activity('I don’t see enough posted activity for the requested month. Check the dates in Transactions.');
  const title=requested.join(' + ') || 'All categories';
  const context={categories:requested,reportMonth:keys[0]};
  const show=text=>({text,view:'spending',cta:'See spending',context,next:['month','dining','spend']});
  const values=picked.map(m=>summary(m,requested));
  const missing=values.findIndex(v=>v.missing);
  if(missing!==-1)return show('I don’t see posted charges under “'+values[missing].missing+'” for '+monthName(keys[missing])+'. The bank may have grouped them differently.');
  const month=i=>monthName(keys[i])+(keys[i]===current?' so far':'');
  const [a,b]=values;
  const note=' Pending charges and transfers are excluded.';
  if(!b)return show(month(0)+' · '+title+'\n'+usd(Math.abs(a.amount))+' in '+(a.amount<0?'net refunds':'posted spending')+' across selected accounts.'+a.detail+note);
  const change=a.amount-b.amount;
  return show(title+' · '+month(0)+' '+usd(a.amount)+' compared with '+month(1)+' '+usd(b.amount)+'. '+
    (change?'That’s '+usd(Math.abs(change))+(change>0?' more.':' less.'):'The totals are the same.')+note);
}
