import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {openDatabase} from '../local/database.mjs';
import {handleIdentity} from '../src/identity.mjs';
import {identityKeyConfigured, openIdentity, sealIdentity} from '../src/identity-crypto.mjs';

const key = () => randomBytes(32).toString('base64url');
const full = {
  fullName:'Test Resident',phone:'(252) 555-0142',
  address:{line1:'18 Ocean Test Avenue',line2:'Unit B',city:'Test City',state:'nc',zip:'00123-1295'}
};
const blank = {fullName:'',phone:'',address:{line1:'',line2:'',city:'',state:'',zip:''}};

async function setup(t) {
  const env = {DB:openDatabase(':memory:'),PENNYKEEL_IDENTITY_KEY:key()};
  t.after(()=>env.DB.close());
  async function member(email) {
    const id = crypto.randomUUID();
    await env.DB.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES(?,?,?,?,?)')
      .bind(id,email,'test','test',0).run();
    return {id,email};
  }
  async function read(user) {
    const reply=await handleIdentity(new Request('https://pennykeel.example/api/account/profile'),env,user);
    assert.equal(reply.headers.get('cache-control'),'private, no-store');
    return reply.json();
  }
  async function save(user,profile,revision) {
    return (await handleIdentity(new Request('https://pennykeel.example/api/account/profile',{method:'POST'}),env,user,{...profile,revision})).json();
  }
  return {env,member,read,save};
}

test('identity encryption binds records to member and purpose and rejects tampering or wrong keys',async()=>{
  const env = {PENNYKEEL_IDENTITY_KEY:key()};
  assert.equal(identityKeyConfigured(env),true);
  assert.equal(identityKeyConfigured({}),false);
  assert.equal(identityKeyConfigured({PENNYKEEL_IDENTITY_KEY:'X'.repeat(43)}),false);
  const cipher=await sealIdentity(env,'user-1','mfa-totp','sensitive');
  assert.notEqual(cipher,await sealIdentity(env,'user-1','mfa-totp','sensitive'));
  assert.equal(await openIdentity(env,'user-1','mfa-totp',cipher),'sensitive');
  const damaged=cipher.split('.');
  damaged[2]=(damaged[2][0]==='Z'?'A':'Z')+damaged[2].slice(1);
  const failures=[
    openIdentity(env,'user-1','contact-profile',cipher),
    openIdentity(env,'user-2','mfa-totp',cipher),
    openIdentity(env,'user-1','mfa-totp',damaged.join('.')),
    openIdentity({PENNYKEEL_IDENTITY_KEY:key()},'user-1','mfa-totp',cipher),
    openIdentity({},'user-1','mfa-totp',cipher)
  ];
  await Promise.all(failures.map(result=>assert.rejects(result,{status:503})));
});

test('contact details are optional, encrypted and isolated, clearable, and retained across requests', async t=>{
  const {env,member,read,save}=await setup(t);
  const owner=await member('owner@example.test'), other=await member('other@example.test');
  assert.deepEqual(await read(owner),{...blank,revision:0,editable:true});
  const update=await save(owner,full,0);
  assert.equal(update.phone,'+12525550142');
  assert.equal(update.address.state,'NC');
  assert.deepEqual(await read(owner),update);
  assert.deepEqual(await read(other),{...blank,revision:0,editable:true});
  const dbRow=await env.DB.prepare('SELECT encrypted_profile FROM contact_profiles WHERE member_id=?').bind(owner.id).first();
  for(const text of ['Test Resident','Ocean Test','2525550142','00123']) assert.equal(dbRow.encrypted_profile.includes(text),false);
  assert.equal((await save(owner,blank,1)).revision,2);
  assert.equal((await env.DB.prepare('SELECT encrypted_profile FROM contact_profiles WHERE member_id=?').bind(owner.id).first()).encrypted_profile,null);
  await assert.rejects(save(owner,full,1),{code:409});
  assert.deepEqual(await read(owner),{...blank,revision:2,editable:true});
});

test('contact writes reject competing updates, invalid fields and accidental sample account storage',async t=>{
  const {env,member,read,save}=await setup(t);
  const owner=await member('resident@example.test');
  const sample=await member('sample-'+crypto.randomUUID()+'@example.invalid');
  assert.equal((await read(sample)).editable,false);
  await assert.rejects(save(sample,full,0),{code:403});
  for(const profile of [{...full,phone:'abc'}, {...full,fullName:'bad\nname'}, {...full,address:{...full.address,state:'XX'}},
    {...full,address:{...full.address,zip:'12-345'}}]) await assert.rejects(save(owner,profile,0),{code:400});
  const results=await Promise.allSettled([save(owner,full,0),save(owner,{...full,fullName:'Another Example'},0)]);
  assert.equal(results.filter(row=>row.status==='fulfilled').length,1);
  const rejected=results.find(row=>row.status==='rejected');
  assert.equal(rejected.reason.code,409);
  delete env.PENNYKEEL_IDENTITY_KEY;
  await assert.rejects(read(owner),{status:503});
  await assert.rejects(save(owner,full,1),{code:503});
  assert.equal(await env.DB.prepare('SELECT COUNT(*) FROM contact_profiles').first('COUNT(*)'),1);
});

test('profile API enforces session and same origin and omits contacts from planner responses',async t=>{
  const {api}=await import('../src/api.mjs');
  const {env}=await setup(t);
  const origin='https://planner.example';
  const call=(path,body,cookie,sourceOrigin=origin)=>api(new Request(origin+'/api/'+path,{
    method:body ? 'POST':'GET',headers:{origin:sourceOrigin,'content-type':'application/json',...(cookie?{cookie}:{})},
    body:body?JSON.stringify(body):undefined
  }),env);
  assert.equal((await call('account/profile')).status,401);
  const account=await call('auth/signup',{email:'member@example.test',password:'sample test phrase 2034'});
  assert.equal(account.status,200);
  const cookie=account.headers.get('set-cookie').split(';')[0];
  const form={...full,revision:0};
  assert.equal((await call('account/profile',form,cookie,'https://untrusted.example')).status,403);
  assert.equal((await call('account/profile',form,cookie)).status,200);
  const planner=await call('state',undefined,cookie);
  assert.equal(planner.status,200);
  assert.doesNotMatch(await planner.text(),/Test Resident|Ocean Test|2525550142/);
  const stateRow=await env.DB.prepare('SELECT snapshot FROM households').first('snapshot');
  assert.doesNotMatch(stateRow,/Test Resident|Ocean Test|2525550142/);
});
