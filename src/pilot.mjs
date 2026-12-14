import {assertThat,blankHousehold,memberDb,RequestError,getSnapshot,saveSnapshot,isSampleAccount,limitRequests,digest} from './store.mjs';
import {identityKeyConfigured,sealIdentity,openIdentity} from './identity-crypto.mjs';
import {startHistory,recordReview,historyActive,reportHistory,hasOpeningObservation} from './pilot-history.mjs';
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

function withoutBalances(accounts) {
  return accounts.map(a=>({...a,observedAt:null,currentCents:null,availableCents:null}));
}
function withholdBalances(book) {
  book.readFailed=true;
  book.accounts=withoutBalances(book.accounts);
}

// Failed imports must revoke the previous spending decision even when the new
// history cannot fit. Keep the last committed book and use its original revision
// so an in-flight refresh cannot resurrect a disconnected account.
export async function saveBankUpdate(env,db,id,revision,state) {
  try { await saveWorkspace(env,db,id,revision,state); }
  catch(error) {
    const raw=state[outer];
    if(error.code!==413 || !raw) throw error;
    const prior=await openBank(env,id,raw.privateBank);
    withholdBalances(prior);
    delete prior.bankRetryUntil;
    delete prior.activityRetryAt;
    // Omit redundant null fields to leave room even at the size limit.
    for(const account of prior.accounts) {
      delete account.currentCents;
      delete account.sourceUpdatedAt;
    }
    prior.historyTooLarge=true;
    await sealBank(env,id,raw,raw.privateBank.phase,prior);
    await saveSnapshot(db,id,revision,raw);
    throw error;
  }
}

const completeHistory='HISTORICAL_UPDATE_COMPLETE';
async function paydayBaseline(asOf,payday) {
  // Bind each version to its scoped bank ID. Keep the actual amount, date
  // and payer in the transaction cache only.
  const versions=await Promise.all(payday.sources.flatMap(source=>source.deposits.map(async d=>
    [d.id,await digest(JSON.stringify([d.id,d.date,d.amountCents,source.label]))])));
  return {asOf,versions:Object.fromEntries(versions)};
}
async function lastCompletePaydays(cache,checking,zone) {
  if(cache?.paydayBaseline?.versions) return cache.paydayBaseline;
  // Existing reviews can be upgraded from the last complete feed, including
  // when the first refresh after the upgrade returns only partial history.
  if(cache?.meta?.history_status!==completeHistory || !cache.meta.as_of) return cache?.paydayBaseline||null;
  const asOf=cache.meta.as_of;
  return paydayBaseline(asOf,analyzePaydays(cache.rows,checking,householdDay(asOf,zone)));
}

// A partial stream cannot prove an earlier row was removed. Keep missing rows
// and assignments until the next complete snapshot can reconcile the ledger.
function reconcileActivity(previous,data) {
  const complete=data.historyStatus===completeHistory;
  const prior=new Map((previous?.rows||[]).map(t=>[t.id,t]));
  const current=new Map(data.transactions.map(t=>[t.id,t]));
  const choices={};
  const assigned=previous?.choices||{};
  const superseded=new Map();
  for(const tx of data.transactions) {
    const id=tx.pendingTransactionId;
    if(!tx.pending && id) superseded.set(id,(superseded.get(id)||0)+1);
  }
  for(const tx of data.transactions) {
    const old=prior.get(tx.id) || (!tx.pending && prior.get(tx.pendingTransactionId));
    if(!old || !assigned[old.id]) continue;
    if(old.id!==tx.id && (!old.pending || superseded.get(old.id)!==1)) continue;
    if(old.accountId===tx.accountId && old.amountCents===tx.amountCents && old.merchant===tx.merchant)
      choices[tx.id]=assigned[old.id];
  }
  if(!complete) {
    // Keep assignments only for absent rows. A changed row that failed the
    // identity checks above must not regain its old choice on a partial sync.
    for(const [id,tx] of prior) if(!current.has(id) && !superseded.has(id)) {
      current.set(id,tx);
      if(assigned[id]) choices[id]=assigned[id];
    }
  }
  return {rows:[...current.values()].filter(t=>!superseded.has(t.id)),choices};
}

async function applyActivity(state,data,now) {
  const previous=state.feedCache;
  const stamp=Date.parse(data.providerUpdatedAt), prior=Date.parse(previous?.meta?.provider_updated_at);
  // Never replace newer payment evidence with an older provider snapshot.
  // Ignore an impossible timestamp already saved by an earlier release.
  const future=stamp>Date.parse(data.asOf)+60_000;
  const regressed=stamp<prior && prior<=Date.parse(previous?.meta?.as_of)+60_000;
  assertThat(!future && !regressed,409,'Bank activity timestamps are inconsistent.');
  const paydayBaseline=await lastCompletePaydays(previous,state.planning.primaryAccountId,state.profile.timeZone);
  if(data.historyStatus===completeHistory) delete state.historyIncompleteSince;
  else state.historyIncompleteSince??=now;
  // An empty partial stream contains no new evidence or timestamps.
  if(data.historyStatus!==completeHistory && !data.transactions.length && previous?.rows?.length) {
    state.feedCache={...previous,paydayBaseline,meta:{...previous.meta,history_status:data.historyStatus}};
  } else {
    const {rows,choices}=reconcileActivity(previous,data);
    state.feedCache={meta:{as_of:data.asOf,provider_updated_at:data.providerUpdatedAt,history_status:data.historyStatus},
      rows,choices,paydayIds:previous?.paydayIds||[],paydayCorrections:previous?.paydayCorrections||[],paydayBaseline};
  }
}

export async function liveInputs(env,id,state,refresh,now,{activityOnly=false,retryWhileOpen=false}={}) {
  const p=state.planning, ids=new Set([p.primaryAccountId,...p.savingsAccountIds]);
  assertThat(state[outer] && inWindow(state,now),409,'Bank access has expired.');
  const previous=state.feedCache;
  let activityUpdated=false;
  if(refresh) {
    let stage='activity';
    try {
      checkWindow(state);
      const data=await pilotFeed(env,id,state.access,ids,()=>checkWindow(state));
      checkWindow(state);
      // A subsequent balance outage must not hide new posted pay, returns or
      // bill matches. Both still commit together, with spending on hold.
      await applyActivity(state,data,now);
      activityUpdated=true;
      checkWindow(state);
      // A webhook or partial import cannot authorize guidance. Wait for
      // complete history before requesting a paid balance check.
      const checkBalances=!activityOnly && data.historyStatus===completeHistory;
      if(checkBalances) stage='balance';
      const balances=checkBalances
        ? (await readPilotAccounts(env,id,state.access)).filter(a=>ids.has(a.id))
        : withoutBalances(state.accounts);
      checkWindow(state);
      assertThat(balances.length===ids.size,409,'An account is unavailable. Refresh your connection.');
      state.accounts=balances;
      if(checkBalances) {
        const checking=balances.find(a=>a.id===p.primaryAccountId);
        if(Number.isSafeInteger(checking?.availableCents)) delete state.balanceMissingSince;
        else state.balanceMissingSince??=now;
      }
      // A webhook can repair a transaction failure. It cannot verify that
      // the balance endpoint recovered, or restart its notification grace.
      if(checkBalances || !state.balanceReadFailed) {
        delete state.readFailed;
        delete state.balanceReadFailed;
        delete state.bankFailureSince;
        delete state.bankRetryUntil;
      }
      delete state.historyTooLarge;
      delete state.activityRetryAt;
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
      if(activityOnly && temporary) state.activityRetryAt=Date.now()+15*60_000;
      else delete state.activityRetryAt;
      if(stage==='balance') state.balanceReadFailed=true;
      state.bankFailureSince??=now;
      withholdBalances(state);
    }
  }
  const context={accountIds:ids,checking:p.primaryAccountId};
  if(refresh) now=new Date(Math.max(Date.parse(now),Date.now())).toISOString();
  const feed=describe(state.feedCache,state,'live',context,now);
  // A bank can report tomorrow's payroll before local midnight. A still
  // fresh saved snapshot must surface it for review as soon as it becomes
  // eligible. Reuse the bank observation time, never extend its lifetime.
  const previousPay=state.feedCache?.paydayBaseline;
  const lastDay=!activityUpdated && !state.readFailed && state.history && previousPay &&
    householdDay(previousPay.asOf,state.profile.timeZone);
  const overnightPay=lastDay && feed.payday.through>lastDay && feed.payday.sources.some(s=>
    s.deposits.some(d=>d.date>lastDay && !previousPay.versions?.[d.id]));
  if((activityUpdated || overnightPay) && feed.historyStatus===completeHistory) {
    // Only complete reads advance the baseline. A recent credit can become
    // recognizable as payroll without a change to its transaction ID.
    const currentPay=await paydayBaseline(feed.asOf,feed.payday);
    if(state.history && previousPay) {
      const since=householdDay(previousPay.asOf,state.profile.timeZone);
      // Older active reviews might only have IDs if an upgrade occurred
      // while history was incomplete. Don't replay those as newly posted.
      const seen=previousPay.versions || Object.fromEntries(previousPay.ids.map(id=>[id,null]));
      const notices=new Set(feed.payday.newIds);
      const corrections=new Set(state.feedCache.paydayCorrections);
      const cutoff=Math.max(Date.parse(since)-3*86400000,Date.parse(feed.payday.through)-7*86400000);
      for(const source of feed.payday.sources) for(const deposit of source.deposits) {
        const corrected=seen[deposit.id] && seen[deposit.id]!==currentPay.versions[deposit.id];
        if(!Object.hasOwn(seen,deposit.id) && Date.parse(deposit.date)>=cutoff) notices.add(deposit.id);
        if(corrected && (Date.parse(deposit.date)>=cutoff || state.paydayRecord?.latest?.ids?.includes(deposit.id))) {
          notices.add(deposit.id);
          corrections.add(deposit.id);
        }
      }
      state.feedCache.paydayIds=feed.payday.newIds=[...notices];
      state.feedCache.paydayCorrections=[...corrections].filter(id=>notices.has(id));
    }
    state.feedCache.paydayBaseline=currentPay;
  }
  if(state.readFailed) {
    feed.connected=false;
    if(state.historyTooLarge) feed.historyTooLarge=true;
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
  if(begin) assertThat(hasOpeningObservation(history),409,'Refresh and check the plan before starting.');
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

// The signed-in workspace and standalone Accounts endpoint share one public
// projection. Only loadWorkspace can attach the authenticated private book.
// Never serialize the backing record or open a different revision for a panel.
export async function pilotStatus(env,db,user,origin,state,now) {
  const raw=state[outer] || state, row=raw.privateBank, id=user.id;
  let enabled=state[outer] ? true : await eligible(env,db,id,origin);
  const setupIssue=enabled && (!row || row.phase==='link') ? pilotCredentialIssue(env) : null;
  if(setupIssue) enabled=false;
  const sample=raw.planning.source==='sample'&&raw.connection.enabled;
  let book=state[outer] ? state : null;
  if(!book && enabled && row && !row.stopRequested) {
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

export async function pilotRequest(env,db,user,url,body,run) {
  const action=url.pathname.slice('/api/pilot'.length);
  const {id}=user, now=new Date().toISOString();
  const snapshot=await getSnapshot(db,id), {state:raw,revision}=snapshot;
  const row=raw.privateBank;
  if(action==='/erase' && body) {
    assertThat(body.confirm===true,400,'Confirm removal of the review.');
    return close(env,db,id,snapshot);
  }
  if(!action && !body) return pilotStatus(env,db,user,url.origin,raw,now);
  let enabled=await eligible(env,db,id,url.origin);
  const setupIssue=enabled && (!row || row.phase==='link') ? pilotCredentialIssue(env) : null;
  if(setupIssue) enabled=false;
  const sample=raw.planning.source==='sample'&&raw.connection.enabled;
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
