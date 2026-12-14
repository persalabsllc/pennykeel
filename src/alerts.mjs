import {assertThat,digest,limitRequests,memberDb,RequestError} from './store.mjs';
import {alertCandidates} from './alert-rules.mjs';
import {makePushKeys,preparePush,sendPush,validEndpoint} from './web-push.mjs';
import {loadWorkspace,saveWorkspace} from './pilot.mjs';
import {historyActive} from './pilot-history.mjs';
import {registerHook,verifiedHook} from './plaid-webhook.mjs';

const kinds=['payday','due','paid','shortfall','spending','savings','connection'];
const defaults={kinds,quiet:true,start:'21:00',end:'08:00'};
const route='/api/alerts/plaid';
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const retain=(recent,earlier=[])=>[...new Set([...recent,...earlier])].slice(0,160);
const eligible=(state,now)=>state.planning.source==='live' && !!state.access && historyActive(state.history,now);
function preferences(f) {
  assertThat(f && Array.isArray(f.kinds) && f.kinds.length<=kinds.length && f.kinds.every(k=>kinds.includes(k)) &&
    typeof f.quiet==='boolean' && typeof f.start==='string' && typeof f.end==='string' &&
    clock.test(f.start) && clock.test(f.end) && (!f.quiet || f.start!==f.end),400,'Check your alert types and quiet hours.');
  return {kinds:[...new Set(f.kinds)],quiet:f.quiet,start:f.start,end:f.end};
}

export function quietNow(prefs,zone,now) {
  if(!prefs.quiet) return false;
  const time=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:zone}).format(new Date(now));
  return prefs.start<prefs.end ? time>=prefs.start && time<prefs.end : time>=prefs.start || time<prefs.end;
}

// Recompute the current inbox from the same evidence as Plan. No historical
// dollar amounts, free-text alerts or bank identifiers in a second store.
export async function alertCenter(state,plan,feed) {
  const book=state.notices||{},prefs=book.prefs||defaults,now=plan.asOf;
  const all=alertCandidates({state,plan,feed,now});
  const items=await Promise.all(all.filter(a=>prefs.kinds.includes(a.kind)).slice(0,80).map(async({key,...card})=>{
    const id=await digest(key);
    return {...card,id,read:!!book.read?.includes(id)};
  }));
  const allowed=eligible(state,now);
  const push=allowed?book.push:null;
  return {items,prefs,zone:state.profile.timeZone,eligible:allowed,deviceId:push?.deviceId||null,
    registered:!!push?.registered,failed:!!push?.failed,expired:allowed && !!book.expired};
}

// Enrollment is bound to the single authorized pilot and stored entirely
// inside the sealed book. Account selection and push consent are independent.
export async function alertRequest(env,db,id,origin,snapshot,f,readPlan) {
  const {state,revision}=snapshot, {source,primaryAccountId}=state.planning;
  const now=new Date().toISOString();
  assertThat(source && f?.source===source && f.primaryAccountId===primaryAccountId &&
    state.planning.confirmed && !state.privateBank,409,'The planning account changed. Reopen Alerts.');
  const save=()=>saveWorkspace(env,db,id,revision,state);
  const book=state.notices??={};
  if(f.action==='settings') {
    book.prefs=preferences(f.prefs);
    if(book.push && !book.push.reservation?.test) delete book.push.reservation;
    await save();
    return {ok:true};
  }
  if(f.action==='read') {
    assertThat(Array.isArray(f.ids) && f.ids.length && f.ids.length<=80 && f.ids.every(v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v)),
      400,'Select an alert to mark as read.');
    const {plan,feed}=await readPlan();
    const current=await alertCenter(state,plan,feed);
    book.read=retain(current.items.filter(row=>f.ids.includes(row.id)).map(row=>row.id),book.read);
    await save();
    return {ok:true};
  }
  assertThat(eligible(state,now) && origin===env.PENNYKEEL_LIVE_ORIGIN,403,'Push requires an active private bank review.');
  await limitRequests(db,'alert-device/'+id,3600,24);
  assertThat((f.deviceId??null)===(book.push?.deviceId??null),409,'Your notification device changed. Open Alerts again.');
  if(f.action==='prepare') {
    if(!book.keys) {
      book.keys=await makePushKeys();
      await save();
    }
    return {publicKey:book.keys.publicKey};
  }
  if(f.action==='enable') {
    assertThat(f.consent===true && book.keys && f.publicKey===book.keys.publicKey && validEndpoint(f.endpoint),
      400,'Confirm push access on a supported device.');
    assertThat(await preparePush(book.keys,f.endpoint,origin),503,'Could not prepare this device.');
    const {plan,feed}=await readPlan();
    // Starting alerts is not itself a financial event. Suppress existing
    // matches and historical payroll when delivery is first activated.
    const baseline=await Promise.all(alertCandidates({state,plan,feed,now:plan.asOf})
      .filter(a=>a.kind==='paid'||a.kind==='payday').map(a=>digest(a.key)));
    const registered=book.push?.registered||false;
    book.push={deviceId:await digest(f.endpoint),endpoint:f.endpoint,enabledAt:now,registered,
      delivered:retain(baseline,book.push?.delivered)};
    delete book.expired;
    await save();
    if(!registered) await attachHook(env,db,id,origin,book.push.deviceId);
    return {ok:true};
  }
  assertThat(book.push,409,'Notifications are off.');
  if(f.action==='disable') {
    // Persist revocation before speaking to the provider. Even a late
    // webhook or an outage during deregistration cannot restart delivery.
    delete book.push;
    delete state.activityRetryAt;
    await save();
    try { await registerHook(env,state.access,''); } catch { return {ok:true,cleanupPending:true}; }
    return {ok:true};
  }
  if(f.action==='retry-hook') {
    await attachHook(env,db,id,origin,book.push.deviceId);
    return {ok:true};
  }
  assertThat(f.action==='test' && f.confirm===true,400,'Confirm a test notification.');
  await limitRequests(db,'alert-test/'+id,3600,4);
  const job=await reservePush(env,state,null,null,true);
  assertThat(job,409,'A notification is in progress. Try again shortly.');
  await save();
  const result=await deliverReserved(env,id,origin,job);
  assertThat(result==='accepted',503,result==='gone'?'This subscription expired. Enable notifications again.':'Could not send a test. Check your device settings.');
  return {ok:true};
}

async function attachHook(env,db,id,origin,deviceId) {
  const live=await loadWorkspace(env,db,id,new Date().toISOString(),origin);
  const push=live.state.notices?.push;
  if(!eligible(live.state,new Date().toISOString()) || push?.deviceId!==deviceId) return;
  try {
    await registerHook(env,live.state.access,origin+route);
    push.registered=true;
    await saveWorkspace(env,db,id,live.revision,live.state);
  } catch {
    // The device still gets normal review alerts. Show an explicit retry
    // option if the signed bank notification channel isn't confirmed.
  }
}

// Reserve a single generic push for the batch in the same compare-and-swap
// as the bank update. Quiet events are re-evaluated on a later check.
export async function reservePush(env,state,plan,feed,test=false) {
  const book=state.notices, push=book?.push, now=plan?.asOf||new Date().toISOString();
  if(!push || !eligible(state,now) || push.reservation?.until>Date.now()) return;
  let ids=[];
  if(!test) {
    const {items,prefs,zone}=await alertCenter(state,plan,feed);
    if(quietNow(prefs,zone,now) || (push.retryAfter||0)>Date.now()) return;
    ids=items.filter(a=>!a.read && !push.delivered.includes(a.id)).map(a=>a.id);
    if(!ids.length) return;
  }
  if(!await preparePush(book.keys,push.endpoint,env.PENNYKEEL_LIVE_ORIGIN)) return;
  const job=crypto.randomUUID();
  push.reservation={job,until:Date.now()+600000,ids,test};
  return job;
}

export async function deliverReserved(env,id,origin,job,readPlan) {
  if(!job || origin!==env.PENNYKEEL_LIVE_ORIGIN) return;
  const db=memberDb(env);
  let result,delivered;
  for(let attempt=0;attempt<2;attempt++) {
    const now=new Date().toISOString();
    const {state,revision}=await loadWorkspace(env,db,id,now,origin);
    const book=state.notices,push=book?.push,r=push?.reservation;
    if(!eligible(state,now) || r?.job!==job || r.until<=Date.now()) return result;
    if(!result) {
      delivered=[];
      if(!r.test && readPlan && !quietNow(book.prefs||defaults,state.profile.timeZone,now)) {
        // A newer refresh or edit may have resolved an alert after reservation.
        // Re-evaluate the current snapshot without contacting the bank again.
        const bills=state.bills;
        const {plan,feed}=await readPlan(state,now);
        const {items}=await alertCenter(state,plan,feed);
        state.bills=bills;
        delivered=items.filter(a=>!a.read && r.ids.includes(a.id)).map(a=>a.id);
      }
      result=!r.test && !delivered.length?'paused':await sendPush(book.keys,push.endpoint,origin,env.PENNYKEEL_PUSH_FETCH);
    }
    delete push.reservation;
    if(result==='gone') {
      delete book.push;
      delete state.activityRetryAt;
      book.expired=true;
    } else if(result==='accepted') {
      push.delivered=retain(delivered,push.delivered);
      delete push.failed;
      delete push.retryAfter;
    } else if(result==='failed') {
      push.failed=true;
      push.retryAfter=Date.now()+15*60000;
    }
    try { await saveWorkspace(env,db,id,revision,state);return result; }
    catch(e) { if(e.code!==409) throw e; }
  }
  return result;
}

export async function receiveBankNotice(env,request,run) {
  const id=env.PENNYKEEL_LIVE_MEMBER_ID,origin=env.PENNYKEEL_LIVE_ORIGIN;
  assertThat(id && new URL(request.url).origin===origin,404,'Route not found.');
  assertThat(request.headers.has('Plaid-Verification'),401,'Verification required.');
  await limitRequests(memberDb(env),'bank-notice',60,30);
  const hook=await verifiedHook(env,request);
  if(!hook) return;
  try { await run(env,id,{origin,automatic:true,hook}); }
  catch { throw new RequestError(503,'Update delayed.'); }
}
