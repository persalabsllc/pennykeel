import {paymentPracticeRequest} from './autopay.mjs';
import {editGoals,publicGoals} from './goals.mjs';
import {loadWorkspace,saveWorkspace,liveInputs,checkpoint,pilotRequest} from './pilot.mjs';
import {alertCenter,alertRequest,receiveBankNotice,reservePush,deliverReserved} from './alerts.mjs';
import {finishChallenge, manageMfa} from './mfa.mjs';
import {handleIdentity} from './identity.mjs';
import { analystStatus, requestBriefing, requestChat, setAnalystPrivacy } from './analyst.mjs';
import { buildAdvice } from './advisory.mjs';
import {paydayReport,recordPayday} from './payday-receipt.mjs';
import { paycheckPlan } from './paycheck.mjs';
import { bankLifetime } from '../public/bank-refresh.mjs';
import { materializeRecurring, householdDay } from './recurring.mjs';
import { connectSandbox, refreshSandbox } from './providers.mjs';
import { handlePlaid, readLinkedBalances } from './plaid.mjs';
import { getBankFeed, syncBankFeed, simulateBankActivity, setBankMatch } from './transactions.mjs';
import { handleCredit, creditPlanContext } from './credit.mjs';
import { handleBilling, handleBillingWebhook, paidAccessRequired, canUseFinance } from './billing.mjs';
import { RequestError, addEvent, assertThat, authenticate, currentUser, expireCookie, getSnapshot, isSampleAccount,
  limitRequests, memberDb, saveSnapshot, signOut } from './store.mjs';

const centsMax = 100000000000;
const json = (body, status=200, headers={}) => Response.json(body, {status, headers:{
  'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff', ...headers
}});
function money(value, label, positive=false) {
  assertThat(Number.isSafeInteger(value) && value >= (positive ? 1 : 0) && value <= centsMax, 400, 'Check '+label+' in whole cents.');
  return value;
}
function choice(value, choices, label) {
  assertThat(choices.includes(value), 400, 'Choose a valid '+label+'.');
  return value;
}
function flag(value, label) {
  assertThat(typeof value === 'boolean', 400, 'Check the '+label+' setting.');
  return value;
}
function label(value, field, optional=false, max=120) {
  assertThat(typeof value === 'string' && (optional || value.trim()) && value.trim().length<=max
    && !/[\x00-\x1F]/.test(value), 400, 'Check '+field+'.');
  return value.trim();
}
function calendar(value,description="bill date") {
  const day = typeof value==='string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value+'T00:00:00Z');
  assertThat(day && Number.isFinite(day.valueOf()) && day.toISOString().slice(0,10)===value, 400, 'Enter the '+description+' as YYYY-MM-DD.');
  return value;
}
function verifyPost(request) {
  const origin = request.headers.get('origin');
  assertThat(origin ? origin === new URL(request.url).origin : request.headers.get('sec-fetch-site')==='same-origin',
    403, 'Submit changes from the signed-in application.');
  assertThat(request.headers.get('content-type')?.split(';')[0].trim()==='application/json', 415, 'Send a JSON request.');
  assertThat(Number(request.headers.get('content-length') || 0)<=32768, 413, 'This request is too large.');
}
async function payload(request) {
  const reader=request.body?.getReader();
  assertThat(reader,400,'Send a JSON object.');
  const chunks=[]; let length=0;
  for (;;) {
    const {done,value}=await reader.read();
    if(done) break;
    length+=value.byteLength;
    if(length>32768) { await reader.cancel(); throw new RequestError(413,'This request is too large.'); }
    chunks.push(value);
  }
  let data;
  try { data=JSON.parse(await new Blob(chunks).text()); }
  catch { throw new RequestError(400,'Send a valid JSON object.'); }
  assertThat(data && typeof data==='object' && !Array.isArray(data),400,'Send a JSON object.');
  return data;
}
function saveProfile(state, f) {
  const horizon=f.horizonDays??state.profile.horizonDays;
  assertThat(Number.isInteger(horizon)&&horizon>=1&&horizon<=365,400,'Set a planning horizon of 1 to 365 days.');
  const zone=f.timeZone ?? state.profile.timeZone ?? 'UTC';
  assertThat(typeof zone==='string' && zone.length>0 && zone.length<=64,400,'Check your household time zone.');
  let timeZone;
  try { timeZone=new Intl.DateTimeFormat('en-US',{timeZone:zone}).resolvedOptions().timeZone; }
  catch { throw new RequestError(400,'Choose a supported IANA time zone.'); }
  if(state.coach?.essentials) assertThat(horizon===state.profile.horizonDays && f.essentialsCents===state.profile.essentialsCents,
    409,'Your living costs are split into categories. Reload the plan and use Essentials to edit them.');
  state.profile={nextPayday:f.nextPayday===undefined?state.profile.nextPayday??null:(f.nextPayday?calendar(f.nextPayday):null),timeZone,name:label(f.name,'household name',true),essentialsCents:f.essentialsCents===null?null:money(f.essentialsCents,'essential expenses'),
    cushionCents:money(f.cushionCents,'checking cushion'),horizonDays:horizon,goal:choice(f.goal,['stability','balanced','growth'],'goal')};
}
// Keep these fields in the current household, separate from any external
// provider or account profile. Live workspaces are sealed by saveWorkspace.
function clearExpectedPay(state) {
  if(state.coach?.income) {
    state.coach.income=null;
    state.coach.version++;
  }
}
function saveCoach(state,f,now) {
  const {source,primaryAccountId,confirmed}=state.planning;
  const coach=state.coach??{version:0,personal:null,essentials:null,income:null};
  assertThat(source && primaryAccountId && confirmed && f.expectedSource===source && f.expectedChecking===primaryAccountId &&
    f.expectedPayday===(state.profile.nextPayday??null) && f.version===coach.version,
    409,'Your plan changed. Reload PennyKeel before saving these details.');
  const tab=choice(f.tab,['about','essentials','income'],'section');
  const row=f[tab==='about'?'personal':tab];
  assertThat((tab==='income' && row===null) || (row && typeof row==='object' && !Array.isArray(row)),400,'Check your entries.');
  const text=(key,size)=>label(row[key]??'',key,true,size);
  if(tab==='about') {
    const changingJobs=flag(row.changingJobs,'job change');
    assertThat(row.commuteMiles==null || (Number.isInteger(row.commuteMiles) && row.commuteMiles>=0 && row.commuteMiles<=1000),
      400,'Enter your one-way commute in whole miles.');
    coach.personal={
      nickname:text('nickname',32),tone:choice(row.tone,['casual','warm','direct'],'tone'),
      employer:text('employer',70),changingJobs,nextEmployer:changingJobs?text('nextEmployer',70):'',
      changeDate:changingJobs && row.changeDate?calendar(row.changeDate,'job change date'):null,
      payType:choice(row.payType,['regular','draw','variable','multiple'],'pay type'),
      commuteMiles:row.commuteMiles??null,priority:text('priority',140),commitments:text('commitments',140)
    };
  } else if(tab==='essentials') {
    assertThat(f.expectedEssentials===(state.profile.essentialsCents??null),409,'Your essentials changed. Reopen your budget.');
    const gasCents=money(row.gasCents,'gas'),groceriesCents=money(row.groceriesCents,'groceries'),otherCents=money(row.otherCents,'other essentials');
    state.profile.essentialsCents=money(gasCents+groceriesCents+otherCents,'total essentials');
    coach.essentials={gasCents,groceriesCents,otherCents};
  } else if(row===null) coach.income=null;
  else {
    const date=calendar(row.date,'expected payday'),followingDate=calendar(row.followingDate,'following payday');
    const today=householdDay(now,state.profile.timeZone);
    assertThat(date>=today && date<followingDate && Date.parse(followingDate)-Date.parse(today)<90*86400000,
      400,'Choose a payday starting today or later and a following payday within the 90-day forecast.');
    const baseCents=money(row.baseCents,'take-home pay'),commissionCents=money(row.commissionCents,'commission'),otherCents=money(row.otherCents,'other pay');
    const total=money(baseCents+commissionCents+otherCents,'total expected pay',true);
    const lowCents=row.lowCents==null?null:money(row.lowCents,'low estimate');
    const highCents=row.highCents==null?null:money(row.highCents,'high estimate');
    assertThat((lowCents??total)<=total && (highCents??total)>=total,400,'The expected take-home pay must fit inside the range.');
    coach.income={date,followingDate,label:text('label',70),baseCents,commissionCents,otherCents,lowCents,highCents};
    state.profile.nextPayday=date;
  }
  coach.version++;
  state.coach=coach;
}
function populate(state,now) {
  try { materializeRecurring(state,now); }
  catch(error) {
    if(error instanceof RangeError) throw new RequestError(409,error.message);
    throw error;
  }
}
function updateTemplate(state,f,now,create) {
  const previous=create?null:state.billTemplates.find(t=>t.id===f.id);
  if(!create) assertThat(previous,404,'Monthly bill not found.');
  if(create) {
    assertThat(f.id===undefined && f.status==='open' && f.reflected===false,400,'Start a monthly bill as open. Reconcile an existing payment on its occurrence.');
    assertThat(state.billTemplates.length<100,400,'This workspace supports up to 100 monthly bills.');
  }
  const disable=previous && f.enabled===false;
  const template=disable ? {...previous,enabled:false,revision:previous.revision+1} : {
    ...billSource(state,f,previous),id:previous?.id||crypto.randomUUID(),label:label(f.label,'monthly bill name'),
    amountCents:money(f.amountCents,'monthly bill amount',true),firstDueDate:calendar(create?f.dueDate:f.firstDueDate),
    priority:choice(f.priority,['essential','normal'],'bill priority'),provider:'portal',
    amountMode:choice(f.amountMode,['fixed','variable'],'amount type'),verified:flag(f.verified,'bill verification'),
    enabled:create?true:flag(f.enabled,'schedule'),revision:(previous?.revision||0)+1
  };
  assertThat(!state.billTemplates.some(t=>t.id!==template.id && t.label.trim().toLowerCase()===template.label.toLowerCase()),
    409,'A monthly bill already has this name.');
  if(previous) {
    // Preserve evidence of an earlier occurrence. Regenerate only untouched future estimates.
    state.bills=state.bills.filter(b=>b.templateId!==template.id || b.status!=='open' || b.reflected ||
      b.manualOverride===true || b.dueDate<=householdDay(now,state.profile.timeZone) || state.evidenceBillIds?.includes(b.id));
    state.billTemplates=state.billTemplates.map(t=>t.id===template.id?template:t);
  } else state.billTemplates.push(template);
  populate(state,now);
  if(disable) return 'Monthly schedule paused.';
  return create?'Monthly bill created.':
    'Monthly bill terms updated.';
}
function updateBill(state,f) {
  const previous=f.id===undefined ? null : state.bills.find(b=>b.id===f.id);
  if(f.id!==undefined) assertThat(previous,404,'Bill not found.');
  assertThat(!previous || !state.receipts?.some(r=>r.billId===previous.id),409,'A historical receipt is attached to this bill.');
  if(f.remove===true) {
    assertThat(previous,400,'Select a bill to remove.');
    // Another tab can edit a bill without changing its ID while confirmation is open.
    if (f.expected !== undefined) {
      assertThat(f.expected && ['label','amountCents','dueDate','status','reflected'].every(
        key => previous[key] === f.expected[key]),409,
        'This bill changed. Reload the register and check it again before deleting.');
    }
    if(previous.templateId) {
      state.skippedRecurringIds ||= [];
      state.skippedRecurringIds.push(previous.id);
    }
    state.bills=state.bills.filter(b=>b.id!==previous.id);
    return 'Bill removed.';
  }
  assertThat(!!previous||state.bills.length<500,400,'This workspace supports up to 500 bill occurrences.');
  const b={...billSource(state,f,previous),id:previous?.id||crypto.randomUUID(),label:label(f.label,'bill name'),amountCents:money(f.amountCents,'bill amount',true),
    dueDate:calendar(f.dueDate),priority:choice(f.priority,['essential','normal'],'bill priority'),
    status:choice(f.status,['open','scheduled','issued','submitted','paid'],'payment status'),
    reflected:flag(f.reflected,'balance reconciliation'),provider:'portal',
    verified:flag(f.verified,'bill verification')};
  assertThat(!state.bills.some(x=>x.id!==b.id && x.label.trim().toLowerCase()===b.label.toLowerCase()&&x.dueDate===b.dueDate),
    409,'A bill with this name and due date already exists.');
  if(previous?.templateId) Object.assign(b,{
    templateId:previous.templateId,templateRevision:previous.templateRevision,occurrenceMonth:previous.occurrenceMonth,
    manualOverride:true,requiresReview:!b.verified
  });
  if(previous) state.bills=state.bills.map(x=>x.id===previous.id?b:x);
  else state.bills.push(b);
  return previous?'Bill updated.':'Bill added.';
}

function billSource(state,f,previous) {
  const source=choice(f.bankSource??previous?.bankSource??state.planning.source,state.planning.source==='live'?['live']:['sample','plaid'],'bill funding source');
  const accountId=f.bankAccountId??previous?.bankAccountId??(state.planning.source===source?state.planning.primaryAccountId:null);
  if(accountId!==null) label(accountId,'funding account');
  if(source==='live') assertThat(accountId===state.planning.primaryAccountId,400,'Use the checking account selected for this review.');
  const alias=f.bankMerchant??previous?.bankMerchant;
  return {bankSource:source,bankAccountId:accountId,
    ...(alias?{bankMerchant:label(alias,'statement merchant',false,160)}:{}),
    ...(f.creditAccountId||previous?.creditAccountId?{creditAccountId:label(f.creditAccountId??previous.creditAccountId,'credit account')}: {})};
}
function publicState(state,accounts,feed) {
  const {profile,bills,billTemplates,planning,connection,decision,activity,coach}=state;
  return {profile,bills,billTemplates,planning,connection,decision,activity,accounts,coach,goals:publicGoals(state),paydayReport:paydayReport(state,feed,decision)};
}
function scopedAccounts(raw,planning) {
  return raw.filter(a=>a.kind==='checking' && a.id===planning.primaryAccountId ||
    a.kind==='savings' && planning.savingsAccountIds.includes(a.id));
}
async function planningInputs(env,id,state,{refresh=false,now,...liveOptions}) {
  const {planning}=state;
  const source=planning.source;
  if(!source || source==='sample'&&!state.connection.enabled) return {accounts:[],feed:null};
  if(source==='live') return liveInputs(env,id,state,refresh,now,liveOptions);
  const accountRows=source==='sample'?state.accounts:await readLinkedBalances(env,id,refresh);
  if(!accountRows.length || !accountRows.some(a=>a.id===planning.primaryAccountId)) return {accounts:[],feed:null};
  const feed=await (refresh?syncBankFeed:getBankFeed)(env,id,state,{source,nowISO:now});
  const accounts=scopedAccounts(accountRows,planning).map(a=>source==='sample'?{...a,
    availableCents:a.availableCents+(feed.sampleBalanceAdjustments?.[a.id]||0)}:a);
  return {accounts,feed};
}
function projectBills(state,now) {
  // Generate all obligations through both month-end and the pay window even on short planning horizons.
  const original=state.profile.horizonDays, today=householdDay(now,state.profile.timeZone);
  const paydayDays=state.profile.nextPayday?Math.ceil((Date.parse(state.profile.nextPayday)-Date.parse(today))/86400000):0;
  state.profile.horizonDays=Math.max(original,31,Math.min(365,paydayDays));
  try {populate(state,now);} finally {state.profile.horizonDays=original;}
}
async function planSnapshot(env,id,state,now,{refresh=false,...liveOptions}={}) {
  projectBills(state,now);
  const {accounts,feed}=await planningInputs(env,id,state,{refresh,now,...liveOptions});
  const live=state.planning.source==='live';
  if(live && refresh) now=new Date(Math.max(Date.now(),Date.parse(now))).toISOString();
  const credit=live?null:await creditPlanContext(env,id,now);
  const plan=await buildAdvice({state,accounts,feed,credit,now});
  // The hypothetical deposit can only enter a preview after the funded
  // decisions have been finalized using current checking.
  if(plan.forecast && plan.status==='ready' && !plan.paydayReview && !plan.creditHoldReasons.length) {
    const preview=paycheckPlan(plan,state,feed,reason=>{plan.paycheckHold=reason;});
    if(preview) plan.paycheck=preview;
  }
  return {accounts,feed,plan};
}
function bankIsCurrent(source,now,checking,feed) {
  return bankLifetime({source,asOf:now,observedAt:checking?.observedAt,availableCents:checking?.availableCents,
    transactionsSyncedAt:feed?.asOf,providerUpdatedAt:feed?.providerUpdatedAt},feed)>0;
}
export async function runForTenant(env, memberId, {automatic=false, nowISO, begin, origin, background, hook, alertsOnly=false}={}) {
  const db=memberDb(env);
  if(paidAccessRequired(env) && !await canUseFinance(env,memberId)) {
    if(automatic) return null;
    throw new RequestError(402,'An active test subscription is required.');
  }
  const now=nowISO||new Date().toISOString();
  const {revision,state}=await loadWorkspace(env,db,memberId,now,origin);
  const noticeOnly=!!hook || alertsOnly;
  if(noticeOnly) {
    if(state.planning.source!=='live' || !state.history || !state.notices?.push) return null;
    if(hook) {
      if(!state.notices.push.registered || state.access.itemId!==hook.itemId ||
        state.notices.hooks?.includes(hook.id)) return null;
      state.notices.hooks=[hook.id,...(state.notices.hooks||[])].slice(0,40);
      if(hook.kind==='error') {
        state.readFailed=true;
        delete state.bankRetryUntil;
        state.accounts=state.accounts.map(a=>({...a,observedAt:null,currentCents:null,availableCents:null}));
      }
    }
  }
  if(begin) assertThat(begin===state.planning.source && !state.reviewTrial && !state.history,409,'Review already started or accounts changed.');
  if(!state.planning.source || state.planning.source==='sample'&&!state.connection.enabled) {
    if(automatic) return null;
    throw new RequestError(409,'Select a connected funding source.');
  }
  if(background) {
    const {source,primaryAccountId,confirmed}=state.planning;
    assertThat(confirmed && primaryAccountId && background.source===source &&
      background.primaryAccountId===primaryAccountId,409,'The selected checking account changed.');
    // Another tab or the scheduled review may have already refreshed it.
    const {accounts,feed}=await planningInputs(env,memberId,state,{now});
    const checking=accounts.find(a=>a.id===primaryAccountId);
    if(bankIsCurrent(source,now,checking,feed)) return;
    // Bound overlapping requests from tabs, reloads and an incomplete first import.
    await limitRequests(db,'background-review/'+memberId,45,1);
  }
  if(!automatic) await limitRequests(db,'review/'+memberId,3600,60);
  if(state.planning.source==='sample') state.accounts=refreshSandbox(state.accounts,now);
  const {accounts,plan,feed}=await planSnapshot(env,memberId,state,now,{
    refresh:!noticeOnly || hook?.kind==='sync',activityOnly:!!hook,
    retryWhileOpen:!automatic && !begin && !noticeOnly
  });
  recordPayday(state,feed,plan);
  state.decision=null;
  if(!noticeOnly) {
    addEvent(state,now,automatic?'Scheduled cash-flow review completed.':'Cash-flow review completed.');
    await checkpoint(env,memberId,state,plan,plan.asOf||now,begin);
  }
  const job=await reservePush(env,state,plan,feed);
  if(!alertsOnly || job) await saveWorkspace(env,db,memberId,revision,state);
  // A push service outage must not turn a committed bank update into a failed sync.
  if(job) await deliverReserved(env,memberId,origin,job).catch(()=>{});
  return publicState({...state,decision:plan},accounts,feed);
}
async function selectPlan(env,id,state,f) {
  assertThat(f.confirmed===true,400,'Confirm that the bills, funding accounts and expenses for this source have been reviewed.');
  const source=choice(f.source,['sample','plaid'],'planning source');
  const rows=source==='plaid'?await readLinkedBalances(env,id,false):state.connection.enabled?state.accounts:[];
  const checking=rows.find(a=>a.id===f.primaryAccountId && a.kind==='checking');
  const savings=f.savingsAccountIds??[];
  assertThat(checking && Array.isArray(savings) && new Set(savings).size===savings.length &&
    savings.every(id=>rows.some(a=>a.kind==='savings' && a.id===id)),400,'Select linked USD checking and savings accounts.');
  state.planning={source,primaryAccountId:checking.id,savingsAccountIds:savings,confirmed:true};
}
async function dispatch(request,env) {
  const url=new URL(request.url), path=url.pathname, db=memberDb(env);
  assertThat(['GET','POST'].includes(request.method),405,'Method unavailable.');
  if(path==='/api/billing/webhook' && request.method==='POST') return handleBillingWebhook(request,env);
  if(path==='/api/alerts/plaid' && request.method==='POST') {
    await receiveBankNotice(env,request,runForTenant);
    return json({ok:true});
  }
  if(request.method==='POST') verifyPost(request);
  if(path==='/api/session' && request.method==='GET') return json({user:await currentUser(db,request),mode:'advisory'});
  if(path.startsWith('/api/auth/') && request.method==='POST') {
    if(path==='/api/auth/signout') {
      await signOut(db,request);
      return json({user:null,mode:'advisory'},200,{'Set-Cookie':expireCookie()});
    }
    if(path==='/api/auth/mfa') {
      const result=await finishChallenge(env,db,request,await payload(request));
      return json({user:result.user,mode:'advisory'},200,{'Set-Cookie':result.cookie});
    }
    assertThat(['/api/auth/signup','/api/auth/signin'].includes(path),404,'Route not found.');
    const result=await authenticate(db,request,await payload(request),path==='/api/auth/signup');
    if(result.mfaRequired) return json({user:null,mode:'advisory',mfaRequired:true,challenge:result.challenge});
    return json({user:result.user,mode:'advisory'},200,{'Set-Cookie':result.cookie});
  }
  const user=await currentUser(db,request);
  assertThat(user,401,'Sign in to continue.');
  // A shared session cookie may change while an older tab is still open.
  const expectedMember=request.headers.get('x-pennykeel-member');
  assertThat(expectedMember===null || expectedMember===user.id,401,'Your sign-in changed. Sign in again.');
  if(path==='/api/account/profile') return handleIdentity(request,env,user,request.method==='POST'?await payload(request):undefined);
  if(path==='/api/security/mfa'||path.startsWith('/api/security/mfa/')) {
    if(path==='/api/security/mfa/disable' && request.method==='POST')
      assertThat(!(await getSnapshot(db,user.id)).state.privateBank,409,'Erase the private review in Accounts before disabling two-step sign-in.');
    const {sessionCookie,...status}=await manageMfa(env,db,user,request,request.method==='POST'?await payload(request):undefined);
    return json(status,200,sessionCookie?{'Set-Cookie':sessionCookie}:{});
  }
  if(path.startsWith('/api/billing/')) return handleBilling(request,env,user.id);
  if(['/api/mandate','/api/deposit'].includes(path)) throw new RequestError(410,'This planner supports read-only recommendations.');
  if(paidAccessRequired(env) && !await canUseFinance(env,user.id)) {
    const revoke=request.method==='POST' && ['/api/disconnect','/api/plaid/disconnect','/api/credit/disconnect','/api/pilot/erase'].includes(path);
    assertThat(revoke,402,'An active test subscription is required.');
  }
  if(path==='/api/pilot'||path.startsWith('/api/pilot/'))
    return json(await pilotRequest(env,db,user,url,request.method==='POST'?await payload(request):null,runForTenant));
  if(path==='/api/autopay/practice') {
    assertThat(expectedMember===user.id,401,'Reopen payment practice after signing in.');
    return json(await paymentPracticeRequest(db,user.id,request.method==='POST'?await payload(request):null));
  }
  if(path.startsWith('/api/credit/')) return handleCredit(request,env,user.id);
  if(path.startsWith('/api/plaid/')) {
    if(path==='/api/plaid/disconnect' && request.method==='POST') {
      const {revision,state}=await getSnapshot(db,user.id);
      if(state.planning.source==='plaid') {
        clearExpectedPay(state);
        if(state.analystPrivacy?.mode!=='off') delete state.analystPrivacy;
        state.planning={source:null,primaryAccountId:null,savingsAccountIds:[],confirmed:false};
        state.decision=null;
        await saveSnapshot(db,user.id,revision,state);
      }
    }
    return handlePlaid(request,env,user.id);
  }
  if(path==='/api/run' && request.method==='POST') return json(await runForTenant(env,user.id,{origin:url.origin}));
  if(path==='/api/bank/update' && request.method==='POST') {
    const {source,primaryAccountId}=await payload(request);
    await runForTenant(env,user.id,{origin:url.origin,background:{source,primaryAccountId}});
    return json({ok:true});
  }
  if(['/api/analyst','/api/analyst/privacy','/api/analyst/chat'].includes(path) && request.method==='POST') {
    assertThat(expectedMember===user.id,401,'Reopen your plan before requesting AI help.');
    const form=await payload(request);
    // Rebuild from saved data, including after the network round trip. A concurrent
    // disconnect, source change or expired balance invalidates this request.
    const readPlan=async()=>{
      const at=new Date().toISOString();
      const current=await loadWorkspace(env,db,user.id,at,url.origin);
      // Evaluating a plan projects recurring bills in memory. Saving a privacy
      // preference must not change the bill register.
      const bills=current.state.bills;
      const {plan,feed}=await planSnapshot(env,user.id,current.state,at);
      current.state.bills=bills;
      assertThat((await currentUser(db,request))?.id===user.id,401,'Your session ended. Please sign in again.');
      return {...current,plan,feed};
    };
    if(path==='/api/analyst/privacy') {
      const context=await readPlan();
      await setAnalystPrivacy(env,user,context,form);
      await saveWorkspace(env,db,user.id,context.revision,context.state);
      return json({analyst:await analystStatus(env,user,{...context,revision:context.revision+1})});
    }
    if(path==='/api/analyst/chat') return json(await requestChat(env,db,user,form,readPlan));
    return json(await requestBriefing(env,db,user,form,readPlan));
  }
  const now=new Date().toISOString();
  const {revision,state}=await loadWorkspace(env,db,user.id,now,url.origin);
  const live=state.planning.source==='live';
  if(path==='/api/alerts' && request.method==='POST') {
    return json(await alertRequest(env,db,user.id,url.origin,{state,revision},await payload(request),
      ()=>planSnapshot(env,user.id,state,now)));
  }
  if(request.method==='POST' && (live||state.privateBank))
    assertThat(live && ['/api/profile','/api/coach','/api/goals','/api/payday','/api/refresh','/api/bills','/api/templates','/api/bank/match'].includes(path),409,'Finish the private bank review in Accounts first.');
  if(state.reviewTrial && path==='/api/planning') throw new RequestError(409,'Erase your practice review before switching accounts.');
  if(live && path==='/api/bank/feed' && request.method==='GET') {
    projectBills(state,now);
    return json((await liveInputs(env,user.id,state,false,now)).feed);
  }
  projectBills(state,now);
  if(request.method==='GET') {
    if(path==='/api/bank/feed') return json(await getBankFeed(env,user.id,state,{source:choice(url.searchParams.get('source')||state.planning.source,['sample','plaid'],'bank source'),nowISO:now}));
    assertThat(['/api/state','/api/plan'].includes(path),404,'Route not found.');
    const {accounts,plan,feed}=await planSnapshot(env,user.id,state,now);
    state.decision=plan;
    if(path==='/api/plan') return json(plan);
    const analyst=await analystStatus(env,user,{state,revision,plan,feed});
    return json({...publicState(state,accounts,feed),analyst,alerts:await alertCenter(state,plan,feed)});
  }
  const f=await payload(request);
  if(live && path==='/api/bank/match') {
    const {feed}=await liveInputs(env,user.id,state,false,now);
    const row=feed.matches.find(m=>m.billId===f.billId);
    assertThat(typeof f.transactionId==='string' && row?.reviewIds.includes(f.transactionId),400,'Choose a flagged bank transaction for this bill.');
    state.feedCache.choices[f.transactionId]=f.billId;
    await saveWorkspace(env,db,user.id,revision,state);
    return json({ok:true});
  }
  if(path.startsWith('/api/bank/')) {
    const source=choice(f.source??state.planning.source,['sample','plaid'],'bank source');
    const opts={...f,source,nowISO:now};
    if(path==='/api/bank/sync') return json(await syncBankFeed(env,user.id,state,opts));
    if(path==='/api/bank/match') return json(await setBankMatch(env,user.id,state,opts));
    if(path==='/api/bank/sample-event') {
      assertThat(source==='sample' && state.planning.source==='sample',409,'Select the sample source for demo events.');
      return json(await simulateBankActivity(env,user.id,state,opts));
    }
    throw new RequestError(404,'Route not found.');
  }
  let message;
  const originalPlanning=state.planning;
  const originalSource=originalPlanning.source, originalAccount=originalPlanning.primaryAccountId;
  switch(path) {
    case '/api/goals': {
      assertThat(expectedMember===user.id,401,'Your sign-in changed. Reopen your plan.');
      message=editGoals(state,f,now);
      break;
    }
    case '/api/coach': {
      assertThat(expectedMember===user.id,401,'Your sign-in changed. Reopen your plan.');
      if(f.tab==='income' && f.income!==null) {
        const {plan,feed}=await planSnapshot(env,user.id,state,now);
        assertThat(feed?.connected && feed.asOf && feed.asOf===f.expectedAsOf && feed.payday?.accountId===state.planning.primaryAccountId &&
          feed.payday.newIds.length===0 && bankLifetime(plan,feed)>0 && !plan.paydayReview && !plan.creditHoldReasons.length,
          409,'Refresh your bank data and review any posted pay in Payday manager before saving an estimate.');
      }
      saveCoach(state,f,now);
      message=f.tab==='income'?(f.income?'Paycheck estimate saved.':'Paycheck estimate removed.'):
        f.tab==='essentials'?'Essentials budget updated.':'Personal preferences updated.';
      break;
    }
    case '/api/payday': {
      // Only the next date can be changed here. A stale tab must not acknowledge
      // a different deposit or overwrite a change made in Plan settings.
      const {source,primaryAccountId}=state.planning;
      const conflict='Your plan or bank activity changed. Reload Payday and check the date again.';
      assertThat(source && source===f.source && primaryAccountId===f.primaryAccountId &&
        (state.profile.nextPayday??null)===f.expectedPayday,409,conflict);
      const date=calendar(f.nextPayday,'payday'), today=householdDay(now,state.profile.timeZone);
      assertThat(date>today && Date.parse(date)-Date.parse(today)<=365*86400000,400,
        'Choose a future payday within the next 365 days.');
      const {accounts,feed}=await planningInputs(env,user.id,state,{now});
      assertThat(feed?.connected && feed.asOf && feed.asOf===f.asOf && feed.payday.accountId===primaryAccountId &&
        Array.isArray(f.reviewIds) && f.reviewIds.length===feed.payday.newIds.length &&
        f.reviewIds.every((id,i)=>id===feed.payday.newIds[i]),409,conflict);
      if(live) {
        const checking=accounts.find(a=>a.id===primaryAccountId);
        assertThat(bankIsCurrent(source,now,checking,feed),
          409,'The bank data changed or expired. Wait for the update before confirming payday.');
        if(feed.payday.newIds.length)recordPayday(state,feed,null,true);
        state.feedCache.paydayIds=[];
      }
      if(feed.payday.newIds.length || date!==state.profile.nextPayday) clearExpectedPay(state);
      state.profile.nextPayday=date;
      message='Next expected payday confirmed.';
      break;
    }
    case '/api/profile': {
      const zone=state.profile.timeZone;
      if(Object.hasOwn(f,'expectedPayday')) {
        assertThat(f.expectedPayday===(state.profile.nextPayday??null) &&
          f.expectedSource===(state.planning.source??null) && f.expectedChecking===(state.planning.primaryAccountId??null),
          409,'Your payday or account changed. Reload your plan before saving settings.');
      }
      saveProfile(state,f);
      assertThat(!(state.reviewTrial||state.history)||zone===state.profile.timeZone,409,'End this review before changing the household time zone.');
      message='Household budget updated.';break;
    }
    case '/api/planning': await selectPlan(env,user.id,state,f);message='Planning accounts confirmed.';break;
    case '/api/connect': {
      const scenario=choice(f.scenario,['steady','tight','variable'],'sample scenario');
      assertThat(f.consent===true,400,'Confirm read access to the sample household.');
      assertThat(!state.connection.enabled,409,'This household already has a connected sample account.');
      if(state.connection.scenario) {
        assertThat(state.connection.scenario===scenario,409,'Reconnect the original sample to preserve its history.');
        state.accounts=refreshSandbox(state.accounts,now);
      } else {
        const seed=connectSandbox(scenario,now);
        state.accounts=seed.accounts;
        if(scenario==='steady' && isSampleAccount(user.email)) {
          // In the disposable walkthrough housing and internet recur monthly.
          // Never turn an existing household's one-time bills into a series.
          for(const b of seed.bills) {
            state.billTemplates.push({id:b.id,label:b.label,firstDueDate:householdDay(now,state.profile.timeZone),
              amountCents:b.amountCents,priority:b.priority,provider:b.provider,bankSource:b.bankSource,
              bankAccountId:b.bankAccountId,verified:true,amountMode:'fixed',enabled:true,revision:1});
          }
        } else state.bills.push(...seed.bills);
      }
      state.connection={enabled:true,scenario,provider:'sandbox',consentedAt:now};
      const primary=state.accounts.find(a=>a.kind==='checking');
      state.planning={source:'sample',primaryAccountId:primary.id,savingsAccountIds:state.accounts.filter(a=>a.kind==='savings').map(a=>a.id),confirmed:true};
      // Sample planning preferences can be changed in the same form as a connected plan.
      state.profile.nextPayday??=new Date(Date.parse(now)+14*86400000).toISOString().slice(0,10);
      message='Sample checking and savings connected for read-only planning.';break;
    }
    case '/api/refresh': {
      return json(await runForTenant(env,user.id,{origin:url.origin}));
    }
    case '/api/disconnect':
      delete state.reviewTrial;
      delete state.reviewUntil;
      state.connection.enabled=false;state.connection.revokedAt=now;
      if(state.planning.source==='sample') state.planning={source:null,primaryAccountId:null,savingsAccountIds:[],confirmed:false};
      message='Sample account access revoked.';break;
    case '/api/bills':
    case '/api/templates': {
      const {feed}=await planningInputs(env,user.id,state,{now});
      state.evidenceBillIds=(feed?.matches||[]).filter(m=>m.status!=='open').map(m=>m.billId);
      if(f.remove) assertThat(!state.evidenceBillIds.includes(f.id),409,'This bill has associated bank activity and cannot be deleted. Refresh the register to review it.');
      message=path==='/api/templates'?updateTemplate(state,f,now,false):f.recurrence==='monthly'?updateTemplate(state,f,now,true):updateBill(state,f);
      delete state.evidenceBillIds;break;
    }
    default:throw new RequestError(404,'Route not found.');
  }
  if(state.analystPrivacy?.mode!=='off' && JSON.stringify(originalPlanning)!==JSON.stringify(state.planning))
    delete state.analystPrivacy;
  if(originalSource!==state.planning.source || originalAccount!==state.planning.primaryAccountId ||
    (state.coach?.income && state.coach.income.date!==state.profile.nextPayday)) clearExpectedPay(state);
  projectBills(state,now);
  state.decision=null;
  addEvent(state,now,message);
  if(path==='/api/payday' && live && state.history?.reviews.at(-1)?.date===householdDay(now,state.profile.timeZone)) {
    const {plan}=await planSnapshot(env,user.id,state,now);
    // Reconcile today's hold on confirmation. Preserve the first projection
    // and never create a new day from a cached balance.
    if(plan.status==='ready') await checkpoint(env,user.id,state,plan,now);
  }
  await saveWorkspace(env,db,user.id,revision,state);
  const {accounts,plan,feed}=await planSnapshot(env,user.id,state,now);
  state.decision=plan;
  return json(publicState(state,accounts,feed));
}
export async function api(request,env) {
  try {return await dispatch(request,env);}
  catch(e) {
    if(e instanceof RequestError || Number.isInteger(e?.status)&&e.status>=400&&e.status<600) return json({error:e.message},e.code??e.status);
    return json({error:'The service could not complete the request. Please try again.'},500);
  }
}
