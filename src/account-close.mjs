import {assertThat,checkCurrentPassword,digest,isSampleAccount,sessionHash} from './store.mjs';
import {prepareMfaProof} from './mfa.mjs';

const changed='The account changed or confirmation expired. Reopen account deletion to check it again.';
const unknown='We couldn’t verify this account is independent. Ask the site operator to review it before deletion.';
const lifetime=5*60_000;
// These checks apply to both the confirmation screen and the final atomic
// write. A newly created provider or work record must stop either operation.
const blockers=[
  ['billing','EXISTS (SELECT 1 FROM billing_members WHERE member_id=m.id)',
    'Review your subscription in billing first. Ask the site operator to reconcile the billing record before closing this account.'],
  ['credit','EXISTS (SELECT 1 FROM credit_monitors WHERE member_id=m.id)',
    'Disconnect credit monitoring in Credit before deleting your account.'],
  ['bank',`EXISTS (SELECT 1 FROM plaid_sandbox_connections WHERE owner_id=m.id AND
      (lock_id IS NOT NULL OR lock_until<>0 OR link_expires IS NOT NULL OR revoking<>0 OR
       item_id IS NOT NULL OR token_box IS NOT NULL OR institution IS NOT NULL OR snapshot IS NOT NULL OR observed_at IS NOT NULL))
    OR EXISTS (SELECT 1 FROM bank_feeds WHERE owner_id=m.id AND source<>'sample')`,
    'Disconnect your bank in Accounts and wait for removal to finish. If the connection is unavailable, ask the site operator to verify removal.'],
  ['busy','EXISTS (SELECT 1 FROM agent_schedule WHERE member_id=m.id AND lease_id IS NOT NULL)',
    'A scheduled review is running. Wait for it to finish, then try again.'],
  ['noCascade','NOT EXISTS (SELECT 1 FROM pragma_foreign_keys WHERE foreign_keys=1)',unknown]
];
const relations=`FROM members m JOIN households h ON h.member_id=m.id
  LEFT JOIN contact_profiles c ON c.member_id=m.id
  LEFT JOIN mfa_factors f ON f.member_id=m.id`;
const read=`SELECT m.password_salt,h.revision,h.snapshot,c.revision AS contactRevision,f.active,f.factor_id,f.secret,
  ${blockers.map(([name,sql])=>'('+sql+') AS '+name).join(',')}
  ${relations} WHERE m.id=? AND m.email=?`;
const safe=blockers.map(([,sql])=>'NOT ('+sql+')').join(' AND ');

function independent(row,demo) {
  assertThat(row && Number.isSafeInteger(row.revision),409,unknown);
  for(const [name,,message] of blockers) assertThat(row[name]===0,409,message);
  let s;
  try { s=JSON.parse(row.snapshot); } catch { assertThat(false,409,unknown); }
  assertThat(s && !Object.hasOwn(s,'privateBank') && !s.access && !s.history && !s.notices?.push,
    409,'Stop and erase the private bank review in Accounts. Retry any unfinished bank removal first.');
  assertThat(!s.reviewTrial && !s.reviewUntil,409,'Erase your practice review in 60-day review first.');
  assertThat(!Object.hasOwn(s,'mandate') && Array.isArray(s.receipts) && s.receipts.length===0,
    409,'Ask the site operator to review past payment authorizations or receipts before closing this account.');
  if(Object.hasOwn(s,'paymentPractice')) {
    const book=s.paymentPractice;
    assertThat(book?.runOn===null && Array.isArray(book.schedules) && !book.schedules.length,
      409,'Reset Payment practice to clear its simulated schedules before deleting this account.');
  }
  const sample=s.planning?.source==='sample';
  assertThat((sample||s.planning?.source===null) && s.planning.confirmed===sample &&
    s.connection?.provider==='sandbox' && s.connection.enabled===sample &&
    Array.isArray(s.accounts) && Array.isArray(s.bills) && Array.isArray(s.billTemplates) &&
    [...s.bills,...s.billTemplates].every(b=>b?.bankSource==='sample') &&
    (s.goalPlans===undefined || (Array.isArray(s.goalPlans)&&s.goalPlans.every(g=>g?.source==='sample'))),409,unknown);
  assertThat(row.active===null || row.active===0 || row.active===1,409,unknown);
  if(demo) assertThat(row.factor_id===null && row.contactRevision===null,409,unknown);
}

// The confirmation binds a single browser session to the exact plan reviewed,
// including the practice ledger (which uses its own version counter).
export async function closeAccount(env,db,user,request,form) {
  const {id,email}=user, demo=isSampleAccount(email);
  const session=await sessionHash(request);
  assertThat(session,401,'Sign in again.');
  const invited=()=>assertThat(env.PENNYKEEL_LIVE_MEMBER_ID!==id,409,
    'End any private review and ask the site operator to remove your live bank invitation before closing this account.');
  invited();
  const row=await db.prepare(read).bind(id,email).first().catch(()=>null);
  independent(row,demo);
  const now=Date.now(),expiresAt=form?form.expiresAt:now+lifetime;
  assertThat(Number.isSafeInteger(expiresAt) && expiresAt>now && expiresAt<=now+lifetime,409,changed);
  const proof=await digest(JSON.stringify(['account-close-v1',session,id,email,expiresAt,row.revision,
    row.contactRevision,row.factor_id,row.active,row.password_salt,await digest(row.snapshot)]));
  if(!form) return {demo,mfa:row.active===1,expiresAt,proof};
  assertThat(form.confirm===true && (demo || form.phrase==='DELETE') &&
    Object.keys(form).every(k=>(demo?['proof','expiresAt','confirm']:['proof','expiresAt','confirm','phrase','password','code']).includes(k)),
    400,'Confirm deletion of your own account.');
  assertThat(form.proof===proof,409,changed);
  const credential=demo?null:await checkCurrentPassword(db,id,form.password);
  if(credential)assertThat(credential.password_salt===row.password_salt,409,changed);
  const guard=`EXISTS (SELECT 1 ${relations} WHERE m.id=? AND m.email=?
    AND h.revision=? AND h.snapshot=? AND c.revision IS ?
    AND f.factor_id IS ? AND f.active IS ? AND f.secret IS ?
    AND EXISTS (SELECT 1 FROM sessions WHERE member_id=m.id AND token_hash=? AND expires_at>?)
    AND ${safe}${demo?'':' AND m.password_hash=? AND m.password_salt=?'})`;
  const args=[id,email,row.revision,row.snapshot,row.contactRevision,row.factor_id,row.active,row.secret,session,Date.now()];
  if(credential)args.push(credential.password_hash,credential.password_salt);
  const factor=row.active===1?await prepareMfaProof(env,db,{...row,member_id:id},form.code,guard,args):null;
  const deletion=db.prepare(`DELETE FROM members WHERE id=? AND ${guard}${factor?' AND '+factor.guard:''}`)
    .bind(id,...args,...(factor?.args||[]));
  invited();
  assertThat(expiresAt>Date.now(),409,changed);
  const results=await db.batch(factor?[factor.statement,deletion]:[deletion]);
  if(factor) assertThat(results[0].meta.changes>0,401,'Check your current authenticator or unused recovery code and reopen account deletion.');
  assertThat(results.at(-1).meta.changes>0,409,changed);
  return {closed:true};
}
