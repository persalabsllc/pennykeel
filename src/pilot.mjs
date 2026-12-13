import {assertThat,blankHousehold,memberDb,RequestError,getSnapshot,saveSnapshot,isSampleAccount,limitRequests} from './store.mjs';
import {identityKeyConfigured,sealIdentity,openIdentity} from './identity-crypto.mjs';
import {startHistory,recordReview,historyActive,reportHistory} from './pilot-history.mjs';
import {pilotCredentialIssue,createPilotLink,exchangePilotLink,readPilotAccounts,pilotFeed,removePilot,temporaryBankRead} from './pilot-provider.mjs';
import {describe} from './transactions.mjs';
import {analyzePaydays} from './pay-pattern.mjs';
import {householdDay} from './recurring.mjs';

const outer=Symbol('private workspace');
const practice='pilot-practice-v1';
const bankKey=env=>({PENNYKEEL_IDENTITY_KEY:env.PENNYKEEL_LIVE_KEY});
const hasBook=phase=>phase==='selected'||phase==='active';
const openBank=(env,id,row)=>openIdentity(bankKey(env),id,'pilot-v1-'+row.phase,row.box);
async function sealBank(env,id,raw,phase,book) {
  assertThat(new TextEncoder().encode(JSON.stringify(book)).length<=600000,413,
    'Too much bank history for this pilot. Disconnect and try fewer accounts.');
  raw.privateBank={phase,box:await sealIdentity(bankKey(env),id,'pilot-v1-'+phase,book)};
}
function configured(env,id,origin) {
  return !!(id && id===env.PENNYKEEL_LIVE_MEMBER_ID && origin && origin===env.PENNYKEEL_LIVE_ORIGIN &&
    origin.startsWith('https://') && env.PLAID_PRODUCTION_CLIENT_ID && env.PLAID_PRODUCTION_SECRET &&
    identityKeyConfigured(bankKey(env)) && env.PENNYKEEL_LIVE_KEY!==env.PENNYKEEL_IDENTITY_KEY);
}
async function eligible(env,db,id,origin) {
  if(!configured(env,id,origin)) return false;
  const member=await db.prepare('SELECT email FROM members WHERE id=?').bind(id).first();
  if(!member||isSampleAccount(member.email)) return false;
  return !!await db.prepare('SELECT active FROM mfa_factors WHERE member_id=? AND active=1').bind(id).first();
}
function checkWindow(book) {
  assertThat(inWindow(book,new Date().toISOString()),409,'Bank access has expired.');
}
function inWindow(book,now) {
  return book.history ? historyActive(book.history,now) : Date.parse(now)<book.setupUntil;
}
export async function loadWorkspace(env,db,id,now,origin) {
  const snapshot=await getSnapshot(db,id);
  const raw=snapshot.state, row=raw.privateBank;
  // Keep Accounts and the stop control reachable when the enrollment is locked.
  if(!hasBook(row?.phase)||row.stopRequested||!await eligible(env,db,id,origin)) return snapshot;
  let book;
  try { book=await openBank(env,id,row); } catch { return snapshot; }
  if(!inWindow(book,now)) return snapshot;
  Object.defineProperty(book,outer,{value:raw});
  return {revision:snapshot.revision,state:book};
}
export async function saveWorkspace(env,db,id,revision,state) {
  const raw=state[outer];
  if(raw || state.planning.source==='live') {
    assertThat(raw && state.planning.source==='live',409,'Private account selection changed.');
    checkWindow(state);
    await sealBank(env,id,raw,state.history?'active':'selected',state);
  }
  await saveSnapshot(db,id,revision,raw||state);
}

const completeHistory='HISTORICAL_UPDATE_COMPLETE';
function paydayBaseline(asOf,payday) {
  return {asOf,ids:payday.sources.flatMap(source=>source.deposits.map(d=>d.id))};
}
function lastCompletePaydays(cache,checking,zone) {
  if(cache?.paydayBaseline) return cache.paydayBaseline;
  // Existing reviews can be upgraded from the last complete feed, including
  // when the first refresh after the upgrade returns only partial history.
  if(cache?.meta?.history_status!==completeHistory || !cache.meta.as_of) return null;
  const asOf=cache.meta.as_of;
  return paydayBaseline(asOf,analyzePaydays(cache.rows,checking,householdDay(asOf,zone)));
}

export async function liveInputs(env,id,state,refresh,now,{activityOnly=false,retryWhileOpen=false}={}) {
  const p=state.planning, ids=new Set([p.primaryAccountId,...p.savingsAccountIds]);
  assertThat(state[outer] && inWindow(state,now),409,'Bank access has expired.');
  const previous=state.feedCache;
  if(refresh) {
    let stage='activity';
    try {
      checkWindow(state);
      const data=await pilotFeed(env,id,state.access,ids,()=>checkWindow(state));
      checkWindow(state);
      // A bank webhook only reads the existing Transactions product. Invalidate
      // cash guidance until a regular balance check covers the new activity.
      if(!activityOnly) stage='balance';
      const balances=activityOnly
        ? state.accounts.map(a=>({...a,observedAt:null,availableCents:null,currentCents:null}))
        : (await readPilotAccounts(env,id,state.access)).filter(a=>ids.has(a.id));
      checkWindow(state);
      assertThat(balances.length===ids.size,409,'An account is unavailable. Refresh your connection.');
      state.accounts=balances;
      // A bank can temporarily return an empty, incomplete stream on a
      // subsequent poll. Preserve the original data timestamps and matches,
      // but mark the history incomplete so the snapshot cannot authorize advice.
      const paydayBaseline=lastCompletePaydays(previous,p.primaryAccountId,state.profile.timeZone);
      if(data.historyStatus!==completeHistory && !data.transactions.length && previous?.rows?.length) {
        state.feedCache={...previous,paydayBaseline,meta:{...previous.meta,history_status:data.historyStatus}};
      } else {
        const prior=previous?.choices||{};
        const choices=Object.fromEntries(data.transactions.filter(t=>prior[t.id]).map(t=>[t.id,prior[t.id]]));
        state.feedCache={meta:{as_of:data.asOf,provider_updated_at:data.providerUpdatedAt,history_status:data.historyStatus},
          rows:data.transactions,choices,paydayIds:previous?.paydayIds||[],paydayBaseline};
      }
      delete state.readFailed;
      delete state.bankRetryUntil;
    } catch(error) {
      checkWindow(state);
      if(![409,502,503].includes(error.status??error.code)) throw error;
      // A visible tab already retries after a minute. Allow that first retry
      // before notifying, without allowing stale data to authorize spending.
      const temporary=temporaryBankRead(error);
      const defer=retryWhileOpen && temporary && !state.readFailed && previous?.meta?.history_status===completeHistory;
      if(defer) state.bankRetryUntil=Date.now()+90_000;
      else delete state.bankRetryUntil;
      // Never log the provider message, bank data or household identifiers.
      console.warn('PennyKeel bank read',stage,temporary?error.readReason:'unavailable',defer?'retry':'hold');
      state.readFailed=true;
      state.accounts=state.accounts.map(a=>({...a,observedAt:null,currentCents:null,availableCents:null}));
    }
  }
  const context={accountIds:ids,checking:p.primaryAccountId};
  const feed=describe(state.feedCache,state,'live',context,now);
  if(refresh && !state.readFailed && feed.historyStatus===completeHistory) {
    // Only complete reads advance the baseline. A recent credit can become
    // recognizable as payroll without a change to its transaction ID.
    const previousPay=state.feedCache.paydayBaseline;
    if(state.history && previousPay) {
      const since=householdDay(previousPay.asOf,state.profile.timeZone);
      const seen=new Set(previousPay.ids);
      const notices=new Set(feed.payday.newIds);
      const cutoff=Math.max(Date.parse(since)-3*86400000,Date.parse(feed.payday.through)-7*86400000);
      for(const source of feed.payday.sources) for(const deposit of source.deposits) {
        if(!seen.has(deposit.id) && Date.parse(deposit.date)>=cutoff) notices.add(deposit.id);
      }
      state.feedCache.paydayIds=feed.payday.newIds=[...notices];
    }
    state.feedCache.paydayBaseline=paydayBaseline(feed.asOf,feed.payday);
  }
  if(state.readFailed) {
    feed.connected=false;
    if(state.bankRetryUntil>Math.max(Date.now(),Date.parse(now))) feed.retryPending=true;
  }
  feed.candidates=feed.candidates.filter(c=>c.accountId===p.primaryAccountId);
  return {accounts:state.accounts,feed};
}

export async function checkpoint(env,id,state,plan,now,begin) {
  const live=state.planning.source==='live';
  if(!begin && !state.reviewTrial && !state.history) return;
  let history=live ? state.history : state.reviewTrial && await openIdentity(env,id,practice,state.reviewTrial);
  if(begin) {
    if(live) checkWindow(state);
    assertThat(begin===state.planning.source && !history,409,'Check your funding source and existing review.');
    assertThat(plan.status==='ready'&&!plan.paydayReview,409,'Finish your plan and refresh bank activity before starting.');
    history=startHistory(state,now);
  }
  if(!historyActive(history,now)) return;
  recordReview(history,plan,now);
  if(begin) assertThat(history.reviews.length===1&&!history.reviews[0].holdReasons.length,409,'Refresh and check the plan before starting.');
  if(live) state.history=history;
  else {
    state.reviewTrial=await sealIdentity(env,id,practice,history);
    state.reviewUntil=history.lastDay;
  }
}

// Stop reads and discard the private workspace in the first revision. A failed
// removal only retains an encrypted revocation handle and optional final report.
async function close(env,db,id,{revision,state:raw},keepReport=false) {
  const row=raw.privateBank;
  delete raw.reviewTrial;
  delete raw.reviewUntil;
  if(!row || row.phase==='link' || row.phase==='finished') {
    delete raw.privateBank;
    await saveSnapshot(db,id,revision,raw);
    return {ok:true};
  }
  let book;
  try { book=await openBank(env,id,row); }
  catch {
    row.stopRequested=true;
    await saveSnapshot(db,id,revision,raw);
    throw new RequestError(503,'Bank reviews stopped. Restore the original server key to complete disconnection.');
  }
  const history=keepReport&&!row.stopRequested?book.history:null;
  await sealBank(env,id,raw,'revoking',{access:book.access,history});
  await saveSnapshot(db,id,revision,raw);
  try { await removePilot(env,book.access); }
  catch { throw new RequestError(503,'Bank reviews stopped. Retry disconnecting in Accounts to finish revoking access.'); }
  if(history) await sealBank(env,id,raw,'finished',{history});
  else delete raw.privateBank;
  await saveSnapshot(db,id,revision+1,raw);
  return {ok:true};
}

export async function pilotRequest(env,db,user,url,body,run) {
  const action=url.pathname.slice('/api/pilot'.length);
  const {id}=user, now=new Date().toISOString();
  const snapshot=await getSnapshot(db,id), {state:raw,revision}=snapshot;
  const row=raw.privateBank;
  if(action==='/erase' && body) {
    assertThat(body.confirm===true,400,'Confirm removal of the review.');
    return close(env,db,id,snapshot);
  }
  let enabled=await eligible(env,db,id,url.origin);
  const setupIssue=enabled && (!row || row.phase==='link') ? pilotCredentialIssue(env) : null;
  if(setupIssue) enabled=false;
  const sample=raw.planning.source==='sample'&&raw.connection.enabled;
  if(!action && !body) {
    let book;
    if(enabled && row && !row.stopRequested) {
      try { book=await openBank(env,id,row); } catch { enabled=false; }
    }
    const history=book?.history || (raw.reviewTrial && await openIdentity(env,id,practice,raw.reviewTrial));
    const expired=book && (hasBook(row.phase)||row.phase==='choose') && !inWindow(book,now);
    const settingUp=book && !expired && (row.phase==='choose'||row.phase==='selected');
    return {available:row?enabled:identityKeyConfigured(env),sample,disposable:isSampleAccount(user.email),
      mode:row?'live':history?'sample':null,history:history?reportHistory(history,now):null,
      issue:row&&!enabled?'Live access is locked. Disconnect in Accounts or restore private access.':
        expired&&!history?'Setup expired. Disconnect in Accounts to try again.':null,
      disconnectPending:row?.phase==='revoking'||!!row?.stopRequested,
      live:{enabled,setupIssue,phase:expired?(history?'finished':'expired'):row?.phase||null,
        ...(settingUp?{setupExpiresAt:new Date(book.setupUntil).toISOString()}:{}),
        accounts:book&&!expired&&hasBook(row.phase)?book.accounts:[]}};
  }
  assertThat(body,404,'Route not found.');
  if(action==='/start') {
    assertThat(body.consent===true && ['live','sample'].includes(body.source),400,'Confirm your review and data source.');
    if(body.source==='live') assertThat(enabled,403,'Private review unavailable.');
    assertThat(body.source==='live'?row?.phase==='selected':!row&&sample&&!raw.reviewTrial,409,'Select the correct accounts first.');
    await run(env,id,{begin:body.source,origin:url.origin});
    return {ok:true};
  }
  assertThat(enabled,403,'Live access requires an invitation and two-step sign-in.');
  assertThat(!raw.planning.source&&!raw.connection.enabled&&!raw.reviewTrial,409,'Disconnect any sample or sandbox plan first.');
  await limitRequests(db,'pilot/'+id,3600,40);
  if(action==='/link') {
    assertThat(body.consent===true,400,'Confirm read-only bank access.');
    assertThat(!row||row.phase==='link',409,'Disconnect the existing bank first.');
    const {linkToken,expiresAt,providerUser}=await createPilotLink(env,id);
    await sealBank(env,id,raw,'link',{expiresAt,providerUser});
    await saveSnapshot(db,id,revision,raw);
    return {linkToken};
  }
  if(action==='/exchange') {
    assertThat(row?.phase==='link',409,'Start a new connection.');
    const {providerUser,expiresAt}=await openBank(env,id,row);
    assertThat(Date.parse(expiresAt)>Date.now(),409,'Bank link expired. Start again.');
    const access=await exchangePilotLink(env,providerUser,body.publicToken);
    try {
      await sealBank(env,id,raw,'choose',{access,setupUntil:Date.now()+86400000});
      await saveSnapshot(db,id,revision,raw);
    } catch(error) {
      await removePilot(env,access);
      throw error;
    }
    return {ok:true};
  }
  assertThat(row?.phase==='choose',409,'Connect a bank before choosing accounts.');
  const book=await openBank(env,id,row);
  assertThat(inWindow(book,now),409,'Setup expired. Disconnect in Accounts to try again.');
  if(action==='/accounts') {
    book.accounts=await readPilotAccounts(env,id,book.access);
    checkWindow(book);
    await sealBank(env,id,raw,'choose',book);
    await saveSnapshot(db,id,revision,raw);
    return {accounts:book.accounts};
  }
  assertThat(action==='/select',404,'Route not found.');
  const {checking,savings,consent}=body;
  checkWindow(book);
  const valid=(id,kind)=>book.accounts?.some(a=>a.id===id && a.kind===kind && a.currency==='USD');
  assertThat(consent===true && valid(checking,'checking') && Array.isArray(savings) && savings.length<=15 &&
    savings.every(id=>valid(id,'savings')) && new Set(savings).size===savings.length,400,'Confirm one checking account and any savings accounts.');
  const state=blankHousehold();
  state.profile.timeZone=raw.profile.timeZone;
  state.planning={source:'live',primaryAccountId:checking,savingsAccountIds:savings,confirmed:true};
  state.accounts=book.accounts.filter(a=>a.id===checking||savings.includes(a.id));
  Object.assign(state,{access:book.access,setupUntil:book.setupUntil});
  await sealBank(env,id,raw,'selected',state);
  await saveSnapshot(db,id,revision,raw);
  return {ok:true};
}

export async function privateTick(env,now,run) {
  const db=memberDb(env);
  // A removed or changed invitation must not strand a previous authorization.
  const {results}=await db.prepare(`SELECT member_id FROM households
    WHERE json_extract(snapshot,'$.privateBank.phase') IS NOT NULL
      AND json_extract(snapshot,'$.privateBank.phase')!='finished' LIMIT 8`).all();
  for(const {member_id:id} of results) await serviceBank(env,db,id,now,run);
}
async function serviceBank(env,db,id,now,run) {
  const snapshot=await getSnapshot(db,id), row=snapshot.state.privateBank;
  if(!row || row.phase==='finished') return;
  const book=await openBank(env,id,row);
  if(row.phase==='link') {
    if(Date.parse(book.expiresAt)<=Date.parse(now)) await close(env,db,id,snapshot);
    return;
  }
  const origin=env.PENNYKEEL_LIVE_ORIGIN;
  if(row.stopRequested||row.phase==='revoking'||!inWindow(book,now)||!await eligible(env,db,id,origin)) {
    await close(env,db,id,snapshot,true);
    return;
  }
  if(row.phase==='active') {
    const last=book.history.reviews.at(-1);
    if(last?.date!==householdDay(now,book.history.zone) ||
       (last.availableCents===null && Date.parse(now)-Date.parse(last.asOf)>=3600000))
      await run(env,id,{automatic:true,origin,nowISO:now});
    else if(book.notices?.push)
      await run(env,id,{automatic:true,origin,nowISO:now,alertsOnly:true});
  }
}
