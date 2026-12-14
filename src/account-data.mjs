import {assertThat, isSampleAccount, limitRequests} from './store.mjs';
import {loadWorkspace, saveWorkspace} from './pilot.mjs';
import {alertRequest} from './alerts.mjs';
import {publicGoals} from './goals.mjs';

// This is a user-facing copy of the budget, never a raw snapshot or a sync
// response. Every exported field is named here, including nested fields.
function pick(record, keys) {
  return Object.fromEntries(keys.filter(k=>typeof record?.[k]==='string' ||
    typeof record?.[k]==='boolean' || Number.isSafeInteger(record?.[k])).map(k=>[k,record[k]]));
}
export function exportBudget(state, now) {
  const source=state.planning.source;
  const goals=publicGoals(state);
  const funding=b=>b.bankSource===source && (!b.bankAccountId || b.bankAccountId===state.planning.primaryAccountId);
  return {
    format:'pennykeel-budget-v1', exportedAt:now, currency:'USD', source,
    settings:pick(state.profile,['timeZone','nextPayday','essentialsCents','cushionCents','horizonDays','goal']),
    essentials:pick(state.coach?.essentials,['gasCents','groceriesCents','otherCents']),
    expectedPay:pick(state.coach?.income,['date','followingDate','baseCents','commissionCents','otherCents','lowCents','highCents']),
    bills:state.bills.filter(funding).map(b=>pick(b,['label','dueDate','amountCents','priority','status','verified'])),
    monthlyBills:state.billTemplates.filter(funding).map(b=>pick(b,['label','firstDueDate','amountCents','priority','amountMode','enabled'])),
    goals:goals?{...pick(goals,['emergencyCents','months']),
      items:goals.items.map(g=>({...pick(g,['label','savedCents','targetCents','dueDate']),
        ...(g.budget?{budget:pick(g.budget,['start','initialCents','rateCents'])}:{})}))}:null
  };
}

// Available after subscription expiry. Never request new bank data or advice.
export async function accountData(env,db,user,url,form) {
  assertThat(!isSampleAccount(user.email),403,'Use a personal login for account data.');
  const {id}=user, now=new Date().toISOString();
  const snapshot=await loadWorkspace(env,db,id,now,url.origin);
  const {state,revision}=snapshot, live=state.planning.source==='live';
  if(url.pathname==='/api/account/permissions') {
    const links=await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM credit_monitors WHERE member_id=?) AS credit,
      EXISTS(SELECT 1 FROM plaid_sandbox_connections WHERE owner_id=? AND (token_box IS NOT NULL OR revoking=1)) AS sandbox`)
      .bind(id,id).first();
    return {revision,review:live||state.privateBank?'live':state.reviewTrial?'sample':null,
      exportable:!state.privateBank && !!state.planning.confirmed && !!state.planning.source,
      sample:!!state.connection?.enabled,sandbox:!!links.sandbox,credit:!!links.credit,
      push:live && !!state.notices?.push, ai:!state.privateBank && !!state.analystPrivacy && state.analystPrivacy.mode!=='off'};
  }
  assertThat(form?.confirm===true,400,'Confirm this account action.');
  if(url.pathname==='/api/account/export') {
    await limitRequests(db,'export/'+id,3600,20);
    assertThat(!state.privateBank,409,'The private plan is unavailable. Only an open plan can be exported.');
    assertThat(state.planning.confirmed && state.planning.source,409,'Select a planning account before exporting a budget.');
    return exportBudget(state,now);
  }
  assertThat(!state.privateBank && form.revision===revision,409,'Your plan changed. Refresh before changing permissions.');
  if(form.permission==='push') {
    const {source,primaryAccountId}=state.planning;
    return alertRequest(env,db,id,url.origin,snapshot,{action:'disable',source,primaryAccountId,deviceId:state.notices?.push?.deviceId});
  }
  assertThat(form.permission==='ai',400,'Choose a valid permission.');
  state.analystPrivacy={mode:'off'};
  await saveWorkspace(env,db,id,revision,state);
  return {ok:true};
}
