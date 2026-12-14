import {assertThat} from './store.mjs';
import {householdDay} from './recurring.mjs';

// Member-entered observations belong to one checking plan. saveWorkspace seals
// the live plan. The sample and sandbox plans are for fictional data only.
// These records never stand in for a bureau feed, bank match or authorization.
const empty=()=>({version:0,scores:[],collections:[],cards:[],monthlyCents:0});
const limits={scores:120,cards:40,collections:40};
const fields={
  score:['id','date','model','bureau','value'],
  card:['id','date','label','balanceCents','limitCents'],
  collection:['id','date','label','balanceCents','originalCents','payoffCents','kind',
    'status','reported','written','confirmed','rechecked'],
  pace:['monthlyCents'],
  remove:['group','id','confirmed'],
  clear:['confirmed']
};
const cents=n=>Number.isSafeInteger(n) && n>=0 && n<=100_000_000_000;
const positive=n=>cents(n) && n>0;
const normalized=s=>s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'');

function bookFor(state) {
  const {source,primaryAccountId}=state.planning;
  return state.creditLedgers?.find(b=>b.source===source && b.checking===primaryAccountId);
}

export function publicLedger(state) {
  const p=state.planning;
  if(!p?.confirmed || !p.primaryAccountId || !['live','sample','plaid'].includes(p.source))return;
  return bookFor(state)?.ledger ?? empty();
}

function checkDate(date,today) {
  const d=typeof date==='string' && /^\d{4}-\d\d-\d\d$/.test(date) &&
    !date.startsWith('0000') && new Date(date+'T00:00:00Z');
  assertThat(d && Number.isFinite(d.valueOf()) && d.toISOString().slice(0,10)===date && today && date<=today,
    400,'Use a valid date through today in your household’s time zone.');
}

function nickname(value) {
  const label=typeof value==='string' && value.trim().normalize('NFKC');
  assertThat(label && label.length<=52 && /\p{L}/u.test(label) &&
    !/[\p{C}<>]/u.test(label) && label.replace(/[^\p{N}]/gu,'').length<6,
    400,'Use a short nickname with letters and no account numbers.');
  return label;
}

function score(f,others) {
  const {model,bureau,value}=f;
  assertThat(['fico8','fico9','fico10','vantage3','vantage4','other'].includes(model) &&
    ['equifax','experian','transunion','other'].includes(bureau),400,'Choose the score model and credit bureau.');
  assertThat(Number.isInteger(value) && value>=300 && value<=850,400,'Enter a whole score from 300 to 850.');
  assertThat(!others.some(r=>r.date===f.date && r.model===model && r.bureau===bureau),
    400,'You already have this score for that date. Edit the existing entry.');
  return {model,bureau,value};
}

function card({balanceCents,limitCents}) {
  // A reported balance may exceed the credit limit.
  assertThat(cents(balanceCents) && positive(limitCents),400,'Enter the card balance and a credit limit above zero.');
  return {balanceCents,limitCents};
}

function collection(f,prior,now,today,bureau) {
  const {originalCents,payoffCents,kind,status,reported,written}=f;
  assertThat(['third','medical','first','unknown'].includes(kind) &&
    ['review','verified','disputed','sent','resolved'].includes(status) &&
    ['yes','no','unknown'].includes(reported),400,'Check the collection type, status and reporting details.');
  assertThat(typeof written==='boolean' && (f.confirmed===undefined || typeof f.confirmed==='boolean') &&
    (f.rechecked===undefined || typeof f.rechecked==='boolean'),400,'Check the collection confirmations.');
  // A balance is the outstanding amount. A payoff is a separate offer to
  // resolve it. Unknown original amounts and payoff offers stay null.
  assertThat((cents(f.balanceCents) || (status==='resolved' && f.balanceCents==null)) &&
    (originalCents===null || positive(originalCents)) && (payoffCents===null || positive(payoffCents)),
    400,'Enter an outstanding balance. Leave unknown original amounts and payoff offers blank.');
  if(['sent','disputed'].includes(prior?.status) && !['sent','disputed'].includes(status))
    assertThat(f.rechecked===true,400,'Check the earlier payment or dispute before changing this status.');
  if(status==='resolved')assertThat(f.confirmed===true,400,'Confirm this collection is resolved.');
  if(status==='verified') {
    assertThat(f.confirmed===true && written && positive(f.balanceCents) && positive(payoffCents),
      400,'Confirm the debt and enter the outstanding balance and written payoff before verifying.');
    assertThat(Date.parse(today)-Date.parse(f.date)<=30*86400000,
      400,'Use a payoff you confirmed in the last 30 days.');
  }
  // Verification is a new explicit attestation. Never reuse a timestamp or
  // trust a date or bureau of verification submitted by a browser. The
  // reporting answer refers to the bureau tracked at the time of the edit.
  return {balanceCents:status==='resolved'?0:f.balanceCents,originalCents,payoffCents,kind,status,reported,bureau,written,
    ...(status==='verified'?{verifiedAt:now}:{})};
}

function upsert(ledger,f,now,today) {
  const group=f.action+'s',rows=ledger[group];
  const index=rows.findIndex(r=>r.id===f.id);
  assertThat(index>=0 || f.id==='',409,'That entry changed. Reopen Credit and try again.');
  assertThat(index>=0 || rows.length<limits[group],400,'You can track up to '+limits[group]+' '+group+'. Remove an older entry first.');
  checkDate(f.date,today);
  const others=rows.filter(r=>r.id!==f.id);
  const row={id:index>=0?f.id:crypto.randomUUID(),date:f.date};
  if(group==='scores') {
    Object.assign(row,score(f,others));
    // The most recently saved observation wins same-date ties.
    if(index>=0)rows.splice(index,1);
    rows.unshift(row);
    rows.sort((a,b)=>b.date.localeCompare(a.date));
    return;
  }
  row.label=nickname(f.label);
  assertThat(!others.some(r=>normalized(r.label)===normalized(row.label)),
    400,'This nickname is already in use. Edit the existing entry or use a distinct name.');
  Object.assign(row,group==='cards'?card(f):collection(f,rows[index],now,today,ledger.scores[0]?.bureau??'other'));
  if(index>=0)rows[index]=row;
  else rows.push(row);
}

export function editLedger(state,f,now) {
  const ledger=publicLedger(state);
  assertThat(ledger && f?.source===state.planning.source && f.checking===state.planning.primaryAccountId &&
    f.version===ledger.version,409,'Your credit entries or checking account changed. Reopen Credit and try again.');
  assertThat(typeof f.action==='string' && Object.hasOwn(fields,f.action) &&
    Object.keys(f).every(k=>['source','checking','version','action'].includes(k) || fields[f.action].includes(k)),
    400,'Check the credit entry fields.');
  let message='Credit entry saved.';
  if(f.action==='pace') {
    assertThat(cents(f.monthlyCents),400,'Enter a monthly amount of zero or more.');
    ledger.monthlyCents=f.monthlyCents;
    message='Monthly payoff plan updated.';
  } else if(f.action==='clear') {
    assertThat(f.confirmed===true,400,'Confirm clearing your credit entries.');
    // Keep the version after clearing so a stale tab cannot recreate records.
    Object.assign(ledger,empty(),{version:ledger.version});
    message='Credit entries cleared.';
  } else if(f.action==='remove') {
    assertThat(f.confirmed===true && typeof f.group==='string' && Object.hasOwn(limits,f.group),
      400,'Choose the credit entry and confirm removal.');
    const rows=ledger[f.group],index=rows.findIndex(r=>r.id===f.id);
    assertThat(index>=0,409,'That entry is no longer available. Reopen Credit.');
    rows.splice(index,1);
    message='Credit entry removed.';
  } else upsert(ledger,f,now,householdDay(now,state.profile?.timeZone));
  if(!bookFor(state)) {
    state.creditLedgers??=[];
    state.creditLedgers.push({source:f.source,checking:f.checking,ledger});
  }
  ledger.version++;
  return message;
}
