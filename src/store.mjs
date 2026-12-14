const text = new TextEncoder();
const sessionAge = 7 * 24 * 60 * 60;
const cookieName = '__Host-flow_session';
const iterations = 100000; // Cloudflare Workers' Web Crypto PBKDF2 iteration limit.
const hex = bytes => Array.from(new Uint8Array(bytes), value => value.toString(16).padStart(2, '0')).join('');
const unhex = value => Uint8Array.from(value.match(/../g), n => parseInt(n, 16));
export const randomHex = size => hex(crypto.getRandomValues(new Uint8Array(size)));
export const digest = async value => hex(await crypto.subtle.digest('SHA-256', text.encode(value)));

export class RequestError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
export function assertThat(condition, status, message) {
  if (!condition) throw new RequestError(status, message);
}
export function memberDb(env) {
  return typeof env.DB.withSession === 'function' ? env.DB.withSession('first-primary') : env.DB;
}
export function isSampleAccount(email) {
  return typeof email==='string' && /^sample-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}@example\.invalid$/i.test(email);
}
export function blankHousehold() {
  return {
    profile: { name: '', timeZone: 'UTC', essentialsCents: null, cushionCents: null, horizonDays: 30, goal: 'stability' },
    accounts: [], bills: [], billTemplates: [], planning:{source:null,primaryAccountId:null,savingsAccountIds:[],confirmed:false},
    connection: { enabled: false, provider: 'sandbox', scenario: null },
    decision: null, activity: [], receipts: []
  };
}
export function addEvent(state, at, message) {
  state.activity.unshift({ id: crypto.randomUUID(), at, message });
  state.activity = state.activity.slice(0, 250);
}
export async function getSnapshot(db, memberId) {
  const row = await db.prepare('SELECT revision,snapshot FROM households WHERE member_id=?').bind(memberId).first();
  assertThat(row, 409, 'Your workspace could not be loaded.');
  const state=JSON.parse(row.snapshot);
  state.profile.timeZone ??= 'UTC';
  state.billTemplates ??= [];
  // Historical simulations keep their receipts for audit. Prior grants have no meaning for a read-only planner.
  state.planning ??= {source:null,primaryAccountId:null,savingsAccountIds:[],confirmed:false};
  if(!state.planning.source && state.connection?.enabled && !Object.hasOwn(JSON.parse(row.snapshot),'planning')) {
    const primary=state.accounts?.find(a=>a.kind==='checking');
    if(primary) state.planning={source:'sample',primaryAccountId:primary.id,
      savingsAccountIds:state.accounts.filter(a=>a.kind==='savings').map(a=>a.id),confirmed:true};
  }
  delete state.paymentPractice;
  delete state.mandate;
  for(const b of [...state.bills,...state.billTemplates]) if(!b.bankSource) b.bankSource='sample';
  return { revision: row.revision, state };
}
export async function saveSnapshot(db, memberId, revision, state) {
  // Bank and credit projections have independent retention and consent. Never mirror their facts into household storage.
  const snapshot={...state,decision:null};
  delete snapshot.paymentPractice;
  // Keep the independently versioned practice ledger as it exists at write time.
  // A practice event must neither invalidate the plan nor be lost to a concurrent save.
  const update = await db.prepare(`UPDATE households SET revision=revision+1,
    snapshot=CASE WHEN json_type(snapshot,'$.paymentPractice')='object'
      THEN json_set(incoming.plan,'$.paymentPractice',json_extract(snapshot,'$.paymentPractice'))
      ELSE incoming.plan END
    FROM (SELECT ? AS plan) AS incoming
    WHERE member_id=? AND revision=?`)
    .bind(JSON.stringify(snapshot), memberId, revision).run();
  // D1 can include rows changed by the scheduling and bank-purge triggers.
  assertThat(update.meta.changes > 0, 409, 'The workspace changed during this operation. Refresh and try again.');
}
async function passwordHash(password, salt) {
  const material = await crypto.subtle.importKey('raw', text.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', iterations,
    salt: unhex(salt) }, material, 256));
}
function equalHashes(a, b) {
  let diff = a.length ^ b.length;
  for (let i=0; i<a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
export const expireCookie = () => sessionCookie('');
export function sessionCookie(token) {
  return `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${token ? sessionAge : 0}`;
}
function tokenFrom(request) {
  const raw = (request.headers.get('cookie') || '').split(';').map(value => value.trim())
    .find(value => value.startsWith(cookieName+'='))?.slice(cookieName.length+1);
  return raw && /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}
export async function sessionHash(request) {
  const token = tokenFrom(request);
  return token ? digest(token) : null;
}
export async function checkCurrentPassword(db, memberId, password) {
  await limitRequests(db, 'security/password/'+memberId, 900, 12);
  assertThat(typeof password==='string' && password.length>=1 && password.length<=128,400,'Enter your current password.');
  const member = await db.prepare('SELECT password_salt,password_hash FROM members WHERE id=?').bind(memberId).first();
  assertThat(member && equalHashes(await passwordHash(password,member.password_salt),member.password_hash),401,'Check your current password.');
}
export function sessionExpiry(now=Date.now()) { return now + sessionAge*1000; }
export async function currentUser(db, request) {
  const token = tokenFrom(request);
  if (!token) return null;
  return db.prepare('SELECT m.id,m.email FROM members m JOIN sessions s ON m.id=s.member_id WHERE s.token_hash=? AND s.expires_at>?')
    .bind(await digest(token), Date.now()).first();
}
export async function signOut(db, request) {
  const token = tokenFrom(request);
  if (token) await db.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await digest(token)).run();
}
export async function limitRequests(db, key, seconds, maximum) {
  const period = seconds * 1000;
  const now = Date.now();
  const window = Math.floor(now / period) * period;
  const row = await db.prepare('INSERT INTO request_windows(scope,window_start,hits) VALUES(?,?,1) ON CONFLICT(scope,window_start) DO UPDATE SET hits=hits+1 RETURNING hits')
    .bind(await digest(key), window).first();
  assertThat(row?.hits <= maximum, 429, 'Too many attempts. Please try again later.');
  if (row.hits === 1) {
    await db.prepare('DELETE FROM request_windows WHERE window_start<?').bind(now-86400000).run();
    await db.prepare('DELETE FROM sessions WHERE expires_at<=?').bind(now).run();
  }
}
export async function authenticate(db, request, form, create) {
  const email = typeof form.email === 'string' ? form.email.trim().toLowerCase() : '';
  const pw = form.password;
  assertThat(email.length <= 254 && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email), 400, 'Enter a valid email address.');
  assertThat(typeof pw === 'string' && pw.length >= (create ? 12 : 1) && pw.length <= 128, 400,
    'Use a password between 12 and 128 characters.');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  await limitRequests(db, 'auth/ip/'+ip, 900, 90);
  await limitRequests(db, 'auth/account/'+email, 900, 15);
  const token = randomHex(32);
  const tokenHash = await digest(token);
  const now = Date.now();
  let id;
  const session = memberId => db.prepare('INSERT INTO sessions(token_hash,member_id,expires_at) VALUES(?,?,?)')
    .bind(tokenHash, memberId, now + sessionAge*1000);
  if (create) {
    id = crypto.randomUUID();
    const salt = randomHex(16);
    const hash = await passwordHash(pw, salt);
    try {
      await db.batch([
        db.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES(?,?,?,?,?)')
          .bind(id, email, salt, hash, now),
        db.prepare('INSERT INTO households(member_id,revision,snapshot) VALUES(?,0,?)')
          .bind(id, JSON.stringify(blankHousehold())), session(id)
      ]);
    } catch (error) {
      if (/unique constraint|members.email/i.test(String(error?.message)+' '+String(error?.cause))) {
        throw new RequestError(409, 'This address already has an account. Sign in to continue.');
      }
      throw error;
    }
  } else {
    const row = await db.prepare('SELECT id,password_salt,password_hash FROM members WHERE email=?').bind(email).first();
    const computed = await passwordHash(pw, row?.password_salt || '00000000000000000000000000000000');
    assertThat(row && equalHashes(computed, row.password_hash), 401, 'The email or password was incorrect.');
    id = row.id;
    // Enrollment can complete while a password is being checked. Decide whether
    // to issue a password-only session in the same write that creates it.
    const issued=await db.prepare(`INSERT INTO sessions(token_hash,member_id,expires_at)
      SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM mfa_factors WHERE member_id=? AND active=1)`)
      .bind(tokenHash,id,sessionExpiry(now),id).run();
    if (!issued.meta.changes) {
      const {createChallenge}=await import('./mfa.mjs');
      return {mfaRequired:true,challenge:await createChallenge(db,id)};
    }
  }
  return { user: { id, email }, cookie: sessionCookie(token) };
}
