import {bankAligned} from './bank-refresh.mjs';
import {billStatus} from './bill-status.mjs';

const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const day=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const norm=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const groups=[
  ['rent',/\b(?:rent|rental|lease)\b/],
  ['mortgage',/\bmortgage\b/],
  ['electricity',/\b(?:electric|electricity|power|lights)\b/],
  ['phone',/\b(?:phone|cell|cellphone|cellular|mobile|verizon|at t|att|t mobile)\b/],
  ['water',/\b(?:water|sewer)\b/],
  ['internet',/\b(?:internet|wifi|wi fi|broadband)\b/],
  ['insurance',/\binsurance\b/],
  ['utilities',/\b(?:utilities|utility|electric|electricity|power|lights|water|sewer|natural gas)\b/],
  ['housing',/\b(?:housing|rent|mortgage)\b/]
];
const answer=(text,items=[])=>({text,view:'bills',cta:'Review bills',items,next:['bills','spend','outlook']});
const list=new Intl.ListFormat('en-US',{type:'conjunction'});

// Use the same account, bank evidence and reserve amounts as the register.
// An entry in the budget can never establish a service cutoff or biller receipt.
export function priorityAnswer(raw,c,analysis={}) {
  const {state,plan,bank,source}=c;
  const selection=state?.planning;
  if(c.ready===false || c.waiting || c.bankError || !selection?.confirmed || source!==selection.source ||
     !bankAligned(plan,bank,selection) || plan.status!=='ready' || !plan.forecast || plan.issues?.length ||
     plan.creditHoldReasons?.length || plan.paydayReview || plan.forecast.confirmPayday || bank.payday.newIds?.length)
    return answer('Let’s check your latest bank update and any alerts before relying on the bill amounts.');
  const q=norm(raw);
  const names=groups.filter(([name,pattern])=>name==='utilities'?/\butilit(?:y|ies)\b/.test(q):
    name==='housing'?/\bhousing\b/.test(q):pattern.test(q));
  if(!names.length && ['housing','utilities','phone'].includes(analysis?.concern))
    names.push(groups.find(([name])=>name===analysis.concern));
  const cutoff=/\b(?:shut ?off|cut ?off|disconnect\w*|evict\w*|losing|keep .* on)\b/.test(q);
  const matches=new Map((bank.matches||[]).map(m=>[m.billId,m]));
  const actions=new Map((plan.actions||[]).map(a=>[a.billId,a]));
  const today=plan.forecast.days?.[0]?.date;
  const through=plan.protectThrough;
  if(!today || !through)return answer('Let’s check the dates in your plan before counting on any bill reserves.');
  const rows=[];
  for(const bill of c.bills||[]) {
    if((bill.bankSource||'sample')!==source || bill.bankAccountId && bill.bankAccountId!==selection.primaryAccountId)continue;
    const action=actions.get(bill.id);
    const status=billStatus(bill,matches.get(bill.id),action);
    // A posted match from an older month cannot settle a future occurrence.
    if(status.group==='posted' && bill.dueDate<today.slice(0,7)+'-01')continue;
    const label=norm(bill.label);
    const relevant=names.filter(([,pattern])=>pattern.test(label));
    if(names.length && !relevant.length)continue;
    if(!names.length && (status.group==='posted' || bill.dueDate>through && !action?.inFlight))continue;
    const essential=bill.priority==='essential' || groups.some(([,pattern])=>pattern.test(label));
    rows.push({bill,action,relevant,essential,status});
  }
  rows.sort((a,b)=>Number(a.status.group==='posted')-Number(b.status.group==='posted') ||
    Number(b.essential)-Number(a.essential) || Number(b.status.rank<2)-Number(a.status.rank<2) ||
    a.bill.dueDate.localeCompare(b.bill.dueDate) || a.status.rank-b.status.rank);
  const missing=[],choices=new Set();
  for(const pair of names) {
    const row=rows.find(r=>r.relevant.includes(pair));
    if(row)choices.add(row);
    else missing.push(pair[0]);
  }
  if(!names.length)for(const row of rows)choices.add(row);
  const items=rows.filter(row=>choices.has(row)).slice(0,3).map(({bill,status})=>({
    id:bill.id,label:bill.label,due:bill.dueDate,amount:bill.amountCents,status
  }));
  const first=rows[0],lines=[];
  if(cutoff)lines.push('I can check bank activity. Please confirm the actual deadline directly with the provider.');
  if(missing.length)lines.push('I couldn’t identify a current bill for '+list.format(missing)+'. Check the name and due date in Bills.');
  if(first) {
    const {status,bill}=first;
    if(status.group==='posted')lines.push('I see a posted bank match for '+bill.label+'. Only the biller can confirm they credited it.');
    else if(status.group==='review' || status.group==='pending')lines.push(bill.label+' needs a check. '+status.detail);
    else if(bill.dueDate>through)lines.push(bill.label+' falls after the current reserve window. Let’s check it again closer to the due date.');
    else lines.push('I’d check '+bill.label+' first. Its due date is '+day.format(new Date(bill.dueDate+'T00:00Z'))+'.');
    if(plan.shortfallCents>0)lines.push('Without another deposit, checking is '+usd.format(plan.shortfallCents/100)+' short of covering all planned costs and your cushion through '+day.format(new Date(through+'T00:00Z'))+'.');
    else if(plan.shortfallCents===0 && first.status.key==='open' && first.action?.reservedCents>0 && bill.dueDate<=through)
      lines.push('Your plan allows for '+usd.format(first.action.reservedCents/100)+' for this bill. I haven’t sent a payment.');
    if(choices.size>items.length || rows.length>choices.size)lines.push('Open Bills for the other entries.');
  } else if(!missing.length)lines.push('I don’t see any open bills in this window. Check for any missing rent, utility or phone bills before relying on that.');
  const needsReview=!!(missing.length || names.length && rows.some(r=>r.status.group==='review' ||
    r.status.group!=='posted' && r.bill.dueDate>through));
  return {...answer(lines.join(' '),items),needsReview};
}
