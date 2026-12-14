// An isolated, fictional payment ledger. This module has no Plaid, OpenAI,
// payment service, network or bank-account access. There is no live mode.
import {assertThat, limitRequests, randomHex, memberDb} from './store.mjs';
import {householdDay} from './recurring.mjs';

const fixtures = [
  {id:'mortgage', name:'Mortgage', payee:'Harbor Home Loans', amountCents:120055},
  {id:'rent', name:'Rent', payee:'Sunset Apartments', amountCents:115000},
  {id:'car', name:'Car payment', payee:'Bay Auto Finance', amountCents:42500},
  {id:'insurance', name:'Insurance', payee:'Cape Mutual', amountCents:16500},
];
const funding = 'Practice checking';
const balanceCents = 472500, protectedCents = 85000;
const changed = 'Payment practice changed. Refresh it before trying again.';
const dayAt = now => householdDay(now, 'America/New_York');
const day = 86400000;
const plus = (date,days) => new Date(Date.parse(date)+days*day).toISOString().slice(0,10);
const firstOf = (start,month) => new Date(Date.UTC(Number(start.slice(0,4)),Number(start.slice(5,7))-1+month,1));
function monthly(start,n) {
  const last = new Date(firstOf(start,n+1).getTime()-day).getUTCDate();
  return plus(firstOf(start,n).toISOString().slice(0,10),Math.min(Number(start.slice(8)),last)-1);
}
function fresh() {
  return {run:crypto.randomUUID(), key:randomHex(32), version:0, offset:0, schedules:[]};
}
const steps = ['submitted','pending','posted','credited'];
const amounts = book => {
  let checkingCents=balanceCents, reservedCents=0;
  for(const schedule of book.schedules) {
    for(const item of schedule.items) {
      // A stopped schedule still has an obligation. A return undoes the
      // fictional debit and restores the reserve in the same state transition.
      if(['posted','credited'].includes(item.status)) checkingCents-=schedule.amountCents;
      else reservedCents+=schedule.amountCents;
    }
  }
  return {checkingCents,reservedCents,protectedCents,remainingCents:checkingCents-reservedCents-protectedCents};
};
function nextDay(book,today) {
  const dates=book.schedules.flatMap(schedule=>schedule.items.map(item=>{
    if(item.status==='scheduled') return item.submitDate;
    if(['attempt','unknown'].includes(item.status)) return today;
    const n = steps.indexOf(item.status);
    return n>=0 && n<steps.length-1 ? plus(item.submitDate,n+1) : null;
  }));
  return dates.filter(Boolean).sort()[0] || null;
}
function view(book,today) {
  return {practice:true,version:book.version, today, latest:plus(today,30), funding,
    choices:fixtures, ...amounts(book), nextDay:nextDay(book,today),
    schedules:book.schedules.map(s=>({
      ...fixtures.find(p=>p.id===s.id),first:s.first, approvedDay:s.approvedDay,
      items:s.items.map(({submitDate,status,events})=>({submitDate,due:plus(submitDate,2),status,events}))
    }))};
}
async function signing(book) {
  // This mock key never leaves the backend. A future processor must bring
  // independent proof of authorization and its own authenticated event feed.
  const bytes = new TextEncoder();
  const key=await crypto.subtle.importKey('raw',bytes.encode(book.key),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return async data=>Array.from(new Uint8Array(await crypto.subtle.sign('HMAC',key,bytes.encode(JSON.stringify(data)))),
    b=>b.toString(16).padStart(2,'0')).join('');
}
const approval=(book,s,member)=>['approval-v1',member,book.run,s.id,s.payee,funding,'USD',s.amountCents,s.approvedDay,s.first,s.items.map(i=>i.submitDate)];
const receipt=(request,status)=>['receipt-v1',request.idempotencyKey,request.amountCents,request.payee,request.date,status];

// No configurable processor URL or credentials. The interface accepts only
// fictional instructions. Tests can inject a failing processor or replay a
// signed receipt to exercise ambiguous outcomes and recovery by lookup.
export function practiceProcessor(sign) {
  const event = async(request,status)=>({status,signature:await sign(receipt(request,status))});
  return {
    sandbox:true,
    submit: request=>event(request,'submitted'),
    // No receipt on file means even the demo must not assume acceptance.
    lookup: async()=>null,
    reconcile: (request,status)=>event(request,status)
  };
}
async function dispatch({book,member,today,save,sign,processor}) {
  const accepted=processor?.sandbox===true && typeof processor.submit==='function';
  const claims=new Set();
  for(const s of book.schedules) {
    const bill=fixtures.find(p=>p.id===s.id);
    const approved=accepted && bill && bill.amountCents===s.amountCents && bill.payee===s.payee &&
      s.authorization===await sign(approval(book,s,member));
    for(const item of s.items) {
      if(item.status!=='scheduled' || item.submitDate>today) continue;
      if(!approved || item.submitDate<today || amounts(book).remainingCents<0) {
        item.status=!approved?'blocked':item.submitDate<today?'missed':'short';
        for(const other of s.items) if(other.status==='scheduled') other.status='stopped';
        break;
      }
      item.status='attempt';
      claims.add(item);
    }
  }
  // Commit all due claims with optimistic concurrency before dispatch.
  // Concurrent workers cannot both own a claim. If a worker exits here,
  // the next worker can only look it up, never submit it again.
  if(claims.size) await save();
  for(const s of book.schedules) for(const item of s.items) {
    if(!accepted || !['attempt','unknown','submitted','pending','posted'].includes(item.status)) continue;
    const request={idempotencyKey:book.run+'/'+s.id+'/'+item.submitDate,amountCents:s.amountCents,
      payee:s.payee,date:item.submitDate};
    const proof=async (response,status)=>response?.status===status && response.signature===await sign(receipt(request,status));
    try {
      if(['attempt','unknown'].includes(item.status)) {
        const response=claims.has(item)?await processor.submit(request):await processor.lookup(request);
        if(!await proof(response,'submitted')) throw Error();
        item.status='submitted';
        item.events.push({status:item.status,date:item.submitDate});
        item.receipt=response.signature;
      }
      // Simulate independent bank and biller events in order. Keep the
      // original amount reserved until a verified bank posting arrives.
      for(let i=steps.indexOf(item.status)+1;i<steps.length && plus(item.submitDate,i)<=today;i++) {
        if(item.receipt!==await sign(receipt(request,item.status))) break;
        const response=await processor.reconcile(request,steps[i]);
        if(!await proof(response,steps[i])) break;
        item.status=steps[i];
        item.events.push({status:item.status,date:plus(item.submitDate,i)});
        item.receipt=response.signature;
      }
    } catch {
      if(item.status==='attempt') item.status='unknown';
    }
    if(item.status==='unknown') {
      for(const other of s.items) if(other.status==='scheduled') other.status='stopped';
    }
  }
}
async function apply(book,member,today,command,sign) {
  const {action,version,id}=command;
  assertThat(command.practice===true && Object.keys(command).every(k=>
    ['action','version','practice','id','day','date','count','approved','amountCents','funding','payee'].includes(k)),
    400,'Use the fictional payment controls only.');
  assertThat(version===book.version && command.day===today,409,changed);
  const schedule = book.schedules.find(s=>s.id===id);
  if(action==='authorize') {
    const bill=fixtures.find(p=>p.id===id);
    assertThat(bill && command.payee===bill.payee && command.funding===funding && command.amountCents===bill.amountCents &&
      [1,3].includes(command.count) && command.approved===true,400,'Confirm the practice amount, account and frequency.');
    assertThat(!schedule,409,'This practice bill already has a payment history. Reset practice to try it again.');
    const start=command.date;
    assertThat(typeof start==='string' && /^\d{4}-\d\d-\d\d$/.test(start) && start>=today && start<=plus(today,30) &&
      Number.isFinite(Date.parse(start)) && plus(start,0)===start,400,'Choose a valid practice date within 30 days.');
    const s={...bill,first:start,approvedDay:today,items:Array.from({length:command.count},(_,n)=>
      ({submitDate:monthly(start,n),status:'scheduled',events:[]}))};
    s.authorization=await sign(approval(book,s,member));
    book.schedules.push(s);
  } else if(action==='stop') {
    assertThat(schedule?.items.some(i=>i.status==='scheduled'),409,changed);
    for(const i of schedule.items) if(i.status==='scheduled') i.status='stopped';
  } else if(action==='return') {
    const item=schedule?.items.find(i=>i.submitDate===command.date);
    assertThat(item && ['posted','credited'].includes(item.status),409,changed);
    item.status='returned';
    item.events.push({status:item.status,date:today});
    for(const i of schedule.items) if(i.status==='scheduled') i.status='stopped';
  } else if(action==='advance') {
    const to=nextDay(book,today);
    assertThat(to && to===command.date && to>today,409,changed);
    book.offset+=(Date.parse(to)-Date.parse(today))/day;
  } else if(action==='reset') {
    assertThat(command.approved===true,400,'Confirm the practice reset.');
    Object.assign(book,fresh(),{version:book.version});
  } else assertThat(false,400,'Choose a practice action.');
}

// Isolate the fictional ledger even when the signed-in member has a private
// workspace. SQL never selects the plan, bank data or private review box.
export async function runPaymentPractice(db,member,now,command=null,provider=practiceProcessor) {
  const row=await db.prepare("SELECT json_extract(snapshot,'$.paymentPractice') AS practice FROM households WHERE member_id=?").bind(member).first();
  assertThat(row,409,changed);
  const book=row.practice?JSON.parse(row.practice):fresh();
  const date=()=>plus(dayAt(now),book.offset);
  if(!command) return view(book,date());
  const save=async()=>{
    const expected=book.version++;
    const next=nextDay(book,date());
    book.runOn=next?plus(next,-book.offset):null;
    const written=await db.prepare(`UPDATE households
      SET snapshot=json_set(snapshot,'$.paymentPractice',json(?))
      WHERE member_id=? AND COALESCE(json_extract(snapshot,'$.paymentPractice.version'),0)=?`)
      .bind(JSON.stringify(book),member,expected).run();
    assertThat(written.meta.changes>0,409,changed);
  };
  const sign=await signing(book);
  if(command.action!=='sync') await apply(book,member,date(),command,sign);
  else if(!row.practice || !book.runOn || book.runOn>dayAt(now)) return view(book,date());
  await dispatch({book,member,today:date(),save,sign,processor:provider?.(sign)});
  await save();
  return view(book,date());
}
export async function paymentPracticeRequest(db,member,form) {
  if(form) {
    await limitRequests(db,'payment-practice/'+member,60,45);
    assertThat(form.action!=='sync' || (form.practice===true && Object.keys(form).length===2),400,'Check the practice request.');
  }
  return runPaymentPractice(db,member,new Date().toISOString(),form);
}
export async function processPracticeSchedules(env,now) {
  const db=memberDb(env);
  const {results}=await db.prepare(`SELECT member_id FROM households
    WHERE json_extract(snapshot,'$.paymentPractice.runOn')<=?
    ORDER BY json_extract(snapshot,'$.paymentPractice.runOn'), member_id LIMIT 8`).bind(dayAt(now)).all();
  for(const row of results) {
    try {await runPaymentPractice(db,row.member_id,now,{action:'sync'});}
    catch { /* A concurrent change or a failed run is retried on the next check. */ }
  }
}
