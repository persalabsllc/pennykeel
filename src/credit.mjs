// Credit ingestion consumes only a normalized projection from a server-side adapter.
// Browser requests never supply a report, a provider subject, an SSN or a bureau login.
import {RequestError, memberDb} from './store.mjs';

const DAY=86400000;
const demoProvider='fixture';
const name='Fictional credit bureau';
const maxAccounts=250;
const maxAlerts=100;
const validCents = n => Number.isSafeInteger(n) && n >= 0 && n <= 100_000_000_000;
function requireValue(value, status, message) {
  if (!value) throw new RequestError(status, message);
}
function day(value){
  if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');
  return Number.isFinite(d.valueOf())&&d.toISOString().slice(0,10)===value;
}
const timestamp=millis=>new Date(millis).toISOString();
const projection=()=>({reportId:null,reportTime:null,asOf:null,accounts:[],alerts:[],checks:{}});
const empty=()=>({connected:false,mode:null,provider:null,liveAvailable:false,alertsEnabled:false,
  asOf:null,lastCheckedAt:null,nextCheckAt:null,accounts:[],alerts:[],flags:[]});

/**
 * @typedef {{memberId:string,enrollmentId:string,consentAt:string}} CreditSubject
 * @typedef {{id:string,label:string,type:'revolving'|'installment'|'collection',status:'current'|'past_due'|'collection',reportedOn:string,balanceCents:number|null}} CreditLine
 * @typedef {{memberId:string,enrollmentId:string,id:string,asOf:string,issuedAt:string,accounts:CreditLine[]}} CreditSnapshot
 * @typedef {{now:string,advanced:boolean}} CreditReadOptions
 * @typedef {{readLatest:(binding:CreditSubject, options:CreditReadOptions)=>Promise<CreditSnapshot>}} CreditReader
 * The partner implementation must identity-proof and bind the subscriber during enrollment,
 * operate within its permitted refresh cadence, and map any signed event to a stored enrollment.
 * A provider-issued subject mapping is required before enabling a real adapter.
 */
/** @type {CreditReader} */
const demoReader = {
  async readLatest(binding, {now,advanced}) {
    const start=Date.parse(binding.consentAt);
    const initialAsOf=timestamp(start-28*DAY);
    const scheduledMonth=Math.max(0, Math.floor((Date.parse(now)-start)/(30*DAY)));
    // A second fictional report is available immediately on request, or after 30 days.
    const generation=Math.max(advanced?1:0,scheduledMonth);
    const issuedAt = generation === 0 ? initialAsOf : timestamp(start + (generation - 1) * 30 * DAY);
    const asOf=issuedAt.slice(0,10);
    const account=(id,label,type,status,balanceCents)=>({id,label,type,status,balanceCents,reportedOn:asOf});
    const accounts=[
      account('sample-education','Sample education loan','installment',generation?'past_due':'current',760000),
      account('sample-card','Sample credit card','revolving','current',156900),
      account('sample-original-collection','Sample collections agency','collection','collection',18000),
    ];
    if(generation)accounts.push(account('sample-new-collection','Sample recovery account','collection','collection',9200));
    return {memberId:binding.memberId,enrollmentId:binding.enrollmentId,id:'fixture-'+generation,asOf,issuedAt,accounts};
  }
};
function shortString(s,max){return typeof s==='string'&&s.trim().length>0&&s.length<=max&&!/[\u0000-\u001f]/.test(s);}
function parsedStamp(s){return typeof s==='string' && /T.+(?:Z|[+-]\d{2}:\d{2})$/.test(s) ? Date.parse(s) : NaN;}
function cleanSnapshot(binding,snapshot,now) {
  requireValue(snapshot&&snapshot.memberId===binding.memberId&&snapshot.enrollmentId===binding.enrollmentId,
    502,'Credit provider response did not match the enrolled customer.');
  const issued=parsedStamp(snapshot.issuedAt),today=now.slice(0,10);
  requireValue(shortString(snapshot.id,150)&&day(snapshot.asOf)&&snapshot.asOf<=today&&Number.isFinite(issued)
    && issued <= Date.parse(now) && snapshot.asOf <= timestamp(issued).slice(0,10)
    && Array.isArray(snapshot.accounts) && snapshot.accounts.length <= maxAccounts,
    502,'The credit report date or contents could not be verified.');
  const seen=new Set();
  const accounts=snapshot.accounts.map(row=>{
    requireValue(row&&shortString(row.id,120)&&/^[A-Za-z0-9_-]+$/.test(row.id)&&!['__proto__','constructor','prototype'].includes(row.id)
      &&!seen.has(row.id)&&shortString(row.label,96)&&['revolving','installment','collection'].includes(row.type)
      &&['current','past_due','collection'].includes(row.status)&&day(row.reportedOn)&&row.reportedOn<=snapshot.asOf
      &&(row.balanceCents===null||validCents(row.balanceCents)),502,'The credit provider returned an invalid account summary.');
    seen.add(row.id);
    return {id:row.id,label:row.label.trim(),type:row.type,status:row.status,
      balanceCents:row.balanceCents,reportedOn:row.reportedOn};
  });
  return {id:snapshot.id,asOf:snapshot.asOf,issuedAt:timestamp(issued),accounts};
}
function checkCurrent(row,check,now) {
  const age=Date.parse(now)-Date.parse(check?.at);
  return row.status==='collection' && row.balanceCents!==0 &&
    check?.status==='verified' && !check.disputed && validCents(check.amountCents) && check.amountCents>0 &&
    check.reportedBalance===row.balanceCents && age>=0 && age<=30*DAY;
}
function makeFlags(report, now) {
  const flags = [];
  const reportedIds = new Set(report.accounts.map(account => account.id));
  // An omitted trade line alone does not establish that the outbound bank payment posted.
  const pendingOnly = Object.entries(report.checks)
    .filter(([id, check]) => check.status === 'payment_sent' && !reportedIds.has(id))
    .map(([id, check]) => ({ id, label: check.label || 'Previously reported collection' }));
  for (const row of [...report.accounts, ...pendingOnly]) {
    const base = { accountId: row.id, label: row.label, amountCents: null, verifiedAt: null };
    const check = report.checks[row.id];
    if (row.status === 'past_due' && check?.status !== 'payment_sent') {
      flags.push({ ...base, type: 'past_due', status: 'reported_past_due', reportedOn: row.reportedOn,
        message: 'Reported past due on ' + row.reportedOn + '. Check the current amount needed to bring the account current.' });
      continue;
    }
    if (check?.status !== 'payment_sent' && (row.status !== 'collection' || row.balanceCents === 0)) continue;
    const flag = { ...base, type: 'collection', status: 'needs_verification',
      message: 'Verify the collector, current balance and dispute status before considering a payment.' };
    if (check?.status === 'disputed') {
      flag.status = 'disputed';
      flag.message = 'Marked disputed. Exclude this account from payment suggestions.';
    } else if (check?.status === 'payment_sent') {
      flag.status = 'payment_sent';
      // A renamed trade line must not change which payee can clear this debit.
      flag.label = check.label || row.label;
      flag.sentAt = Number.isFinite(parsedStamp(check.at)) ? check.at : null;
      flag.sentAmountCents = validCents(check.sentAmountCents) && check.sentAmountCents > 0 ? check.sentAmountCents : null;
      flag.disputed = check.disputed === true;
      flag.message = 'You marked a payment sent. Check your bank and collector for settlement before considering another payment.' +
        (flag.disputed ? ' You also marked the debt disputed.' : '');
    } else if (checkCurrent(row, check, now)) {
      flag.status = 'verified';
      flag.amountCents = check.amountCents;
      flag.verifiedAt = check.at;
      flag.message = 'You verified the collector and payoff. Check the cash plan before considering a payment.';
    }
    flags.push(flag);
  }
  return flags;
}
function render(row,now) {
  if(!row)return empty();
  const p=JSON.parse(row.projection);
  return {...empty(),connected:true,mode:'demo',provider:name,alertsEnabled:Boolean(row.alerts_enabled),asOf:p.asOf,
    lastCheckedAt:row.last_checked_at,nextCheckAt:row.next_check_at,
    accounts:p.accounts.map(a=>({...a,verified:checkCurrent(a,p.checks[a.id],now)})),alerts:p.alerts,flags:makeFlags(p,now)};
}
export function reconcileCreditSnapshot(previous, incoming, binding, alertsEnabled, now) {
  const next=cleanSnapshot(binding,incoming,now);
  if(previous.reportId===next.id || (previous.asOf && (next.asOf<previous.asOf || next.issuedAt<=previous.reportTime)))return previous;
  const history=new Map(previous.accounts.map(a=>[a.id,a]));
  const alerts=[];
  const checks = {};
  for (const [id, check] of Object.entries(previous.checks)) {
    if (check.status === 'payment_sent') {
      checks[id] = { ...check, label: check.label || history.get(id)?.label || 'Previously reported collection' };
    }
  }
  for(const row of next.accounts) {
    const old=history.get(row.id), check=previous.checks[row.id];
    // Keep disputes, but never transfer verification to another collector
    // with a reused account ID or a different balance.
    if(check && old?.status==='collection' && row.status==='collection' &&
       (check.status==='disputed' || (check.status==='verified' && old.label===row.label &&
         old.type===row.type && check.reportedBalance===row.balanceCents))) checks[row.id]=check;
    if(!previous.reportId || !alertsEnabled || old?.status===row.status)continue;
    const kind=row.status==='collection'?'new_collection':row.status==='past_due'?'past_due':null;
    if(kind)alerts.push({id:next.id+'|'+row.id+'|'+kind,accountId:row.id,kind,label:row.label,reportedOn:row.reportedOn,
      message:kind==='past_due'?'Account newly reported past due. Verify the current statement.':'A collection was newly reported. Review the creditor and amount.'});
  }
  return {reportId:next.id,reportTime:next.issuedAt,asOf:next.asOf,accounts:next.accounts,checks,alerts:[...alerts,...previous.alerts].slice(0,maxAlerts)};
}
const find=(db,id)=>db.prepare('SELECT * FROM credit_monitors WHERE member_id=?').bind(id).first();
const binding=row=>({memberId:row.member_id,enrollmentId:row.enrollment_id,consentAt:row.consent_at});
async function refreshOne(db,row,{advance=false,now}) {
  requireValue(row.provider===demoProvider,503,'The selected credit provider is unavailable.');
  const party=binding(row);
  const incoming=await demoReader.readLatest(party,{now,advanced:advance||row.demo_advanced===1});
  const out=reconcileCreditSnapshot(JSON.parse(row.projection),incoming,party,Boolean(row.alerts_enabled),now);
  // Deletion/re-enrollment during a read cannot resurrect consent or import an old report.
  const write = await db.prepare(`UPDATE credit_monitors SET projection=?,demo_advanced=?,last_checked_at=?,next_check_at=?,
    updated_version=updated_version+1 WHERE member_id=? AND enrollment_id=? AND updated_version=?`)
    .bind(JSON.stringify(out),advance?1:row.demo_advanced,now,timestamp(Date.parse(now)+DAY),
      row.member_id,row.enrollment_id,row.updated_version).run();
  requireValue(write.meta.changes === 1, 409, 'The credit enrollment or report changed. Refresh and retry.');
  return render(await find(db, row.member_id), now);
}
export async function refreshCreditMonitors(env,nowISO=new Date().toISOString()) {
  const db=memberDb(env);
  const {results}=await db.prepare('SELECT * FROM credit_monitors WHERE next_check_at<=? ORDER BY next_check_at,member_id LIMIT 24').bind(nowISO).all();
  let refreshed=0,failed=0;
  for(const row of results){
    try {await refreshOne(db,row,{now:nowISO});refreshed++;}
    catch (error) {
      // A concurrent refresh or withdrawal superseded this job.
      if (error instanceof RequestError && error.code === 409) continue;
      failed++;
      await db.prepare('UPDATE credit_monitors SET next_check_at=? WHERE member_id=? AND enrollment_id=? AND updated_version=?')
        .bind(timestamp(Date.parse(nowISO)+60*60000),row.member_id,row.enrollment_id,row.updated_version).run();
    }
  }
  return {refreshed,failed};
}
export async function creditStatus(env,memberId,nowISO=new Date().toISOString()){
  return render(await find(memberDb(env),memberId),nowISO);
}
export async function creditPlanContext(env,memberId,nowISO=new Date().toISOString()){
  const result=await creditStatus(env,memberId,nowISO);
  return {connected:result.connected,mode:result.mode,asOf:result.asOf,flags:result.flags};
}
async function readBody(request){
  const reader=request.body?.getReader();
  if(!reader)return {};
  const chunks=[];let n=0;
  for(;;){
    const v=await reader.read();if(v.done)break;n+=v.value.length;
    if(n>2048){await reader.cancel();throw new RequestError(413,'Credit action is too large.');}
    chunks.push(v.value);
  }
  try {const v=JSON.parse(await new Blob(chunks).text());if(v&&typeof v==='object'&&!Array.isArray(v))return v;}catch{}
  throw new RequestError(400,'Send a credit action as a JSON object.');
}
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store'}});

export async function handleCredit(request,env,memberId) {
  const now=new Date().toISOString(),db=memberDb(env),path=new URL(request.url).pathname;
  const row=await find(db,memberId);
  if(request.method==='GET'&&path==='/api/credit/status')return json(render(row,now));
  requireValue(request.method==='POST',405,'Unsupported credit request.');
  const data=await readBody(request);
  if(path==='/api/credit/enroll'){
    requireValue(data.mode==='demo'&&data.consent===true&&typeof data.alertsEnabled==='boolean',
      400,'Explicit consent is required to monitor this fictional credit profile.');
    if(!row){
      const enrollmentId=crypto.randomUUID();
      const subject={memberId,enrollmentId,consentAt:now};
      const snap=await demoReader.readLatest(subject,{now,advanced:false});
      const base=reconcileCreditSnapshot(projection(),snap,subject,data.alertsEnabled,now);
      await db.prepare(`INSERT INTO credit_monitors(member_id,enrollment_id,provider,consent_at,alerts_enabled,projection,last_checked_at,next_check_at)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(member_id) DO NOTHING`)
        .bind(memberId,enrollmentId,demoProvider,now,Number(data.alertsEnabled),JSON.stringify(base),now,timestamp(Date.parse(now)+DAY)).run();
    }
    return json(render(await find(db,memberId),now));
  }
  if(path==='/api/credit/disconnect'){
    // Opt-out removes the enrollment, saved summaries, alerts and verification data in one operation.
    if(row)await db.prepare('DELETE FROM credit_monitors WHERE member_id=? AND enrollment_id=?').bind(memberId,row.enrollment_id).run();
    return json(render(await find(db,memberId),now));
  }
  requireValue(row,409,'Enroll this household before checking its credit data.');
  if(path==='/api/credit/refresh'||path==='/api/credit/demo-update'){
    return json(await refreshOne(db,row,{advance:path.endsWith('/demo-update'),now}));
  }
  const p=JSON.parse(row.projection); let enabled=row.alerts_enabled;
  if(path==='/api/credit/alerts'){
    requireValue(typeof data.enabled==='boolean',400,'Choose whether to enable in-app credit alerts.');
    enabled=Number(data.enabled);
  } else if (path === '/api/credit/verify' || path === '/api/credit/payment-sent') {
    const account=p.accounts.find(a=>a.id===data.accountId&&a.status==='collection');
    requireValue(account,404,'The requested collection is not present in this household.');
    const previous = p.checks[account.id];
    if (path === '/api/credit/payment-sent') {
      if (previous?.status !== 'payment_sent') {
        requireValue(checkCurrent(account, previous, now), 409, 'Verify this collection before marking a payment sent.');
        const sentAmount = data.sentAmountCents ?? null;
        requireValue(sentAmount === null || (validCents(sentAmount) && sentAmount > 0), 400, 'Enter the amount actually sent.');
        p.checks[account.id] = { status: 'payment_sent', at: now, sentAmountCents: sentAmount, label: account.label };
      }
    } else if (data.disputed === true) {
      // Opening a dispute does not return money already committed to a payment.
      p.checks[account.id] = previous?.status === 'payment_sent' && data.paymentDidNotSettle !== true
        ? { ...previous, disputed: true } : { status: 'disputed', at: now };
    } else {
      requireValue(previous?.status !== 'payment_sent' || data.paymentDidNotSettle === true,
        409, 'Confirm the previous payment did not settle before considering a new payment.');
      requireValue(account.balanceCents!==0&&data.verifiedCreditor===true&&data.disputed===false&&validCents(data.verifiedBalanceCents)&&data.verifiedBalanceCents>0,
        400,'Confirm the collector and the current positive payoff, and resolve any dispute first.');
      p.checks[account.id]={status:'verified',amountCents:data.verifiedBalanceCents,reportedBalance:account.balanceCents,at:now};
    }
  } else throw new RequestError(404,'Unknown credit action.');
  const result=await db.prepare('UPDATE credit_monitors SET projection=?,alerts_enabled=?,updated_version=updated_version+1 WHERE member_id=? AND enrollment_id=? AND updated_version=?')
    .bind(JSON.stringify(p),enabled,memberId,row.enrollment_id,row.updated_version).run();
  requireValue(result.meta.changes===1,409,'The report changed. Refresh and retry this action.');
  return json(render(await find(db,memberId),now));
}
