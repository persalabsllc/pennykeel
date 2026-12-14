import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';

const origin='https://pennykeel.example';
const credentials={email:'mfa@example.test',password:'An example passphrase 123'};
const cookie=r=>r.headers.get('set-cookie')?.split(';')[0];
function totp(secret,offset=0) {
  const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(v=>parseInt(v,2)));
  const counter=Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)+offset));
  const digest=createHmac('sha1',key).update(counter).digest();
  return String((digest.readUInt32BE(digest[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
}
function lab(t) {
  const DB=openDatabase(':memory:');
  t.after(()=>DB.close());
  const env={DB,PENNYKEEL_IDENTITY_KEY:randomBytes(32).toString('base64url')};
  const request=(path,form,token)=>api(new Request(origin+'/api/'+path,{
    method:form?'POST':'GET',headers:{origin,'content-type':'application/json',...(token?{cookie:token}:{})},
    ...(form?{body:JSON.stringify(form)}:{})
  }),env);
  return {env,DB,request};
}
async function setup(t) {
  const {DB,request,env}=lab(t);
  const signup=await request('auth/signup',credentials),session=cookie(signup);
  assert.equal(signup.status,200);
  const alternate=cookie(await request('auth/signin',credentials));
  const start=await request('security/mfa/start',{password:credentials.password},session);
  assert.equal(start.status,200);
  const {secret,otpauthUri}=await start.json();
  assert.equal(new URL(otpauthUri).searchParams.get('secret'),secret);
  return {DB,request,session,alternate,secret,env};
}
async function activate(input,offset=-1) {
  const {request,session,secret}=input;
  const confirm=await request('security/mfa/confirm',{code:totp(secret,offset)},session);
  assert.equal(confirm.status,200);
  const {enabled,recoveryCodes}=await confirm.json();
  assert.equal(enabled,true);assert.equal(recoveryCodes.length,8);
  assert.equal(new Set(recoveryCodes).size,8);
  assert.ok(recoveryCodes.every(c=>/^([A-Z2-7]{4}-){3}[A-Z2-7]{4}$/.test(c)));
  return {setupSession:cookie(confirm),recoveryCodes};
}
async function loginStart(request) {
  const start=await request('auth/signin',credentials);
  assert.equal(start.status,200);assert.equal(cookie(start),undefined);
  const body=await start.json();assert.equal(body.mfaRequired,true);assert.equal(body.user,null);
  return body.challenge;
}
test('authenticator enrollment verifies password and session possession, stores encrypted seed, rotates every prior session',async t=>{
  const input=await setup(t);
  const {DB,request,session,alternate,secret}=input;
  assert.equal((await request('security/mfa/start',{password:'incorrect'},session)).status,401);
  assert.equal((await request('security/mfa/confirm',{code:totp(secret)},alternate)).status,409);
  assert.equal((await request('security/mfa/confirm',{code:'invalid'},session)).status,401);
  const factor=await DB.prepare('SELECT * FROM mfa_factors').first();
  assert.equal(factor.active,0);assert.ok(!factor.secret.includes(secret));
  const {setupSession,recoveryCodes}=await activate(input);
  assert.notEqual(setupSession,session);
  assert.equal((await request('state',undefined,session)).status,401);
  assert.equal((await request('state',undefined,alternate)).status,401);
  assert.equal((await (await request('security/mfa',undefined,setupSession)).json()).enabled,true);
  const hashes=await DB.prepare('SELECT code_hash FROM mfa_recovery_codes').all();
  assert.equal(hashes.results.length,8);
  assert.ok(hashes.results.every(r=>/^[a-f0-9]{64}$/.test(r.code_hash)&&!recoveryCodes.includes(r.code_hash)));
});
test('challenge expiry, limited attempts, concurrent authenticator submissions and replay protection',async t=>{
  const input=await setup(t); await activate(input);
  const {request,DB,secret}=input;
  const expired=await loginStart(request);
  await DB.prepare('UPDATE mfa_challenges SET expires_at=0').run();
  assert.equal((await request('auth/mfa',{challenge:expired,code:totp(secret)})).status,401);
  const limited=await loginStart(request);
  for(let n=0;n<6;n++) assert.equal((await request('auth/mfa',{challenge:limited,code:'invalid'})).status,401);
  assert.equal((await request('auth/mfa',{challenge:limited,code:totp(secret)})).status,401);
  const first=await loginStart(request), second=await loginStart(request), code=totp(secret);
  const replies=await Promise.all([first,second].map(challenge=>request('auth/mfa',{challenge,code})));
  assert.deepEqual(replies.map(r=>r.status).sort(),[200,401]);
  assert.equal((await request('state',undefined,cookie(replies.find(r=>r.status===200)))).status,200);
  assert.equal((await request('auth/mfa',{challenge:first,code})).status,401);
});
test('recovery code signs in once; removing MFA needs password plus new proof and rotates sessions',async t=>{
  const input=await setup(t), {request,DB}=input;
  const {setupSession,recoveryCodes}=await activate(input);
  const challenge=await loginStart(request);
  const [a,b]=await Promise.all([0,1].map(()=>request('auth/mfa',{challenge,code:recoveryCodes[0]})));
  assert.deepEqual([a.status,b.status].sort(),[200,401]);
  const signed=cookie(a.status===200?a:b);
  const other=await loginStart(request);
  assert.equal((await request('auth/mfa',{challenge:other,code:recoveryCodes[0]})).status,401);
  assert.equal((await request('security/mfa/disable',{password:'wrong',code:recoveryCodes[1]},signed)).status,401);
  const disabled=await request('security/mfa/disable',{password:credentials.password,code:recoveryCodes[1]},signed);
  assert.equal(disabled.status,200);assert.equal((await disabled.json()).enabled,false);
  assert.notEqual(cookie(disabled),signed);
  for(const old of [signed,setupSession])assert.equal((await request('state',undefined,old)).status,401);
  assert.equal((await request('state',undefined,cookie(disabled))).status,200);
  assert.equal((await request('auth/mfa',{challenge:other,code:recoveryCodes[2]})).status,401);
  assert.equal(await DB.prepare('SELECT count(*) AS n FROM mfa_recovery_codes').first('n'),0);
  assert.ok(cookie(await request('auth/signin',credentials)));
});
test('pending enrollment expires and missing key keeps existing authenticator-protected logins closed',async t=>{
  const input=await setup(t), {DB,request,secret,session,env}=input;
  await DB.prepare('UPDATE mfa_factors SET started_at=0').run();
  assert.equal((await request('security/mfa/confirm',{code:totp(secret)},session)).status,409);
  const again=await request('security/mfa/start',{password:credentials.password},session);
  input.secret=(await again.json()).secret;
  await activate(input);
  delete env.PENNYKEEL_IDENTITY_KEY;
  const challenge=await loginStart(request);
  const rejected=await request('auth/mfa',{challenge,code:totp(input.secret)});
  assert.equal(rejected.status,503);assert.equal(cookie(rejected),undefined);
});

async function managePassword(input,session,payload,member) {
  const user=(await (await input.request('session',null,session)).json()).user;
  return api(new Request(origin+'/api/security/password',{method:'POST',
    headers:{origin,cookie:session,'content-type':'application/json','X-PennyKeel-Member':member||user?.id},
    body:JSON.stringify({password:credentials.password,...payload})}),input.env);
}
test('a saved reset key is scoped, single use, revokes sessions, and does not complete or disable MFA',async t=>{
  const input=await setup(t);
  const {request}=input;
  const {setupSession,recoveryCodes}=await activate(input);
  const issue=code=>managePassword(input,setupSession,{action:'issue',code});
  assert.equal((await issue('bad')).status,401);
  const grant=await issue(recoveryCodes[0]);
  assert.equal(grant.status,200);
  assert.equal(grant.headers.get('cache-control'),'no-store');
  const {key}=await grant.json();
  assert.ok(key && key.length<400);
  const challenge=await loginStart(request);
  const next='new replacement password';
  const reset={email:credentials.email,key,next};
  assert.equal((await request('auth/reset',{...reset,email:'other@example.test'})).status,400);
  assert.equal((await request('auth/reset',{...reset,key:key+'A'})).status,400);
  const attempts=await Promise.all([request('auth/reset',reset),request('auth/reset',reset)]);
  assert.deepEqual(attempts.map(r=>r.status).sort().slice(0,1),[200]);
  assert.equal(attempts.filter(r=>r.status===200).length,1);
  assert.ok(attempts.every(r=>!cookie(r)));
  assert.equal((await request('auth/reset',reset)).status,400);
  assert.equal((await request('state',null,setupSession)).status,401);
  assert.equal((await request('auth/mfa',{challenge,code:recoveryCodes[1]})).status,401);
  assert.equal((await request('auth/signin',credentials)).status,401);
  const login=await request('auth/signin',{...credentials,password:next});
  const start=await login.json();
  assert.ok(start.mfaRequired);
  const finish=await request('auth/mfa',{challenge:start.challenge,code:recoveryCodes[1]});
  assert.equal(finish.status,200);
  assert.ok(cookie(finish));
});
test('replacing a reset key or changing a password retires the previous key and signs out other sessions',async t=>{
  const input=lab(t);
  const {request}=input;
  const session=cookie(await request('auth/signup',credentials));
  const other=cookie(await request('auth/signin',credentials));
  const next='an entirely different password';
  const issue={action:'issue'};
  const change=payload=>managePassword(input,session,payload);
  assert.equal((await managePassword(input,session,issue,'someone-else')).status,401);
  assert.equal((await change({...issue,password:'incorrect'})).status,401);
  const old=await (await change(issue)).json();
  assert.equal((await request('state',null,other)).status,401);
  const fresh=await (await change(issue)).json();
  assert.notEqual(fresh.key,old.key);
  const reset=key=>request('auth/reset',{email:credentials.email,key,next});
  assert.equal((await reset(old.key)).status,400);
  const result=await change({action:'change',next});
  assert.deepEqual(await result.json(),{changed:true});
  assert.equal((await reset(fresh.key)).status,400);
  assert.equal((await request('state',null,session)).status,200);
  assert.ok(cookie(await request('auth/signin',{...credentials,password:next})));
});
test('a password reset key expires even if the account password did not change',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-01-01')});
  const input=lab(t);
  const session=cookie(await input.request('auth/signup',credentials));
  const {key}=await (await managePassword(input,session,{action:'issue'})).json();
  assert.ok(key);
  t.mock.timers.tick(366*86400000);
  assert.equal((await input.request('auth/reset',{email:credentials.email,key,next:'my new long password'})).status,400);
  assert.ok(cookie(await input.request('auth/signin',credentials)));
});
