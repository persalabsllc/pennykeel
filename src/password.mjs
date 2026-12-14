import {assertThat,checkCurrentPassword,isSampleAccount,limitRequests,passwordHash,randomHex,sessionHash} from './store.mjs';
import {prepareMfaProof} from './mfa.mjs';
import {identityKeyConfigured,openIdentity,sealIdentity} from './identity-crypto.mjs';

// A separately saved password reset key never authorizes a session or
// replaces the authenticator. Only the latest password salt can redeem it.
const purpose='password-reset-v1';
const year=365*86400000;
const invalid='Check your email and saved reset key. The key may have expired or already been replaced.';
function valid(password) {
  assertThat(typeof password==='string' && password.length>=12 && password.length<=128,
    400,'Use a new password between 12 and 128 characters.');
}

// Use a fresh salt even when only replacing a key. This write and all
// revocations are atomic, including challenges in progress in another tab.
async function rotate(db,id,prior,salt,hash,proof,guard,args,keepSession) {
  const ok='EXISTS (SELECT 1 FROM members WHERE id=? AND password_salt=?)';
  const results=await db.batch([
    ...(proof?[proof.statement]:[]),
    db.prepare(`UPDATE members SET password_salt=?,password_hash=?
      WHERE id=? AND password_salt=? AND ${guard} AND ${proof?.guard||'1'}`)
      .bind(salt,hash,id,prior,...args,...(proof?.args||[])),
    db.prepare(`DELETE FROM sessions WHERE member_id=? AND token_hash<>? AND ${ok}`).bind(id,keepSession||'',id,salt),
    db.prepare(`DELETE FROM mfa_challenges WHERE factor_id IN
      (SELECT factor_id FROM mfa_factors WHERE member_id=?) AND ${ok}`).bind(id,id,salt),
    db.prepare(`DELETE FROM mfa_factors WHERE member_id=? AND active=0 AND ${ok}`).bind(id,id,salt)
  ]);
  assertThat(results[proof?1:0].meta.changes>0,409,'Sign-in settings changed or your code was used. Review your account before trying again.');
}

export async function updatePassword(env,db,user,request,form) {
  assertThat(!isSampleAccount(user.email),403,'Use a personal account for sign-in settings.');
  const issue=form.action==='issue';
  assertThat(issue || form.action==='change',400,'Choose a password action.');
  if(issue)assertThat(identityKeyConfigured(env),503,'Reset keys are unavailable right now.');
  else {
    valid(form.next);
    assertThat(form.next!==form.password,400,'Choose a different password.');
  }
  const member=await checkCurrentPassword(db,user.id,form.password);
  const session=await sessionHash(request);
  const factor=await db.prepare('SELECT * FROM mfa_factors WHERE member_id=? AND active=1').bind(user.id).first();
  const salt=randomHex(16);
  const hash=await passwordHash(issue?form.password:form.next,salt);
  const expires=Date.now()+year;
  const key=issue?await sealIdentity(env,user.id,purpose,{salt,expires}):null;
  const guard=`EXISTS (SELECT 1 FROM sessions WHERE member_id=? AND token_hash=? AND expires_at>?)
    AND (SELECT COUNT(*) FROM mfa_factors WHERE member_id=? AND active=1)=?`;
  const args=[user.id,session,Date.now(),user.id,factor?1:0];
  const proof=factor?await prepareMfaProof(env,db,factor,form.code,guard,args):null;
  await rotate(db,user.id,member.password_salt,salt,hash,proof,guard,args,session);
  return issue?{key,expires}:{changed:true};
}

export async function resetPassword(env,db,request,form) {
  assertThat(identityKeyConfigured(env),503,'Password reset is unavailable right now.');
  const email=typeof form.email==='string'?form.email.trim().toLowerCase():'';
  const key=typeof form.key==='string'?form.key.trim():'';
  await limitRequests(db,'reset/ip/'+(request.headers.get('CF-Connecting-IP')||'local'),900,60);
  assertThat(email && email.length<=254 && key.length>0 && key.length<400,400,invalid);
  await limitRequests(db,'reset/email/'+email,900,10);
  valid(form.next);
  const row=await db.prepare('SELECT id,password_salt FROM members WHERE email=?').bind(email).first();
  const saved=await openIdentity(env,row?.id||'unavailable',purpose,key).catch(()=>null);
  assertThat(row && !isSampleAccount(email) && saved && saved.salt===row.password_salt &&
    Number.isSafeInteger(saved.expires) && saved.expires>Date.now(),400,invalid);
  const salt=randomHex(16);
  const hash=await passwordHash(form.next,salt);
  await rotate(db,row.id,row.password_salt,salt,hash,null,'1',[],null);
}
