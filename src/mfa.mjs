import {assertThat, checkCurrentPassword, digest, isSampleAccount, limitRequests, randomHex, sessionCookie, sessionExpiry, sessionHash} from './store.mjs';
import {identityKeyConfigured, openIdentity, sealIdentity} from './identity-crypto.mjs';

const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const period=30000;
const minutes=n=>n*60000;
const activeSession='EXISTS (SELECT 1 FROM sessions WHERE token_hash=? AND member_id=? AND expires_at>?)';

function base32(bytes) {
  let bits=0, value=0, output='';
  for(const byte of bytes) {
    value=(value<<8)|byte;
    bits+=8;
    while(bits>=5) { bits-=5; output+=alphabet[(value>>>bits)&31]; }
  }
  if(bits) output+=alphabet[(value<<(5-bits))&31];
  return output;
}
function decode32(value) {
  let bits=0, accumulator=0;
  const bytes=[];
  for(const letter of value) {
    const n=alphabet.indexOf(letter);
    if(n<0) throw Error('Invalid authenticator secret.');
    accumulator=(accumulator<<5)|n;
    bits+=5;
    if(bits>=8) {bits-=8;bytes.push((accumulator>>>bits)&255);}
  }
  return Uint8Array.from(bytes);
}
async function otpKey(secret) {
  return crypto.subtle.importKey('raw',decode32(secret),{name:'HMAC',hash:'SHA-1'},false,['sign']);
}
async function codeFor(key,step) {
  const counter=new ArrayBuffer(8);
  new DataView(counter).setBigUint64(0,BigInt(step));
  const mac=new Uint8Array(await crypto.subtle.sign('HMAC',key,counter));
  const offset=mac[mac.length-1]&15;
  const number=new DataView(mac.buffer,mac.byteOffset).getUint32(offset)&0x7fffffff;
  return String(number%1000000).padStart(6,'0');
}
function sameCode(a,b) {
  let diff=0;
  for(let i=0;i<6;i++) diff|=a.charCodeAt(i)^b.charCodeAt(i);
  return diff===0;
}
async function verifiedStep(env,factor,code,now) {
  const secret=await openIdentity(env,factor.member_id,'mfa-totp',factor.secret);
  const key=await otpKey(secret);
  const step=Math.floor(now/period);
  const steps=[step-1,step,step+1];
  const codes=await Promise.all(steps.map(s=>codeFor(key,s)));
  let matched=-1;
  for(let i=0;i<steps.length;i++) if(sameCode(code,codes[i])) matched=steps[i];
  return matched;
}
function normalCode(input) {
  return typeof input==='string' && input.length<=30 ? input.replace(/[ -]/g,'').toUpperCase() : '';
}
function codeError() {
  assertThat(false,401,'Check your authenticator or unused recovery code. If you just used this code, wait for a new one.');
}
function recoveryHash(factorId,code) {
  return digest('PennyKeel/recovery/'+factorId+'/'+code);
}

export async function createChallenge(db,memberId,verifiedHash) {
  const challenge=randomHex(32), now=Date.now();
  const result=await db.batch([
    db.prepare('DELETE FROM mfa_challenges WHERE expires_at<=?').bind(now),
    db.prepare(`INSERT INTO mfa_challenges(challenge_hash,factor_id,expires_at)
      SELECT ?,factor_id,? FROM mfa_factors WHERE member_id=? AND active=1
        AND EXISTS (SELECT 1 FROM members WHERE id=? AND password_hash=?)`)
      .bind(await digest(challenge),now+minutes(5),memberId,memberId,verifiedHash)
  ]);
  assertThat(result[1].meta.changes>0,409,'Account security changed. Sign in again.');
  return challenge;
}

// All follow-on writes in a batch check a fresh random proof marker. If the
// session, factor, challenge or code changed in-flight, those writes are no-ops.
async function consumeProof(env,db,factor,code,now,nonce,guard,guardArgs) {
  if(/^\d{6}$/.test(code)) {
    const step=await verifiedStep(env,factor,code,now);
    if(step<0) codeError();
    return {
      statement:db.prepare(`UPDATE mfa_factors SET last_step=?,proof_nonce=?
        WHERE factor_id=? AND active=1 AND last_step<? AND ${guard}`).bind(step,nonce,factor.factor_id,step,...guardArgs),
      guard:'EXISTS (SELECT 1 FROM mfa_factors WHERE factor_id=? AND proof_nonce=?)',
      args:[factor.factor_id,nonce]
    };
  }
  if(!/^[A-Z2-7]{16}$/.test(code)) codeError();
  const hash=await recoveryHash(factor.factor_id,code);
  return {
    statement:db.prepare(`UPDATE mfa_recovery_codes SET used_nonce=?
      WHERE factor_id=? AND code_hash=? AND used_nonce IS NULL AND ${guard}`).bind(nonce,factor.factor_id,hash,...guardArgs),
    guard:'EXISTS (SELECT 1 FROM mfa_recovery_codes WHERE factor_id=? AND code_hash=? AND used_nonce=?)',
    args:[factor.factor_id,hash,nonce]
  };
}
// For an authenticated account change. The caller must batch the proof
// statement and the write gated by its fresh nonce in the same transaction.
export async function prepareMfaProof(env,db,factor,input,guard,guardArgs) {
  assertThat(factor?.active===1 && factor.member_id,409,'Two-step verification changed. Start again.');
  await limitRequests(db,'mfa/manage/'+factor.member_id,900,12);
  return consumeProof(env,db,factor,normalCode(input),Date.now(),randomHex(16),guard,guardArgs);
}
export async function finishChallenge(env,db,request,form) {
  await limitRequests(db,'mfa/login-ip/'+(request.headers.get('CF-Connecting-IP')||'local'),900,100);
  assertThat(typeof form.challenge==='string' && /^[0-9a-f]{64}$/.test(form.challenge),401,'Sign in again to get a new challenge.');
  const hash=await digest(form.challenge), now=Date.now();
  const attempt=await db.prepare(`UPDATE mfa_challenges SET attempts=attempts+1
    WHERE challenge_hash=? AND expires_at>? AND attempts<6 AND used_nonce IS NULL RETURNING factor_id`).bind(hash,now).first();
  assertThat(attempt,401,'The sign-in challenge expired or reached its limit. Sign in again.');
  const factor=await db.prepare(`SELECT f.*,m.email FROM mfa_factors f JOIN members m ON f.member_id=m.id
    WHERE f.factor_id=? AND f.active=1`).bind(attempt.factor_id).first();
  assertThat(factor,401,'Account security changed. Sign in again.');
  await limitRequests(db,'mfa/login-account/'+factor.member_id,900,20);
  const nonce=randomHex(16), token=randomHex(32);
  const guard='EXISTS (SELECT 1 FROM mfa_challenges WHERE challenge_hash=? AND factor_id=? AND expires_at>? AND used_nonce IS NULL)';
  const proof=await consumeProof(env,db,factor,normalCode(form.code),now,nonce,guard,[hash,factor.factor_id,Date.now()]);
  const results=await db.batch([
    proof.statement,
    db.prepare(`UPDATE mfa_challenges SET used_nonce=? WHERE challenge_hash=? AND used_nonce IS NULL AND expires_at>? AND ${proof.guard}`)
      .bind(nonce,hash,Date.now(),...proof.args),
    db.prepare(`INSERT INTO sessions(token_hash,member_id,expires_at) SELECT ?,?,?
      WHERE EXISTS (SELECT 1 FROM mfa_challenges WHERE challenge_hash=? AND used_nonce=?)`)
      .bind(await digest(token),factor.member_id,sessionExpiry(now),hash,nonce)
  ]);
  if(!results[2].meta.changes) codeError();
  return {user:{id:factor.member_id,email:factor.email},cookie:sessionCookie(token)};
}

async function rotateSessions(db,memberId,guard,args,now) {
  const token=randomHex(32);
  return {cookie:sessionCookie(token),statements:[
    db.prepare(`DELETE FROM sessions WHERE member_id=? AND ${guard}`).bind(memberId,...args),
    db.prepare(`INSERT INTO sessions(token_hash,member_id,expires_at) SELECT ?,?,? WHERE ${guard}`)
      .bind(await digest(token),memberId,sessionExpiry(now),...args)
  ]};
}

export async function manageMfa(env,db,user,request,form) {
  const path=new URL(request.url).pathname;
  const factor=await db.prepare('SELECT * FROM mfa_factors WHERE member_id=?').bind(user.id).first();
  const available=identityKeyConfigured(env) && !isSampleAccount(user.email);
  if(request.method==='GET' && path==='/api/security/mfa') return {enabled:!!factor?.active,available};
  assertThat(request.method==='POST' && ['/api/security/mfa/start','/api/security/mfa/confirm','/api/security/mfa/disable'].includes(path),404,'Route not found.');
  const now=Date.now(), session=await sessionHash(request);
  const sessionArgs=[session,user.id,now];
  if(path.endsWith('/start')) {
    assertThat(available,503,'Authenticator enrollment is unavailable for this account.');
    await checkCurrentPassword(db,user.id,form.password);
    assertThat(!factor?.active,409,'Two-step verification is already enabled.');
    const secret=base32(crypto.getRandomValues(new Uint8Array(20)));
    const encrypted=await sealIdentity(env,user.id,'mfa-totp',secret);
    const result=await db.prepare(`INSERT INTO mfa_factors(member_id,factor_id,secret,enrollment_session,started_at)
      SELECT ?,?,?,?,? WHERE ${activeSession}
      ON CONFLICT(member_id) DO UPDATE SET factor_id=excluded.factor_id,secret=excluded.secret,
      enrollment_session=excluded.enrollment_session,started_at=excluded.started_at WHERE mfa_factors.active=0`)
      .bind(user.id,crypto.randomUUID(),encrypted,session,now,...sessionArgs).run();
    assertThat(result.meta.changes>0,409,'Account security changed. Sign in and try again.');
    const params=new URLSearchParams({secret,issuer:'PennyKeel',algorithm:'SHA1',digits:'6',period:'30'});
    return {secret,otpauthUri:'otpauth://totp/PennyKeel:'+encodeURIComponent(user.email)+'?'+params};
  }
  await limitRequests(db,'mfa/manage/'+user.id,900,12);
  const code=normalCode(form.code);
  if(path.endsWith('/confirm')) {
    assertThat(factor && !factor.active && factor.enrollment_session===session && factor.started_at+minutes(10)>now,
      409,'Start authenticator setup again from this session.');
    if(!/^\d{6}$/.test(code)) codeError();
    const step=await verifiedStep(env,factor,code,now);
    if(step<0) codeError();
    const nonce=randomHex(16);
    const guard='EXISTS (SELECT 1 FROM mfa_factors WHERE factor_id=? AND active=1 AND proof_nonce=?)';
    const args=[factor.factor_id,nonce];
    const codes=Array.from({length:8},()=>base32(crypto.getRandomValues(new Uint8Array(10))));
    const storeCodes=await Promise.all(codes.map(async c=>db.prepare(`INSERT INTO mfa_recovery_codes(factor_id,code_hash)
      SELECT ?,? WHERE ${guard}`).bind(factor.factor_id,await recoveryHash(factor.factor_id,c),...args)));
    const replacement=await rotateSessions(db,user.id,guard,args,now);
    const result=await db.batch([
      db.prepare(`UPDATE mfa_factors SET active=1,enrollment_session='',last_step=?,proof_nonce=?
        WHERE factor_id=? AND active=0 AND enrollment_session=? AND started_at>? AND ${activeSession}`)
        .bind(step,nonce,factor.factor_id,session,now-minutes(10),...sessionArgs),
      ...storeCodes,
      ...replacement.statements
    ]);
    assertThat(result[0].meta.changes>0,409,'Authenticator setup changed. Sign in and try again.');
    return {sessionCookie:replacement.cookie,enabled:true,recoveryCodes:codes.map(c=>c.match(/.{4}/g).join('-'))};
  }
  await checkCurrentPassword(db,user.id,form.password);
  assertThat(factor?.active,409,'Two-step verification is already off.');
  const nonce=randomHex(16);
  const proof=await consumeProof(env,db,factor,code,now,nonce,activeSession,sessionArgs);
  const replacement=await rotateSessions(db,user.id,proof.guard,proof.args,now);
  const results=await db.batch([
    proof.statement,
    ...replacement.statements,
    db.prepare(`DELETE FROM mfa_factors WHERE member_id=? AND factor_id=? AND ${proof.guard}`)
      .bind(user.id,factor.factor_id,...proof.args)
  ]);
  if(!results.at(-1).meta.changes) codeError();
  return {sessionCookie:replacement.cookie,enabled:false};
}
