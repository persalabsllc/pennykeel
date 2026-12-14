import test from 'node:test';
import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {quietNow,reservePush,deliverReserved} from '../src/alerts.mjs';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';
import {digest,getSnapshot} from '../src/store.mjs';
import {loadWorkspace,saveWorkspace} from '../src/pilot.mjs';
import {runScheduled} from '../src/schedule.mjs';
import {livePanel} from '../public/live-setup.mjs';
import {parsePaycheckFile} from '../public/coach-editor.mjs';
import {askPenney,clearPenney} from '../public/penney.mjs';

const origin='https://pilot.example', day=86_400_000;
const credentials={email:'owner@example.test',password:'An example passphrase 123'};
const start={source:'live',consent:true};
const profile={name:'Test household',timeZone:'UTC',essentialsCents:14000,cushionCents:10000,horizonDays:14,
  goal:'balanced',nextPayday:'2027-03-17'};
const secrets=/access-production-|public-production-|raw-provider-|fake-client-secret|fake-client-id|web\.push\.apple\.com|privateKey|fixture-endpoint-|vapid t=/;
const otp=secret=>{
  const bits=Array.from(secret,c=>'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key=Buffer.from(bits.match(/.{8}/g).map(b=>parseInt(b,2)));
  const counter=Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const mac=createHmac('sha1',key).update(counter).digest();
  return String((mac.readUInt32BE(mac[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
};
function provider(){
  const calls=[], item={item_id:'raw-provider-item'};
  const accounts=['checking','savings'].map((subtype,i)=>({account_id:'raw-provider-'+subtype,type:'depository',
    subtype,name:'Fixture '+subtype,balances:{available:i?300:1500,current:i?300:1500,iso_currency_code:'USD'}}));
  const debit={date:'2027-03-07',account_id:accounts[0].account_id,transaction_id:'raw-provider-transaction',
    amount:15.25,iso_currency_code:'USD',name:'Fixture pending debit',pending:true};
  const bank={calls,accounts,debit,activity:[],stale:false,failRemove:false,status:'HISTORICAL_UPDATE_COMPLETE'};
  bank.fetch=async(url,options)=>{
    const path=new URL(url).pathname;
    calls.push(path);
    assert.equal(url,'https://production.plaid.com'+path);
    assert.equal(options.method,'POST');
    const body=JSON.parse(options.body);
    switch(path) {
      case '/user/create':return Response.json({user_id:'raw-provider-user'});
      case '/link/token/create':return Response.json({link_token:'link-production-fake',expiration:new Date(Date.now()+60000)});
      case '/user/items/get':return Response.json({items:[item]});
      case '/item/public_token/exchange':return Response.json({...item,access_token:'access-production-fake'});
      case '/item/webhook/update':
        assert.equal(body.access_token,'access-production-fake');
        bank.webhook=body.webhook;
        return Response.json({item:{...item,webhook:body.webhook||''}});
      case '/webhook_verification_key/get':
        assert.equal(body.key_id,bank.verificationKey.kid);
        return Response.json({key:bank.verificationKey});
      case '/accounts/get':
      case '/accounts/balance/get':return Response.json({item,accounts});
      case '/transactions/sync':return Response.json({
        added:[debit,...bank.activity].filter(row=>row.account_id===body.options.account_id),
        modified:[],removed:[],has_more:false,transactions_update_status:bank.status
      });
      case '/item/get':return Response.json({item,status:{transactions:{
        last_successful_update:bank.transactionUpdate??new Date(Date.now()-(bank.stale?4*day:60000))
      }}});
      case '/item/remove':return bank.failRemove?Response.json({message:'raw-provider-error'},{status:503}):Response.json({});
      default:throw Error('Unexpected provider endpoint '+path);
    }
  };
  return bank;
}
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-03-07T12:00:00Z')});
  const network=t.mock.method(globalThis,'fetch',async()=>{throw Error('External network disabled');});
  const DB=openDatabase(':memory:'),bank=provider();
  t.after(()=>{DB.close();assert.equal(network.mock.callCount(),0);});
  const key=()=>randomBytes(32).toString('base64url');
  const env={DB,PENNYKEEL_IDENTITY_KEY:key(),PENNYKEEL_LIVE_KEY:key(),PENNYKEEL_LIVE_ORIGIN:origin,
    PLAID_PRODUCTION_CLIENT_ID:'fake-client-id',PLAID_PRODUCTION_SECRET:'fake-client-secret',PLAID_PRODUCTION_FETCH:bank.fetch};
  let cookie='';
  async function request(path,form,extraHeaders={}){
    const result=await api(new Request(origin+'/api/'+path,{method:form?'POST':'GET',headers:{origin,cookie,...extraHeaders,
      'content-type':'application/json'},body:form?JSON.stringify(form):undefined}),env);
    cookie=result.headers.get('set-cookie')?.split(';')[0]??cookie;
    assert.match(result.headers.get('cache-control'),/no-store/);
    const text=await result.text();
    assert.doesNotMatch(text,secrets);
    if(path!=='pilot/link') assert.doesNotMatch(text,/link-production-/);
    assert.doesNotMatch(text,/privateBank|providerUser|accessToken|[Ee]ncrypted[Bb]ox/);
    return {status:result.status,data:JSON.parse(text)};
  }
  async function ok(path,form){
    const {status,data}=await request(path,form);
    assert.equal(status,200,path+' '+JSON.stringify(data));
    return data;
  }
  async function denied(path,form,expected=400){
    const {status,data}=await request(path,form);
    assert.equal(status,expected,path+' '+JSON.stringify(data));
  }
  const {user}=await ok('auth/signup',credentials);
  env.PENNYKEEL_LIVE_MEMBER_ID=user.id;
  const snapshot=async()=>{
    const {state}=await getSnapshot(DB,user.id);
    assert.doesNotMatch(JSON.stringify(state),secrets);
    assert.doesNotMatch(JSON.stringify(state),/link-production-|Fixture pending debit|Fixture checking|Fixture savings/);
    return state;
  };
  async function activate(){
    const {secret}=await ok('security/mfa/start',{password:credentials.password});
    const {recoveryCodes}=await ok('security/mfa/confirm',{code:otp(secret)});
    return recoveryCodes;
  }
  async function link(){
    const codes=await activate();
    assert.equal((await ok('pilot')).live.enabled,true);
    const {linkToken}=await ok('pilot/link',{consent:true});
    assert.equal(linkToken,'link-production-fake');
    await ok('pilot/exchange',{publicToken:'public-production-fake'});
    assert.ok((await snapshot()).privateBank.box);
    const {accounts}=await ok('pilot/accounts',{});
    assert.deepEqual(accounts.map(a=>a.kind).sort(),['checking','savings']);
    const checking=accounts.find(a=>a.kind==='checking').id,savings=accounts.find(a=>a.kind==='savings').id;
    return {checking,savings,codes};
  }
  async function enroll(){
    const {checking,savings,codes}=await link();
    await ok('pilot/select',{checking,savings:[savings],consent:true});
    await ok('profile',profile);
    return codes;
  }
  return {env,DB,bank,ok,denied,request,activate,link,enroll,snapshot};
}

async function alertFixture(t,timeZone) {
  const f=await fixture(t),{env,bank,ok,enroll}=f;
  const url=origin+'/api/alerts/plaid';
  const endpoint='https://web.push.apple.com/fixture-endpoint-1234567890';
  const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
  bank.verificationKey={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'fixture-key',alg:'ES256',use:'sig',expired_at:null};
  const pushes=[];
  env.PENNYKEEL_PUSH_FETCH=async(destination,options)=>{
    pushes.push({destination,options});
    return new Response(null,{status:201});
  };
  // This request is constructed outside the household cookie and Origin helper.
  // The signature rather than the member's browser session authenticates it.
  async function signed(item_id='raw-provider-item',error=false) {
    const body=JSON.stringify({webhook_type:error?'ITEM':'TRANSACTIONS',webhook_code:error?'ERROR':'SYNC_UPDATES_AVAILABLE',
      item_id,environment:'production'},null,2);
    const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
    const header=encode({alg:'ES256',typ:'JWT',kid:bank.verificationKey.kid});
    const claims=encode({iat:Math.floor(Date.now()/1000),request_body_sha256:await digest(body)});
    const input=header+'.'+claims;
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},pair.privateKey,Buffer.from(input));
    const token=input+'.'+Buffer.from(signature).toString('base64url');
    return async(expected=200)=>{
      const response=await api(new Request(url,{method:'POST',body,headers:{
        'Content-Type':'application/json','Plaid-Verification':token
      }}),env);
      const text=await response.text();
      assert.doesNotMatch(text,secrets);
      assert.equal(response.status,expected,'Signed event '+response.status+' '+text);
    };
  }
  await enroll();
  if(timeZone) await ok('profile',{...profile,timeZone});
  await ok('pilot/start',start);
  const {source,primaryAccountId}=(await ok('state')).planning;
  const scope={source,primaryAccountId};
  const {publicKey}=await ok('alerts',{...scope,action:'prepare'});
  assert.match(publicKey,/^[A-Za-z0-9_-]{87}$/);
  assert.equal(bank.webhook,undefined);
  assert.equal(pushes.length,0);
  const enable={...scope,action:'enable',publicKey,endpoint,consent:true};
  const enabled=await ok('alerts',enable);
  assert.equal(enabled.ok,true);
  assert.equal(bank.webhook,url);
  const {deviceId}=(await ok('state')).alerts;
  assert.ok(deviceId);
  assert.equal(pushes.length,0);
  bank.calls.length=0;
  return {...f,signed,pushes,endpoint,device:{...scope,deviceId}};
}

test('opted-in live alerts sync verified payroll once, avoid paid balance reads and stop on opt-out',async t=>{
  const {bank,ok,denied,signed,pushes,endpoint,device,snapshot}=await alertFixture(t);
  const payroll={...bank.debit,amount:-1185.25,name:'Willow Workshop Payroll',pending:false,
    transaction_id:'raw-provider-pay1',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}};
  bank.activity.push(payroll);
  t.mock.timers.tick(20*60000);
  await (await signed('raw-provider-other'))();
  assert.equal(bank.calls.includes('/transactions/sync'),false);
  assert.equal(pushes.length,0);
  const deliver=await signed();
  await deliver();
  assert.ok(bank.calls.includes('/transactions/sync'));
  assert.equal(pushes.length,1);
  const state=await ok('state');
  assert.equal((await ok('bank/feed?source=live')).payday.newIds.length,1);
  assert.equal(state.alerts.items.filter(item=>item.kind==='payday').length,1);
  assert.equal(state.decision.safeToSpendCents,0);
  assert.doesNotMatch(JSON.stringify(await snapshot()),/Willow Workshop|fixture-endpoint/i);
  const syncs=bank.calls.filter(path=>path==='/transactions/sync').length;
  await deliver();
  assert.equal(bank.calls.filter(path=>path==='/transactions/sync').length,syncs);
  assert.equal(pushes.length,1);
  // A fresh webhook covering exactly the same transaction must also be quiet.
  t.mock.timers.tick(20*60000);
  await (await signed())();
  assert.equal(pushes.length,1);
  await denied('alerts',{...device,action:'test'});
  await ok('alerts',{...device,action:'test',confirm:true});
  assert.equal(pushes.length,2);
  for(const {destination,options} of pushes) {
    assert.equal(destination,endpoint);
    assert.equal(options.method,'POST');
    assert.equal(options.body,undefined);
    assert.match(options.headers.Authorization,/^vapid t=/);
    assert.doesNotMatch(JSON.stringify(options),/Willow Workshop|raw-provider-|1185\.25/);
  }
  await ok('alerts',{...device,action:'disable'});
  assert.equal(bank.webhook,null);
  assert.ok(!(await ok('state')).alerts.deviceId);
  assert.equal(bank.calls.includes('/accounts/balance/get'),false);
  assert.equal(bank.calls.includes('/transactions/refresh'),false);
  bank.calls.length=0;
  t.mock.timers.tick(20*60000);
  bank.activity.push({...payroll,transaction_id:'raw-provider-pay2'});
  await (await signed())();
  assert.equal(bank.calls.includes('/transactions/sync'),false);
  assert.equal(pushes.length,2);
});

test('quiet hours keep a posted paycheck in the inbox and a revoked invitation prevents further webhook reads',async t=>{
  const {bank,ok,signed,pushes,env}=await alertFixture(t);
  t.mock.timers.tick(10*3600000); // 22:00 in the household's UTC time zone.
  bank.activity.push({...bank.debit,amount:-890,name:'Willow Workshop Payroll',pending:false,
    transaction_id:'raw-provider-late-pay',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}});
  await (await signed())();
  assert.ok(bank.calls.includes('/transactions/sync'));
  assert.ok((await ok('state')).alerts.items.some(item=>item.kind==='payday'));
  assert.equal(pushes.length,0);
  bank.calls.length=0;
  t.mock.timers.tick(14*3600000);
  delete env.PENNYKEEL_LIVE_MEMBER_ID;
  await (await signed())(404);
  assert.equal(bank.calls.includes('/transactions/sync'),false);
  assert.equal(bank.calls.includes('/accounts/balance/get'),false);
  assert.equal(pushes.length,0);
});

test('a morning check delivers a quiet-hours paycheck once even with a daily snapshot already on file',async t=>{
  const {bank,ok,signed,pushes,device,env}=await alertFixture(t);
  await ok('alerts',{...device,action:'settings',prefs:{kinds:['payday'],quiet:true,start:'11:00',end:'13:00'}});
  bank.activity.push({...bank.debit,amount:-890,name:'Willow Workshop Payroll',pending:false,
    transaction_id:'raw-provider-quiet-pay',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}});
  await (await signed())();
  assert.equal(pushes.length,0);
  bank.calls.length=0;
  t.mock.timers.tick(2*3600000);
  assert.equal((await runScheduled(env)).failed,0);
  assert.equal(pushes.length,1);
  assert.equal((await runScheduled(env)).failed,0);
  assert.equal(pushes.length,1);
  assert.deepEqual(bank.calls,[]);
});

test('read or muted alerts stay silent after quiet hours and across another bank update',async t=>{
  const {bank,ok,denied,signed,pushes,device,env}=await alertFixture(t);
  const prefs={kinds:['payday'],quiet:true,start:'11:00',end:'13:00'};
  await denied('alerts',{...device,action:'settings',prefs:{...prefs,kinds:['bad-type']}});
  await denied('alerts',{...device,action:'settings',prefs:{...prefs,end:prefs.start}});
  await ok('alerts',{...device,action:'settings',prefs});
  const payroll={...bank.debit,amount:-890,name:'Willow Workshop Payroll',pending:false,
    transaction_id:'raw-provider-read-pay',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}};
  bank.activity.push(payroll);
  await (await signed())();
  const {items}= (await ok('state')).alerts;
  assert.deepEqual(items.map(a=>a.kind),['payday']);
  await ok('alerts',{...device,action:'read',ids:[items[0].id]});
  assert.equal((await ok('state')).alerts.items[0].read,true);
  await ok('alerts',{...device,action:'settings',prefs:{...prefs,kinds:[]}});
  bank.activity.push({...payroll,amount:-900,transaction_id:'raw-provider-muted-pay'});
  t.mock.timers.tick(2*3600000);
  await (await signed())();
  assert.deepEqual((await ok('state')).alerts.items,[]);
  assert.equal((await runScheduled(env)).failed,0);
  assert.equal(pushes.length,0);
});

test('a tab opened under a different member cannot load a workspace or update it after a sign-in change',async t=>{
  const {request,env,bank}=await fixture(t);
  const header={'x-pennykeel-member':crypto.randomUUID()};
  for(const path of ['state','bank/feed','pilot','bank/update']) {
    const result=await request(path,path==='bank/update'?{}:null,header);
    assert.equal(result.status,401);
    assert.deepEqual(Object.keys(result.data),['error']);
  }
  assert.equal((await request('state',null,{'x-pennykeel-member':env.PENNYKEEL_LIVE_MEMBER_ID})).status,200);
  assert.deepEqual(bank.calls,[]);
});

test('only the allowlisted MFA account on the configured origin can consent to live Link',async t=>{
  const {env,bank,ok,denied,activate}=await fixture(t);
  const link=()=>denied('pilot/link',{consent:true},403);
  await link();
  await activate();
  for(const [name,invalid] of [['PENNYKEEL_LIVE_MEMBER_ID',crypto.randomUUID()],
    ['PENNYKEEL_LIVE_ORIGIN','https://other.example'],['PENNYKEEL_LIVE_KEY',''],
    ['PENNYKEEL_LIVE_KEY',env.PENNYKEEL_IDENTITY_KEY],['PLAID_PRODUCTION_SECRET','']]){
    const saved=env[name];
    env[name]=invalid;
    assert.equal((await ok('pilot')).live.enabled,false);
    await link();
    env[name]=saved;
  }
  await denied('pilot/link',{consent:false});
  await denied('pilot/exchange',{publicToken:'public-production-fake'},409);
  assert.deepEqual(bank.calls,[]);
});

test('Accounts shows the original setup deadline only while the invited member can still start a review',async t=>{
  const {env,ok,link}=await fixture(t);
  const render=pilot=>livePanel(pilot,{id:'member'},{
    esc:String, note:String, usd:String, action:key=>'['+key+']', nav:key=>'['+key+']',
  });
  const deadline=new Date(Date.now()+day).toISOString();
  const {checking}=await link();
  const choose=await ok('pilot');
  assert.equal(choose.live.setupExpiresAt,deadline);
  const local=new Date(deadline).toLocaleString('en-US',{
    month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short',
  });
  assert.ok(render(choose).includes(local));
  t.mock.timers.tick(3600000);
  await ok('pilot/select',{checking,savings:[],consent:true});
  const selected=await ok('pilot');
  assert.equal(selected.live.setupExpiresAt,deadline);
  assert.ok(render(selected).includes(local));
  assert.doesNotMatch(render(selected),/refresh manually/);
  assert.match(render(selected),/automatically while you use the app/);
  const owner=env.PENNYKEEL_LIVE_MEMBER_ID;
  delete env.PENNYKEEL_LIVE_MEMBER_ID;
  assert.equal(Object.hasOwn((await ok('pilot')).live,'setupExpiresAt'),false);
  env.PENNYKEEL_LIVE_MEMBER_ID=owner;
  await ok('profile',profile);
  await ok('pilot/start',start);
  const active=await ok('pilot');
  assert.equal(Object.hasOwn(active.live,'setupExpiresAt'),false);
  assert.match(render(active),/once a day.*15 minutes.*\[sync\]/s);
  assert.ok(!render(active).includes(local));
});

test('unconfirmed, foreign and mismatched account choices never reach transaction sync',async t=>{
  const {env,ok,denied,bank,link,snapshot}=await fixture(t);
  const {checking,savings}=await link();
  for(const fields of [{consent:false},{checking:savings},{checking:'unrelated'},{savings:[checking]},
    {savings:[savings,savings]},{savings:['unrelated']}]){
    await denied('pilot/select',{checking,savings:[savings],consent:true,...fields});
  }
  assert.equal((await ok('pilot')).live.phase,'choose');
  await denied('pilot/start',start,409);
  assert.ok(!bank.calls.includes('/transactions/sync'));
  bank.calls.length=0;
  t.mock.timers.tick(day);
  assert.equal(Object.hasOwn((await ok('pilot')).live,'setupExpiresAt'),false);
  await denied('pilot/accounts',{},409);
  await runScheduled(env);
  assert.deepEqual(bank.calls,['/item/remove']);
  assert.ok(!(await snapshot()).privateBank);
});

test('fresh live data is required to start, rechecks update one summary and keep bank details private',async t=>{
  const {bank,ok,denied,enroll,snapshot,DB}=await fixture(t);
  await enroll();
  await denied('pilot/start',{...start,consent:false});
  bank.status='NOT_READY';
  await denied('pilot/start',start,409);
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  bank.stale=true;
  await denied('pilot/start',start,409);
  assert.equal((await ok('pilot')).history,null);
  bank.stale=false;
  bank.accounts[0].balances.available=null;
  await denied('pilot/start',start,409);
  bank.accounts[0].balances.available=1500;
  await ok('pilot/start',start);
  const {history}=await ok('pilot');
  assert.equal(history.active,true);
  assert.equal(history.source,'live');
  assert.equal(history.daysReviewed,1);
  assert.equal(history.latest.availableCents,150000);
  assert.ok(Number.isSafeInteger(history.latest.expectedCloseCents));
  bank.accounts[0].balances.available=1310.55;
  const {decision}=await ok('run',{});
  assert.equal(decision.source,'live');
  assert.equal(decision.status,'ready');
  assert.equal(decision.availableCents,131055);
  assert.equal(decision.pendingOutflowCents,1525);
  const updated=(await ok('pilot')).history;
  assert.equal(updated.daysReviewed,1);
  assert.equal(updated.latest.availableCents,131055);
  assert.equal(updated.latest.expectedCloseCents,history.latest.expectedCloseCents);
  await ok('state');
  await ok('plan');
  const {box}=(await snapshot()).privateBank;
  assert.match(box,/^v1\.[\w-]+\.[\w-]+$/);
  assert.ok(!JSON.stringify(await ok('pilot')).includes(box));
  for(const table of ['bank_feeds','bank_transactions','plaid_sandbox_connections'])
    assert.equal(await DB.prepare('SELECT count(*) AS n FROM '+table).first('n'),0);
});

async function coachFixture(t) {
  const f=await fixture(t);
  await f.enroll();
  await f.ok('pilot/start',start);
  const member={'X-PennyKeel-Member':f.env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=async(state,fields,expected=200)=>{
    const {status,data}=await f.request('coach',{
      version:state.coach?.version??0,expectedSource:'live',expectedChecking:state.planning.primaryAccountId,
      expectedPayday:state.profile.nextPayday,expectedEssentials:state.profile.essentialsCents,
      expectedAsOf:state.decision.transactionsSyncedAt,...fields
    },member);
    assert.equal(status,expected,data.error);
    return data;
  };
  return {...f,save,initial:await f.ok('state')};
}

test('manual credit entries stay inside the encrypted live workspace and leave with the review',async t=>{
  const {env,bank,request,initial,ok,snapshot}=await coachFixture(t);
  const header={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const workspace=async()=>{
    const {status,data}=await request('state?include=workspace',null,header);
    assert.equal(status,200);
    return data;
  };
  bank.calls.length=0;
  const form={source:'live',checking:initial.planning.primaryAccountId,version:0,
    action:'collection',id:'',date:'2027-03-07',label:'Fictional Maple Recovery',status:'verified',reported:'yes',
    kind:'third',balanceCents:16300,originalCents:18000,payoffCents:13900,written:true,confirmed:true};
  const example=await request('credit-plan',{action:'example',source:'live',checking:form.checking,version:0,confirmed:true},header);
  assert.equal(example.status,409);
  const saved=await request('credit-plan',form,header);
  assert.equal(saved.status,200,saved.data.error);
  const record=await workspace();
  assert.equal(record.ledger.collections[0].label,form.label);
  assert.equal(record.ledger.collections[0].payoffCents,form.payoffCents);
  assert.equal(record.decision.safeToSpendCents,initial.decision.safeToSpendCents);
  assert.equal(record.decision.debtCents,initial.decision.debtCents);
  const raw=await snapshot();
  assert.ok(raw.privateBank.box);
  for(const data of [raw,saved.data,await ok('state'),await ok('plan')])
    assert.doesNotMatch(JSON.stringify(data),/"(?:ledger|creditLedgers)"|Fictional Maple Recovery/);
  assert.deepEqual(bank.calls,[]);
  t.mock.timers.tick(16*60000);
  await ok('run',{});
  assert.deepEqual((await workspace()).ledger,record.ledger);
  await ok('pilot/erase',{confirm:true});
  assert.equal((await workspace()).ledger,undefined);
  assert.equal((await snapshot()).privateBank,undefined);
});

test('one reviewed check survives the next bank refresh and a new purchase chat without funding extras',async t=>{
  const {ok,save,initial}=await coachFixture(t);
  const date=initial.profile.nextPayday,followingDate='2027-03-31';
  const draft=parsePaycheckFile(JSON.stringify({format:'pennykeel-paycheck-v1',date,followingDate,netCents:243251}),
    {today:'2027-03-07',expectedDate:date});
  const saved=await save(initial,{tab:'income',income:{date:draft.date,followingDate:draft.followingDate,
    baseCents:draft.netCents,otherCents:0,commissionCents:0}});
  assert.equal(saved.paydayReport.expectedCents,draft.netCents);
  assert.equal(saved.decision.safeToSpendCents,initial.decision.safeToSpendCents);
  t.mock.timers.tick(16*60000);
  await ok('run',{});
  const state=await ok('state'), bank=await ok('bank/feed?source=live');
  const plan=await ok('plan');
  assert.equal(plan.paycheck.incomeCents,draft.netCents);
  assert.equal(plan.availableCents,initial.decision.availableCents);
  const c={state,plan,bank,source:'live',bills:[],ready:true};
  clearPenney();
  askPenney('Can I spend $500 on a fish tank next month?',c);
  const reply=askPenney('18th',c);
  assert.match(reply.text,/fish tank.*Apr 18.*2,432\.51.*Mar 17/);
  assert.equal(askPenney('Show the math',c).parts[1][1],draft.netCents);
  clearPenney();
});

test('live personal settings, essential costs and estimated pay stay inside the sealed household',async t=>{
  const {bank,ok,denied,snapshot,save,initial}=await coachFixture(t);
  const personal={nickname:'Finch',tone:'warm',employer:'Glassworks',changingJobs:true,nextEmployer:'Bookbindery',
    changeDate:'2027-03-19',payType:'draw',commuteMiles:18,priority:'Cover transit',commitments:'Studio supplies'};
  const essentials={gasCents:5600,groceriesCents:16800,otherCents:2800};
  const income={date:profile.nextPayday,followingDate:'2027-03-31',label:'Spring draw',
    baseCents:120000,commissionCents:35000,otherCents:1500,lowCents:120000,highCents:175000};
  bank.calls.length=0;
  await denied('coach',{tab:'about',personal},401);
  const about=await save(initial,{tab:'about',personal});
  await save(initial,{tab:'about',personal:{...personal,tone:'direct'}},409);
  const budget=await save(about,{tab:'essentials',essentials});
  assert.equal(budget.profile.essentialsCents,25200);
  const full=await save(budget,{tab:'income',income});
  assert.deepEqual(full.coach,{version:3,personal,essentials,income});
  assert.equal(full.decision.paycheck.incomeCents,156500);
  // The preview covers the 25 days through March 31. Each category is
  // prorated from its 14-day budget and the old flat budget is replaced.
  const p=full.decision.paycheck;
  assert.deepEqual([p.gasCents,p.groceriesCents,p.otherCents,p.essentialsCents],[10000,30000,5000,45000]);
  for(const key of ['availableCents','safeToSpendCents','savingsCents','investingCents','debtCents'])
    assert.equal(full.decision[key],budget.decision[key],key);
  assert.deepEqual((await ok('state')).coach,full.coach);
  const raw=await snapshot();
  assert.ok(raw.privateBank.box);
  assert.equal(raw.coach,undefined);
  assert.doesNotMatch(JSON.stringify(raw),/Finch|Glassworks|Bookbindery|Cover transit|Studio supplies|Spring draw/);
  assert.deepEqual(bank.calls,[]);
  await ok('pilot/erase',{confirm:true});
  assert.equal((await ok('state')).coach,undefined);
});

test('live pay estimates expire with stale balances and pause when payroll may already be in checking',async t=>{
  const {bank,ok,save,initial}=await coachFixture(t);
  const entry={tab:'income',income:{date:'2027-03-09',followingDate:'2027-03-23',
    baseCents:142500,commissionCents:0,otherCents:0}};
  const planned=await save(initial,entry);
  assert.equal(planned.decision.paycheck.incomeCents,142500);
  assert.equal(planned.paydayReport.status,'watching');
  assert.equal(planned.paydayReport.expectedCents,142500);
  t.mock.timers.tick(16*60000);
  assert.equal((await ok('plan')).paycheck,undefined);
  await save(planned,entry,409);
  const credit={...bank.debit,name:'Orchard Payroll',amount:-1425,pending:true,
    transaction_id:'raw-provider-expected',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}};
  bank.activity.push(credit);
  const pending=await ok('run',{});
  assert.equal(pending.decision.paycheck,undefined);
  assert.ok(pending.decision.paycheckHold);
  assert.equal(pending.decision.paydayReview,false);
  await save(planned,entry,409);
  t.mock.timers.tick(60000);
  bank.activity.push({...credit,pending:false,pending_transaction_id:credit.transaction_id,transaction_id:'raw-provider-arrived'});
  bank.accounts[0].balances.available+=1425;
  const posted=await ok('run',{});
  assert.equal(posted.decision.paydayReview,true);
  assert.equal(posted.decision.paycheck,undefined);
  assert.equal(posted.paydayReport.status,'review');
  assert.equal(posted.paydayReport.daysFromExpected,-2);
  assert.equal(posted.paydayReport.deltaCents,0);
  await save(posted,entry,409);
  const feed=await ok('bank/feed?source=live');
  const confirmed=await ok('payday',{source:'live',primaryAccountId:posted.planning.primaryAccountId,asOf:feed.asOf,
    expectedPayday:entry.income.date,reviewIds:feed.payday.newIds,nextPayday:entry.income.followingDate});
  assert.equal(confirmed.coach.income,null);
  assert.equal(confirmed.decision.availableCents,292500);
  assert.equal(confirmed.paydayReport.status,'confirmed');
  assert.equal(confirmed.paydayReport.expectedCents,142500);
  assert.equal(confirmed.paydayReport.upcoming.date,entry.income.followingDate);
  assert.deepEqual((await ok('state')).paydayReport,confirmed.paydayReport);
  assert.equal(confirmed.decision.paycheck,undefined);
  assert.equal((await ok('state')).coach.income,null);
});

test('split checks reconcile once, survive confirmation, and lose the comparison if corrected',async t=>{
  const {bank,ok,save,initial,snapshot}=await coachFixture(t);
  const entry={tab:'income',income:{date:'2027-03-07',followingDate:'2027-03-22',
    baseCents:120000,commissionCents:35000,otherCents:0}};
  const waiting=await save(initial,entry);
  assert.equal(waiting.paydayReport.status,'check');
  assert.equal(waiting.paydayReport.postedCents,null);
  const credit={...bank.debit,name:'Rainier Auto Payroll',amount:-1200,pending:false,
    transaction_id:'raw-provider-draw',personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}};
  bank.activity.push(credit);
  bank.accounts[0].balances.available+=1200;
  const first=await ok('run',{});
  assert.equal(first.paydayReport.deltaCents,-35000);
  const confirm=async()=>{
    const feed=await ok('bank/feed?source=live');
    return ok('payday',{source:'live',primaryAccountId:first.planning.primaryAccountId,asOf:feed.asOf,
      expectedPayday:(await ok('state')).profile.nextPayday,reviewIds:feed.payday.newIds,nextPayday:entry.income.followingDate});
  };
  const afterDraw=await confirm();
  const following={date:entry.income.followingDate,followingDate:'2027-04-07',
    baseCents:110000,commissionCents:50000,otherCents:0};
  await save(afterDraw,{tab:'income',income:following});
  t.mock.timers.tick(60000);
  bank.activity.push({...credit,name:'Rainier Auto commission',amount:-400,transaction_id:'raw-provider-commission'});
  bank.accounts[0].balances.available+=400;
  const review=await ok('run',{});
  assert.equal(review.paydayReport.status,'review');
  assert.equal(review.paydayReport.postedCents,160000);
  assert.equal(review.paydayReport.deltaCents,5000);
  assert.equal(review.paydayReport.deposits.length,2);
  assert.equal(review.decision.safeToSpendCents,0);
  const confirmed=await confirm();
  assert.equal(confirmed.paydayReport.status,'confirmed');
  assert.equal(confirmed.paydayReport.deltaCents,5000);
  assert.equal(confirmed.decision.availableCents,310000);
  assert.equal(confirmed.coach.income.date,following.date);
  assert.equal(confirmed.coach.income.commissionCents,following.commissionCents);
  assert.equal(confirmed.decision.paycheck.incomeCents,160000);
  assert.deepEqual((await ok('state')).coach.income,confirmed.coach.income);
  assert.doesNotMatch(JSON.stringify(await snapshot()),/Rainier|paydayRecord|paydayReport/);
  t.mock.timers.tick(16*60000);
  assert.equal((await ok('state')).paydayReport,undefined);
  bank.activity.pop();
  bank.accounts[0].balances.available-=400;
  const changed=await ok('run',{});
  assert.equal(changed.paydayReport.status,'changed');
  assert.equal(changed.paydayReport.postedCents,null);
  await ok('pilot/erase',{confirm:true});
  assert.equal((await ok('state')).paydayReport,undefined);
});

test('a new posted paycheck pauses extras until the current deposit and next date are reviewed',async t=>{
  const {env,bank,ok,denied,enroll,snapshot}=await fixture(t);
  const feed=()=>ok('bank/feed?source=live');
  const payroll={...bank.debit,name:'Windmill Studio Payroll',amount:-1288.75,pending:false,
    transaction_id:'raw-provider-pay1',date:'2027-02-26',
    personal_finance_category:{primary:'INCOME',detailed:'INCOME_WAGES'}};
  const pending={...payroll,name:'Juniper Workshop Payroll',transaction_id:'raw-provider-pending',
    date:'2027-03-07',amount:-654.25,pending:true};
  bank.activity.push(payroll,pending);
  await enroll();
  await ok('pilot/start',start);
  const baseline=(await ok('pilot')).history.latest;
  const initial=await feed();
  assert.deepEqual(initial.payday.newIds,[]);
  assert.equal(initial.payday.sources.length,1);
  assert.equal(initial.payday.sources[0].deposits[0].amountCents,128875);
  assert.equal((await ok('plan')).paydayReview,false);

  // A different employer's deposit posts with a new ID, replacing pending activity.
  t.mock.timers.tick(day);
  bank.activity.push({...pending,pending:false,date:'2027-03-08',transaction_id:'raw-provider-posted',
    pending_transaction_id:pending.transaction_id},
    {...payroll,date:'2027-03-08',transaction_id:'raw-provider-savings',account_id:bank.accounts[1].account_id});
  bank.accounts[0].balances.available+=654.25;
  await runScheduled(env);
  const current=await ok('state'), received=await feed();
  const {payday:{newIds,sources}}=received;
  assert.equal(sources.length,2);
  assert.equal(sources[0].deposits[0].amountCents,65425);
  assert.deepEqual(newIds,[sources[0].deposits[0].id]);
  assert.equal(current.decision.paydayReview,true);
  for(const key of ['monthlyFunRemainingCents','safeToSpendCents','savingsCents','investingCents','debtCents'])
    assert.equal(current.decision[key],0,key);
  const review={source:'live',primaryAccountId:current.planning.primaryAccountId,asOf:received.asOf,
    expectedPayday:current.profile.nextPayday,reviewIds:newIds,nextPayday:'2027-03-22'};
  t.mock.timers.tick(60000);
  await ok('run',{});
  const repeated=await feed();
  assert.deepEqual(repeated.payday.newIds,newIds);
  bank.calls.length=0;
  await denied('payday',review,409);
  review.asOf=repeated.asOf;
  for(const mismatch of [{source:'sample'},{expectedPayday:'2027-03-18'},{primaryAccountId:'other'},
    {reviewIds:[]},{reviewIds:['unknown']}])
    await denied('payday',{...review,...mismatch},409);
  for(const nextPayday of ['2027-03-07','2027-02-29','2031-01-01'])
    await denied('payday',{...review,nextPayday});
  assert.deepEqual((await feed()).payday.newIds,newIds);
  assert.deepEqual((await ok('state')).profile,current.profile);
  const confirmed=await ok('payday',review);
  assert.deepEqual(confirmed.profile,{...current.profile,nextPayday:review.nextPayday});
  assert.equal(confirmed.decision.paydayReview,false);
  assert.equal(confirmed.decision.availableCents,215425);
  assert.equal(confirmed.decision.forecast.openingCents,215425-1525);
  assert.ok(confirmed.decision.safeToSpendCents>0);
  await denied('profile',{...current.profile,expectedPayday:current.profile.nextPayday,
    expectedSource:'live',expectedChecking:review.primaryAccountId},409);
  assert.deepEqual((await ok('state')).profile,confirmed.profile);
  assert.deepEqual((await feed()).payday.newIds,[]);
  await denied('payday',review,409);
  assert.deepEqual(bank.calls,[]);
  await ok('run',{});
  assert.deepEqual((await feed()).payday.newIds,[]);
  const {history}=await ok('pilot');
  assert.equal(history.daysReviewed,2);
  assert.equal(history.reviews.at(-1).expectedCloseCents,baseline.expectedCloseCents);
  for(const result of [current,confirmed,history,await snapshot()]){
    const serialized=JSON.stringify(result);
    assert.doesNotMatch(serialized,/windmill|juniper/i);
    assert.ok(!serialized.includes(newIds[0]));
  }
});

test('incomplete reads neither replay old paychecks nor swallow new or reclassified deposits',async t=>{
  const {env,DB,bank,ok,enroll,denied}=await fixture(t);
  const feed=()=>ok('bank/feed?source=live');
  const old={...bank.debit,name:'Elm Studio Payroll',amount:-800,pending:false,transaction_id:'raw-provider-old'};
  const unclassified={...old,name:'Brook Workshop',date:'2027-03-04',amount:-645,transaction_id:'raw-provider-credit'};
  bank.activity.push(old,unclassified);
  await enroll();
  await ok('pilot/start',start);
  const original=(await feed()).payday.sources[0].deposits[0].id;
  // Simulate an active review created before the encrypted baseline existed.
  const id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const {revision,state}=await loadWorkspace(env,DB,id,new Date().toISOString(),origin);
  delete state.feedCache.paydayBaseline;
  await saveWorkspace(env,DB,id,revision,state);

  const saved = await feed();
  t.mock.timers.tick(60000);
  bank.status='NOT_READY';
  const held=(await ok('run',{})).decision;
  assert.equal(held.status,'hold');
  assert.equal(held.forecast,null);
  assert.equal(held.previewForecast,undefined);
  const incomplete=await feed();
  assert.equal(incomplete.historyStatus,'NOT_READY');
  assert.equal(incomplete.asOf,saved.asOf);
  assert.deepEqual(incomplete.payday.sources,saved.payday.sources);
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  await ok('run',{});
  assert.deepEqual((await feed()).payday.newIds,[]);

  t.mock.timers.tick(day);
  bank.status='INITIAL_UPDATE_COMPLETE';
  bank.activity.push({...old,date:'2027-03-08',transaction_id:'raw-provider-new'});
  unclassified.personal_finance_category={primary:'INCOME',detailed:'INCOME_WAGES'};
  await ok('run',{});
  const provisional=await feed();
  assert.deepEqual(provisional.payday.newIds,[]);
  const deposits=provisional.payday.sources.flatMap(s=>s.deposits);
  assert.equal(deposits.length,3);
  const expected=deposits.filter(d=>d.id!==original).map(d=>d.id);
  assert.equal(expected.length,2);
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  assert.equal((await ok('run',{})).decision.paydayReview,true);
  assert.deepEqual((await feed()).payday.newIds,expected);
  const current=await ok('state');
  const confirmation={source:'live',primaryAccountId:current.planning.primaryAccountId,asOf:(await feed()).asOf,
    expectedPayday:current.profile.nextPayday,reviewIds:expected,nextPayday:'2027-03-22'};
  t.mock.timers.tick(16*60000);
  await denied('payday',confirmation,409);
  assert.deepEqual((await feed()).payday.newIds,expected);
  bank.activity=[old];
  await ok('run',{});
  assert.deepEqual((await feed()).payday.newIds,[]);
  assert.equal((await ok('plan')).paydayReview,false);
});

test('an incomplete live feed prevents deleting an apparently open bill or pruning it through its schedule',async t=>{
  const {ok,bank,enroll,denied}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const saved=await ok('bills',{label:'Power service',amountCents:4200,dueDate:'2027-03-10',
    recurrence:'monthly',amountMode:'fixed',priority:'essential',verified:true,status:'open',reflected:false});
  const schedule=saved.billTemplates[0];
  bank.status='INITIAL_UPDATE_COMPLETE';
  await ok('run',{});
  assert.equal((await ok('bank/feed?source=live')).matches[0].status,'open');
  await denied('bills',{id:saved.bills[0].id,remove:true},409);
  await denied('templates',{...schedule,enabled:false},409);
  const held=await ok('state');
  assert.deepEqual(held.bills,saved.bills);
  assert.deepEqual(held.billTemplates,saved.billTemplates);
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  await ok('run',{});
  const paused=await ok('templates',{...schedule,enabled:false});
  assert.equal(paused.bills.length,0);
});
test('deleting one live monthly bill updates reserves and keeps other months after reload and sync',async t=>{
  const {ok,bank,enroll}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const before=await ok('bills',{label:'Equipment loan',amountCents:25700,dueDate:'2027-03-07',
    recurrence:'monthly',amountMode:'fixed',priority:'essential',verified:true,status:'open',reflected:false});
  const [march,april]=before.bills;
  assert.equal(march.occurrenceMonth,'2027-03');
  assert.equal(april.occurrenceMonth,'2027-04');
  assert.equal(before.decision.billsReservedCents,25700);
  const dueDates=plan=>plan.forecast.days.filter(d=>d.billsCents>0).map(d=>d.date);
  assert.deepEqual(dueDates(before.decision),['2027-03-07','2027-04-07','2027-05-07']);
  bank.calls.length=0;
  const removed=await ok('bills',{id:march.id,remove:true});
  const reloaded=await ok('state');
  assert.deepEqual(bank.calls,[]);
  const refreshed=await ok('run',{});
  for(const state of [removed,reloaded,refreshed]){
    assert.deepEqual(state.bills,[april]);
    assert.deepEqual(state.billTemplates,before.billTemplates);
    assert.deepEqual(state.decision.actions.map(a=>a.billId),[april.id]);
    assert.equal(state.decision.billsReservedCents,0);
    assert.deepEqual(dueDates(state.decision),['2027-04-07','2027-05-07']);
  }
  assert.equal((await ok('pilot')).live.phase,'active');
});

test('live briefing shares only plan totals on request and discards a result if the plan changes',async t=>{
  const {env,bank,ok,request,enroll,snapshot}=await fixture(t);
  const answer={summary:'pendingDebits',watch:'Check pending debits before planning more spending.'};
  const reply=()=>Response.json({status:'completed',output:[{type:'message',role:'assistant',
    content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
  env.FETCH=t.mock.fn(reply);
  await enroll();
  for(const [label,amountCents] of [['Maple Power',7463],['Pine Water',6539]])
    await ok('bills',{label,amountCents,dueDate:'2027-03-09',priority:'essential',verified:true,status:'open',reflected:false});
  await ok('pilot/start',start);
  assert.equal((await ok('state')).analyst.status,'unconfigured');
  env.OPENAI_API_KEY='fixture-only';
  await ok('run',{});
  const before=await ok('state'), saved=await snapshot();
  assert.equal(before.analyst.status,'ready');
  const form={...start,snapshot:before.analyst.snapshot,focus:'today',allowPlanSummary:true};
  const ask=changes=>request('analyst',{...form,...changes},{'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID});
  bank.calls.length=0;
  assert.equal((await ask({consent:false})).status,400);
  assert.equal(env.FETCH.mock.callCount(),0);
  const result=await ask();
  assert.equal(result.status,200);
  const summary='Your checking balance is $1,500.00. Your plan allows $109.41 for extras through Mar 17, 2027. '+
    'The plan accounts for $15.25 in pending debits that may still reduce your balance.';
  assert.deepEqual(result.data,{summary,watch:answer.watch,engine:'openai',snapshot:form.snapshot,focus:form.focus});
  assert.equal(env.FETCH.mock.callCount(),1);
  const [url,options]=env.FETCH.mock.calls[0].arguments;
  assert.equal(url,'https://api.openai.com/v1/responses');
  assert.equal(JSON.parse(options.body).store,false);
  assert.doesNotMatch(options.body,secrets);
  assert.doesNotMatch(options.body,/Fixture|Maple Power|Pine Water|7463|6539|Test household|owner@example|billCounts|needVerification/i);
  for(const id of [env.PENNYKEEL_LIVE_MEMBER_ID,before.planning.primaryAccountId,form.snapshot,...before.bills.map(b=>b.id)])
    assert.ok(!options.body.includes(id));
  assert.deepEqual((await ok('state')).decision,before.decision);
  assert.deepEqual(await snapshot(),saved);

  env.FETCH=t.mock.fn(async()=>new Response(null,{status:503}));
  const backup=await ask({focus:'payday'});
  assert.equal(backup.status,200);
  assert.equal(backup.data.engine,'plan');
  assert.match(backup.data.summary,/Mar 17, 2027/);
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.deepEqual(await snapshot(),saved);

  env.FETCH=t.mock.fn(async()=>{
    await ok('profile',{...profile,cushionCents:12500});
    return reply();
  });
  assert.equal((await ask()).status,409);
  assert.equal((await ask()).status,409);
  const updated=await ok('state');
  assert.equal(updated.decision.cushionCents,12500);
  t.mock.timers.tick(16*60000);
  assert.equal((await ok('state')).analyst.status,'hold');
  assert.equal((await ask({snapshot:updated.analyst.snapshot})).status,409);
  assert.equal(env.FETCH.mock.callCount(),1);
  assert.deepEqual(bank.calls,[]);
});

test('private review seals its AI choice, suppresses replies after revocation and allows revoking during a hold',async t=>{
  const {env,ok,request,enroll,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  env.OPENAI_API_KEY='fixture-only';
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=(mode,scope)=>request('analyst/privacy',{mode,scope},headers);
  const initial=await ok('state');
  const {status,data:{analyst}}=await save('remember',initial.analyst.scope);
  assert.equal(status,200);
  assert.equal(analyst.mode,'remember');
  assert.equal((await snapshot()).analystPrivacy,undefined);
  assert.deepEqual((await ok('state')).analyst,analyst);
  const ask=()=>request('analyst',{source:'live',focus:'today',snapshot:analyst.snapshot,
    useRemembered:true,includePreview:true,allowPlanSummary:true},headers);
  env.FETCH=t.mock.fn(async()=>{
    const revocation=await save('off',analyst.scope);
    assert.equal(revocation.status,200);
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',
      content:[{type:'output_text',text:JSON.stringify({summary:'incomeTiming',watch:'Check the deposit.'})}]}]});
  });
  assert.equal((await ask()).status,409);
  assert.equal((await ask()).status,409);
  const off=(await ok('state')).analyst;
  assert.equal(off.mode,'off');
  assert.equal((await save('remember',off.scope)).status,200);
  t.mock.timers.tick(16*60000);
  const stale=(await ok('state')).analyst;
  assert.equal(stale.status,'hold');
  assert.equal(stale.mode,'remember');
  assert.equal((await save('off',stale.scope)).status,200);
  assert.equal((await save('remember',(await ok('state')).analyst.scope)).status,409);
  env.OPENAI_API_KEY='';
  const disabled=(await ok('state')).analyst;
  assert.equal(disabled.status,'unconfigured');
  assert.equal(disabled.mode,'off');
  assert.equal((await save('ask',disabled.scope)).status,200);
  assert.equal(env.FETCH.mock.callCount(),1);
});

test('manual live checks keep a changed balance separate from delayed cash and pending activity',async t=>{
  const {ok,bank,enroll}=await fixture(t);
  bank.transactionUpdate='2027-03-06T21:10:00.000Z';
  Object.assign(bank.debit,{date:'2027-03-05',name:'Fixture shop',pending:false});
  await enroll();
  await ok('pilot/start',start);
  const activity=()=>ok('bank/feed?source=live');
  const before=await activity();
  bank.calls.length=0;
  t.mock.timers.tick(5*60000);
  bank.accounts[0].balances.available=2230;
  const first=(await ok('run',{})).decision;
  const delayed=await activity();
  assert.equal(first.availableCents,223000);
  assert.equal(first.pendingOutflowCents,0);
  assert.equal(delayed.providerUpdatedAt,bank.transactionUpdate);
  assert.equal(first.providerUpdatedAt,delayed.providerUpdatedAt);
  assert.equal(first.transactionsSyncedAt,delayed.asOf);
  assert.ok(delayed.asOf>before.asOf);
  assert.deepEqual(delayed.transactions,before.transactions);
  assert.deepEqual(delayed.payday.newIds,[]);

  // Only the next import contains the actual rows. The Item timestamp alone
  // must never suppress new evidence or create a second copy of the deposit.
  bank.activity.push(
    {...bank.debit,transaction_id:'raw-provider-cash',date:'2027-03-07',name:'Cash deposit',amount:-730},
    {...bank.debit,transaction_id:'raw-provider-cafe',date:'2027-03-07',name:'Fixture cafe',amount:38.65,pending:true}
  );
  for(let i=0;i<2;i++) {
    t.mock.timers.tick(5*60000);
    const plan=(await ok('run',{})).decision;
    const feed=await activity();
    assert.equal(feed.providerUpdatedAt,delayed.providerUpdatedAt);
    assert.ok(feed.asOf>delayed.asOf);
    assert.equal(feed.transactions.length,3);
    const today=feed.transactions.filter(tx=>tx.date==='2027-03-07');
    assert.deepEqual(today.map(tx=>[tx.amountCents,tx.pending]).sort(),[[-73000,false],[3865,true]]);
    assert.deepEqual(feed.payday.sources,[]);
    assert.deepEqual(feed.payday.newIds,[]);
    assert.equal(plan.availableCents,223000);
    assert.equal(plan.pendingOutflowCents,3865);
    assert.equal(plan.forecast.openingCents,223000-3865);
  }
  assert.equal(bank.calls.filter(path=>path==='/accounts/balance/get').length,3);
  assert.equal(bank.calls.includes('/transactions/refresh'),false);
});

test('live matching protects pending bills, recognizes posting and pauses spending on stale reads',async t=>{
  const {env,ok,denied,bank,enroll,snapshot}=await fixture(t);
  const [code]=await enroll();
  // Even with optional model integration configured, live details stay in the local rules engine.
  env.OPENAI_API_KEY='fixture-only';
  env.FETCH=t.mock.fn(async()=>{throw Error('Unexpected model request');});
  await ok('bills',{label:bank.debit.name,amountCents:1525,dueDate:'2027-03-07',priority:'essential',
    verified:true,status:'open',reflected:false});
  await ok('pilot/start',start);
  await denied('security/mfa/disable',{password:credentials.password,code},409);
  await denied('connect',{scenario:'steady',consent:true},409);
  const plan=await ok('plan');
  assert.equal(plan.actions[0].status,'pending');
  assert.equal(plan.actions[0].decision,'wait');
  assert.equal(plan.billsReservedCents,1525);
  assert.equal(plan.pendingOutflowCents,0);
  const removal={id:plan.actions[0].billId,remove:true};
  await denied('bills',removal,409);
  bank.debit.pending=false;
  bank.accounts[0].balances.available-=bank.debit.amount;
  const {decision}=await ok('run',{});
  assert.equal(decision.actions[0].status,'matched');
  assert.equal(decision.billsReservedCents,0);
  await denied('bills',removal,409);
  assert.equal((await ok('state')).bills[0].id,removal.id);
  assert.equal((await ok('bank/feed?source=live')).matches[0].creditorConfirmed,false);
  assert.equal((await ok('pilot')).history.latest.matched,1);
  bank.stale=true;
  const held=(await ok('run',{})).decision;
  assert.equal(held.status,'hold');
  assert.equal(held.safeToSpendCents,0);
  assert.equal(held.forecast,null);
  assert.equal((await ok('pilot')).history.latest.allowanceCents,null);
  assert.equal(env.FETCH.mock.callCount(),0);
  assert.deepEqual((await snapshot()).bills,[]);
});

test('a balance refresh finishing after disconnect cannot recreate the private workspace',async t=>{
  const {env,ok,request,bank,enroll,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>{
    const result=await bank.fetch(url,options);
    if(url.endsWith('/accounts/balance/get')){
      entered.resolve();
      await release.promise;
    }
    return result;
  };
  const inflight=request('run',{});
  const pending=await Promise.race([entered.promise,inflight]);
  assert.equal(pending,undefined,'Review should reach the balance provider');
  try { await ok('pilot/erase',{confirm:true}); }
  finally { release.resolve(); }
  const response=await inflight;
  assert.equal(response.status,409);
  assert.ok(!(await snapshot()).privateBank);
  assert.equal((await ok('pilot')).history,null);
});

test('a failed removal retains an encrypted retry handle and confirmed removal purges the pilot',async t=>{
  const {ok,denied,bank,enroll,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  await denied('pilot/erase',{confirm:false});
  assert.ok(!bank.calls.includes('/item/remove'));
  bank.failRemove=true;
  await denied('pilot/erase',{confirm:true},503);
  const partial=await ok('pilot');
  assert.equal(partial.live.phase,'revoking');
  assert.deepEqual(partial.live.accounts,[]);
  assert.equal(partial.history,null);
  assert.ok((await snapshot()).privateBank.box);
  bank.failRemove=false;
  await ok('pilot/erase',{confirm:true});
  assert.equal(bank.calls.filter(p=>p==='/item/remove').length,2);
  assert.equal((await ok('pilot')).history,null);
  const state=await snapshot();
  assert.ok(!state.privateBank);
  assert.notEqual(state.planning.source,'live');
});

test('a scheduled review uses the next available balance only once each household day',async t=>{
  const {env,ok,bank,enroll}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const initial=(await ok('pilot')).history.latest;
  bank.calls.length=0;
  await runScheduled(env);
  assert.deepEqual(bank.calls,[]);
  bank.accounts[0].balances.available=1400;
  t.mock.timers.tick(day);
  await runScheduled(env);
  const {history}=await ok('pilot');
  assert.equal(history.daysReviewed,2);
  assert.equal(history.comparisonCount,1);
  assert.equal(history.previous.observedNextCents,140000);
  assert.equal(history.previous.errorCents,140000-initial.expectedCloseCents);
  assert.equal(bank.calls.filter(p=>p==='/accounts/balance/get').length,1);
  bank.calls.length=0;
  await runScheduled(env);
  assert.deepEqual(bank.calls,[]);
});

test('day 61 never reads bank activity, even after the owner signs in with MFA again',async t=>{
  const {env,ok,request,bank,enroll}=await fixture(t);
  const [code]=await enroll();
  await ok('pilot/start',start);
  bank.calls.length=0;
  t.mock.timers.tick(60*day);
  const {challenge}=await ok('auth/signin',credentials);
  await ok('auth/mfa',{challenge,code});
  const {history,live}=await ok('pilot');
  assert.equal(live.phase,'finished');
  assert.equal(history.active,false);
  assert.equal(history.dayNumber,60);
  assert.deepEqual(bank.calls,[]);
  assert.equal((await request('run',{})).status,409);
  await runScheduled(env);
  assert.deepEqual(bank.calls,['/item/remove']);
  await runScheduled(env);
  assert.deepEqual(bank.calls,['/item/remove']);
  assert.equal((await request('run',{})).status,409);
  const finished=await ok('pilot');
  assert.deepEqual(finished.history,history);
  assert.deepEqual(finished.live.accounts,[]);
  assert.ok(!bank.calls.some(p=>p.startsWith('/accounts/')||p==='/transactions/sync'));
});

test('removing the invitation locks private data without locking the stop control',async t=>{
  const {env,bank,ok,enroll,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  delete env.PENNYKEEL_LIVE_MEMBER_ID;
  bank.calls.length=0;
  assert.deepEqual((await ok('state')).accounts,[]);
  assert.equal((await ok('pilot')).history,null);
  assert.equal((await ok('pilot')).live.enabled,false);
  await ok('pilot/erase',{confirm:true});
  assert.deepEqual(bank.calls,['/item/remove']);
  assert.ok(!(await snapshot()).privateBank);
});

test('a wrong encryption key still permits a stop request and cleanup on restoration',async t=>{
  const {env,bank,ok,enroll,snapshot,denied}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const saved=env.PENNYKEEL_LIVE_KEY;
  env.PENNYKEEL_LIVE_KEY=randomBytes(32).toString('base64url');
  bank.calls.length=0;
  assert.deepEqual((await ok('state')).accounts,[]);
  await denied('pilot/erase',{confirm:true},503);
  env.PENNYKEEL_LIVE_KEY=saved;
  assert.equal((await ok('pilot')).disconnectPending,true);
  assert.deepEqual((await ok('state')).accounts,[]);
  await runScheduled(env);
  assert.deepEqual(bank.calls,['/item/remove']);
  assert.ok(!(await snapshot()).privateBank);
});

test('a setup expiring in the middle of a refresh cannot become an active review',async t=>{
  const {env,bank,ok,enroll,denied}=await fixture(t);
  await enroll();
  const fetch=bank.fetch;
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>{
    const result=await fetch(url,options);
    if(url.endsWith('/item/get')) t.mock.timers.tick(day);
    return result;
  };
  bank.calls.length=0;
  await denied('pilot/start',start,409);
  assert.equal((await ok('pilot')).history,null);
  assert.ok(!bank.calls.includes('/accounts/balance/get'));
});

test('automatic imports are scoped, rate limited, and independent of starting a review',async t=>{
  const {bank,ok,denied,link,env}=await fixture(t);
  const {checking,savings}=await link();
  const body={source:'live',primaryAccountId:checking};
  await denied('bank/update',body,409);
  await ok('pilot/select',{checking,savings:[savings],consent:true});
  bank.calls.length=0;
  for(const invalid of [{},{source:'sample',primaryAccountId:checking},{...body,primaryAccountId:savings}])
    await denied('bank/update',invalid,409);
  assert.deepEqual(bank.calls,[]);
  bank.status='NOT_READY';
  assert.deepEqual(await ok('bank/update',body),{ok:true});
  assert.equal((await ok('pilot')).history,null);
  assert.equal((await ok('plan')).status,'hold');
  bank.calls.length=0;
  await denied('bank/update',body,429);
  assert.deepEqual(bank.calls,[]);
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  t.mock.timers.tick(60000);
  await ok('bank/update',body);
  assert.ok(bank.calls.includes('/transactions/sync'));
  assert.equal((await ok('plan')).status,'hold'); // setup still has a missing payday
  bank.calls.length=0;
  await ok('bank/update',body);
  await ok('profile',profile);
  assert.equal((await ok('plan')).status,'ready');
  assert.deepEqual(bank.calls,[]);
  assert.equal((await ok('pilot')).history,null);
  await ok('pilot/start',start);
  bank.calls.length=0;
  t.mock.timers.tick(14*60000);
  await ok('bank/update',body);
  assert.deepEqual(bank.calls,[]);
  t.mock.timers.tick(2*60000);
  const stale=await ok('plan');
  assert.equal(stale.previewOnly,true);
  assert.equal(stale.safeToSpendCents,0);
  bank.accounts[0].balances.available=2110;
  await ok('bank/update',body);
  assert.equal(bank.calls.filter(x=>x==='/accounts/balance/get').length,1);
  assert.equal((await ok('plan')).availableCents,211000);
  assert.equal((await ok('pilot')).history.daysReviewed,1);
  t.mock.timers.tick(16*60000);
  delete env.PENNYKEEL_LIVE_MEMBER_ID;
  bank.calls.length=0;
  await denied('bank/update',body,409);
  assert.deepEqual(bank.calls,[]);
});

// Isolate bank failure pushes from other legitimate alerts on a fresh plan.
async function connectionFixture(t) {
  const f=await alertFixture(t);
  await f.ok('alerts',{...f.device,action:'settings',prefs:{kinds:['connection'],quiet:false,start:'21:00',end:'08:00'}});
  return f;
}

test('a temporary transaction error recovers within the update without an extra balance read or connection alert',async t=>{
  const {bank,env,device,ok,pushes}=await connectionFixture(t);
  t.mock.timers.tick(16*60000);
  let attempts=0;
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>{
    if(url.endsWith('/transactions/sync') && !attempts++)
      return Response.json({error_code:'INTERNAL_SERVER_ERROR'},{status:503});
    return bank.fetch(url,options);
  };
  await ok('bank/update',device);
  assert.equal(attempts,3); // two selected accounts and one retry
  assert.equal(bank.calls.filter(path=>path==='/accounts/get').length,1);
  assert.equal(bank.calls.filter(path=>path==='/accounts/balance/get').length,1);
  const state=await ok('state');
  assert.equal(state.decision.status,'ready');
  assert.ok(!state.alerts.items.some(a=>a.kind==='connection'));
  assert.equal(pushes.length,0);
});

test('an interrupted balance check holds spending quietly until the visible tab retries, then clears',async t=>{
  const {bank,env,ok,device,pushes}=await connectionFixture(t);
  const warn=t.mock.method(console,'warn',()=>{});
  t.mock.timers.tick(16*60000);
  let attempts=0;
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>{
    if(url.endsWith('/accounts/balance/get') && !attempts++) throw new DOMException('raw-provider-secret','TimeoutError');
    return bank.fetch(url,options);
  };
  await ok('bank/update',device);
  const state=await ok('state'),feed=await ok('bank/feed?source=live');
  assert.equal(attempts,1);
  assert.equal(feed.connected,false);
  assert.equal(feed.retryPending,true);
  assert.equal(state.decision.status,'hold');
  assert.equal(state.decision.safeToSpendCents,0);
  assert.equal(state.decision.availableCents,null);
  assert.deepEqual(state.alerts.items,[]);
  assert.equal(pushes.length,0);
  assert.deepEqual(warn.mock.calls[0].arguments,['PennyKeel bank read','balance','timeout','retry']);
  t.mock.timers.tick(60_000);
  await ok('bank/update',device);
  assert.equal(attempts,2);
  assert.equal((await ok('state')).decision.status,'ready');
  assert.equal((await ok('bank/feed?source=live')).retryPending,undefined);
  assert.equal(pushes.length,0);
});

test('a repeated interruption notifies once and a manual check clears the warning',async t=>{
  const {bank,env,ok,device,pushes}=await connectionFixture(t);
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>url.endsWith('/accounts/balance/get')
    ? new Response('upstream outage',{status:502}) : bank.fetch(url,options);
  for(let attempt=0;attempt<3;attempt++) {
    t.mock.timers.tick(attempt===0?16*60000:60000);
    await ok('bank/update',device);
    const state=await ok('state');
    assert.equal(state.decision.status,'hold');
    assert.deepEqual(state.alerts.items.map(a=>a.kind),attempt?['connection']:[]);
    assert.equal(pushes.length,attempt?1:0);
  }
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  assert.equal((await ok('run',{})).decision.status,'ready');
  assert.ok(!(await ok('state')).alerts.items.some(a=>a.kind==='connection'));
});

test('an open-tab retry cannot hide a confirmed bank error or suppress the alert indefinitely',async t=>{
  const {bank,env,ok,signed,pushes}=await connectionFixture(t);
  const offline=async(url,options)=>url.endsWith('/accounts/balance/get')
    ? Promise.reject(Error('offline')) : bank.fetch(url,options);
  env.PLAID_PRODUCTION_FETCH=offline;
  await ok('run',{});
  assert.deepEqual((await ok('state')).alerts.items,[]);
  t.mock.timers.tick(91_000);
  assert.deepEqual((await ok('state')).alerts.items.map(a=>a.kind),['connection']);
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  await ok('run',{});
  const sent=pushes.length;
  env.PLAID_PRODUCTION_FETCH=offline;
  await ok('run',{});
  assert.equal((await ok('bank/feed?source=live')).retryPending,true);
  await (await signed(undefined,true))();
  assert.equal((await ok('bank/feed?source=live')).retryPending,undefined);
  assert.deepEqual((await ok('state')).alerts.items.map(a=>a.kind),['connection']);
  assert.equal(pushes.length,sent+1);
});

test('a scheduled failure alerts immediately because no visible tab is expected to retry',async t=>{
  const {bank,env,ok,pushes}=await connectionFixture(t);
  t.mock.timers.tick(day);
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>url.endsWith('/accounts/balance/get')
    ? Promise.reject(Error('offline')) : bank.fetch(url,options);
  assert.equal((await runScheduled(env)).failed,0);
  assert.equal((await ok('bank/feed?source=live')).retryPending,undefined);
  assert.deepEqual((await ok('state')).alerts.items.map(a=>a.kind),['connection']);
  assert.equal(pushes.length,1);
});

test('a failed automatic refresh keeps posted pay and retries without replaying it',async t=>{
  const {bank,ok,enroll,env,denied}=await fixture(t);
  await enroll();
  bank.activity.push({...bank.debit,amount:-750,name:'Example Payroll',pending:false,transaction_id:'raw-provider-pay'});
  await ok('pilot/start',start);
  const {source,primaryAccountId}=(await ok('state')).planning;
  const posted=await ok('bank/feed?source=live');
  assert.equal(posted.payday.sources.length,1);
  t.mock.timers.tick(16*60000);
  env.PLAID_PRODUCTION_FETCH=async()=>{throw Error('offline');};
  await ok('bank/update',{source,primaryAccountId});
  const cached=await ok('bank/feed?source=live');
  assert.equal(cached.connected,false);
  assert.equal(cached.asOf,posted.asOf);
  assert.deepEqual(cached.payday.sources,posted.payday.sources);
  assert.equal((await ok('plan')).safeToSpendCents,0);
  assert.equal((await ok('pilot')).history.latest.allowanceCents,null);
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  t.mock.timers.tick(60000);
  await ok('bank/update',{source,primaryAccountId});
  assert.deepEqual((await ok('bank/feed?source=live')).payday.newIds,[]);
  assert.ok((await ok('plan')).observedAt);
  await ok('pilot/erase',{confirm:true});
  bank.calls.length=0;
  await denied('bank/update',{source,primaryAccountId},409);
  assert.deepEqual(bank.calls,[]);
});

test('a failed refresh withdraws cached advice until a successful read',async t=>{
  const {env,bank,ok,enroll}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  env.PLAID_PRODUCTION_FETCH=async()=>{throw Error('network unavailable');};
  const held=(await ok('run',{})).decision;
  assert.equal(held.status,'hold');
  assert.equal(held.safeToSpendCents,0);
  assert.equal((await ok('plan')).forecast,null);
  assert.equal((await ok('pilot')).history.latest.allowanceCents,null);
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  assert.equal((await ok('run',{})).decision.status,'ready');
  assert.equal((await ok('pilot')).history.daysReviewed,1);
});

test('only the invited MFA member sees a duplicate setup warning. Link stays off until corrected',async t=>{
  const {env,bank,ok,denied,activate}=await fixture(t);
  const secret=env.PLAID_PRODUCTION_SECRET;
  env.PLAID_PRODUCTION_SECRET=env.PLAID_PRODUCTION_CLIENT_ID;
  assert.equal((await ok('pilot')).live.setupIssue,null);
  await activate();
  const {live}=await ok('pilot');
  assert.equal(live.enabled,false);
  assert.equal(live.setupIssue,'duplicate-review-client-id');
  await denied('pilot/link',{consent:true},403);
  assert.deepEqual(bank.calls,[]);
  env.PLAID_PRODUCTION_SECRET=secret;
  assert.equal((await ok('pilot')).live.enabled,true);
});

test('chat in a private review discloses only questions and tone, then discards a reply after revocation',async t=>{
  const {env,bank,ok,request,enroll,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  env.OPENAI_API_KEY='fixture-only';
  const headers={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  const save=(scope,chatEnabled)=>request('analyst/privacy',{mode:'remember',scope,chatEnabled},headers);
  const {status,data:{analyst}}=await save((await ok('state')).analyst.scope,true);
  assert.equal(status,200);
  assert.equal(analyst.chatEnabled,true);
  assert.equal((await snapshot()).analystPrivacy,undefined);
  const question='Can I get an aquarium?';
  const chat=()=>request('analyst/chat',{source:'live',snapshot:analyst.snapshot,question},headers);
  bank.calls.length=0;
  env.FETCH=t.mock.fn(async()=>{
    await save(analyst.scope,false);
    const response={intent:'purchase',message:'Let’s check that aquarium.'};
    return Response.json({status:'completed',output:[{type:'message',role:'assistant',
      content:[{type:'output_text',text:JSON.stringify(response)}]}]});
  });
  assert.equal((await chat()).status,409);
  assert.equal((await chat()).status,409);
  assert.equal(env.FETCH.mock.callCount(),1);
  const options=env.FETCH.mock.calls[0].arguments[1];
  assert.deepEqual(JSON.parse(JSON.parse(options.body).input),{question,history:[],tone:'casual'});
  assert.doesNotMatch(options.body,secrets);
  assert.deepEqual(bank.calls,[]);
  const disabled=(await ok('state')).analyst;
  assert.equal(disabled.chatEnabled,false);
  const {data}=await save(disabled.scope,true);
  t.mock.timers.tick(16*60000);
  assert.equal((await request('analyst/chat',{source:'live',snapshot:data.analyst.snapshot,question},headers)).status,409);
  const stale=(await ok('state')).analyst;
  assert.equal(stale.status,'hold');
  const revoked=await save(stale.scope,false);
  assert.equal(revoked.status,200);
  assert.equal(revoked.data.analyst.chatEnabled,false);
  assert.equal((await save(revoked.data.analyst.scope,true)).status,409);
  assert.equal(env.FETCH.mock.callCount(),1);
});

test('the single daily Vercel check falls outside default quiet hours and sends Pacific reminders once',async t=>{
  const config=JSON.parse(await readFile(new URL('../vercel.json',import.meta.url),'utf8'));
  assert.deepEqual(config.crons,[{path:'/api/cron/refresh',schedule:'0 18 * * *'}]);
  const {ok,env,pushes,device}=await alertFixture(t,'America/Los_Angeles');
  const {prefs}= (await ok('state')).alerts;
  for(const zone of ['Pacific/Honolulu','America/Anchorage','America/Los_Angeles','America/New_York'])
    for(const date of ['2027-01-07','2027-07-07'])
      assert.equal(quietNow(prefs,zone,date+'T18:00:00Z'),false);
  await ok('alerts',{...device,action:'settings',prefs:{...prefs,kinds:['due']}});
  await ok('bills',{label:'Water',amountCents:3500,dueDate:'2027-03-09',status:'open',reflected:false,
    priority:'essential',verified:true});
  t.mock.timers.tick(day+6*3600000);
  await runScheduled(env);
  assert.equal(pushes.length,1);
  assert.equal((await ok('state')).alerts.items[0].title,'Bill due tomorrow');
  t.mock.timers.tick(day);
  await runScheduled(env);
  assert.equal(pushes.length,1);
});

test('a corrected payroll amount with the same bank ID reopens review and gets one distinct alert',async t=>{
  const {ok,bank,device,pushes,denied}=await alertFixture(t);
  await ok('alerts',{...device,action:'settings',prefs:{kinds:['payday'],quiet:false,start:'21:00',end:'08:00'}});
  const credit={...bank.debit,transaction_id:'raw-provider-payroll',name:'Acorn Payroll',amount:-1200,pending:false};
  bank.activity.push(credit);
  await ok('run',{});
  const feed=await ok('bank/feed?source=live');
  const alert=(await ok('state')).alerts.items[0];
  await ok('alerts',{...device,action:'read',ids:[alert.id]});
  const confirm={source:'live',primaryAccountId:device.primaryAccountId,expectedPayday:profile.nextPayday,
    nextPayday:'2027-03-21',asOf:feed.asOf,reviewIds:feed.payday.newIds};
  assert.equal((await ok('payday',confirm)).paydayReport.status,'confirmed');
  t.mock.timers.tick(60_000);
  credit.amount=-100;
  const corrected=await ok('run',{});
  assert.equal(corrected.paydayReport.status,'review');
  assert.equal(corrected.paydayReport.postedCents,10000);
  assert.equal(corrected.paydayReport.expectedDate,profile.nextPayday);
  assert.equal(corrected.decision.paydayReview,true);
  assert.equal(corrected.decision.safeToSpendCents,0);
  await denied('payday',{...confirm,expectedPayday:confirm.nextPayday},409);
  const updated=(await ok('state')).alerts.items[0];
  assert.equal(updated.title,'Paycheck updated');
  assert.notEqual(updated.id,alert.id);
  assert.equal(updated.read,false);
  await ok('run',{});
  assert.equal(pushes.length,2);
  const next=await ok('bank/feed?source=live');
  await ok('payday',{...confirm,expectedPayday:confirm.nextPayday,asOf:next.asOf});
  assert.equal((await ok('run',{})).paydayReport.status,'confirmed');
  assert.equal(pushes.length,2);
});

test('partial history retains matched bills, a pending assignment follows posting, and undo is scoped',async t=>{
  const {ok,bank,enroll,denied}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const first={label:'Orchard',amountCents:60000,dueDate:'2027-03-09',verified:true,status:'open',
    reflected:false,priority:'essential'};
  await ok('bills',first);
  const {bills:[a,b]}=await ok('bills',{...first,dueDate:'2027-03-10'});
  const pending={...bank.debit,name:first.label,transaction_id:'raw-provider-hold',amount:600};
  bank.activity.push(pending);
  await ok('run',{});
  const feed=()=>ok('bank/feed?source=live');
  const transactionId=(await feed()).matches[0].reviewIds[0];
  const assignment={source:'live',billId:a.id,transactionId};
  await ok('bank/match',assignment);
  bank.status='INITIAL_UPDATE_COMPLETE';
  bank.activity.length=0;
  assert.equal((await ok('run',{})).decision.status,'hold');
  assert.deepEqual((await feed()).matches[0].assignedIds,[transactionId]);
  await denied('bank/match',{...assignment,undo:true},409);
  await denied('bills',{id:a.id,remove:true},409);
  bank.activity.push({...pending,transaction_id:'raw-provider-posted',pending:false,
    pending_transaction_id:pending.transaction_id});
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  const {decision}=await ok('run',{});
  assert.deepEqual(decision.actions.map(a=>a.status),['matched','open']);
  assert.equal(decision.billsReservedCents,60000);
  const [matched]=(await feed()).matches;
  const posted=matched.matches[0].id;
  assert.notEqual(posted,transactionId);
  assert.deepEqual(matched.assignedIds,[posted]);
  await denied('bank/match',{...assignment,undo:true},409);
  const undo={...assignment,undo:true,transactionId:posted};
  await denied('bank/match',{...undo,billId:b.id},409);
  await ok('bank/match',undo);
  assert.deepEqual((await feed()).matches.map(m=>m.status),['review','review']);
  await denied('bank/match',undo,409);
});

test('an oversized refresh revokes prior guidance and allows an immediate recovery read',async t=>{
  const {ok,bank,env,enroll,denied,snapshot}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  const prior=await ok('state');
  assert.ok(prior.decision.safeToSpendCents>0);
  const feed=()=>ok('bank/feed?source=live');
  const saved=await feed();
  bank.accounts[0].balances.available=1;
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>{
    const body=JSON.parse(options.body);
    if(!url.endsWith('/transactions/sync') || body.options.account_id!==bank.debit.account_id)
      return bank.fetch(url,options);
    const page=Number(body.cursor||0);
    return Response.json({added:Array.from({length:500},(_,i)=>({...bank.debit,pending:false,
      transaction_id:'raw-provider-'+(page*500+i)})),modified:[],removed:[],has_more:page<4,
      next_cursor:String(page+1),transactions_update_status:bank.status});
  };
  t.mock.timers.tick(120_000);
  await denied('run',{},413);
  const held=await ok('state');
  assert.equal(held.decision.status,'hold');
  assert.equal(held.decision.availableCents,null);
  assert.equal(held.decision.safeToSpendCents,0);
  assert.deepEqual(held.alerts.items.map(a=>a.kind),['connection']);
  assert.match(held.alerts.items[0].detail,/storage limit/);
  const cached=await feed();
  assert.equal(cached.connected,false);
  assert.equal(cached.asOf,saved.asOf);
  assert.deepEqual(cached.transactions,saved.transactions);
  await snapshot();
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  bank.calls.length=0;
  await ok('bank/update',{source:'live',primaryAccountId:prior.planning.primaryAccountId});
  assert.equal(bank.calls.filter(path=>path==='/accounts/balance/get').length,1);
  const current=await ok('state');
  assert.equal(current.decision.status,'ready');
  assert.equal(current.decision.availableCents,100);
  assert.equal(current.decision.safeToSpendCents,0);
  assert.ok(!current.alerts.items.some(a=>a.kind==='connection'));
});

test('a callback with an interrupted read retries via redelivery or the next tick without a balance charge',async t=>{
  const {bank,ok,env,pushes,device,signed}=await alertFixture(t);
  await ok('alerts',{...device,action:'settings',prefs:{kinds:['payday'],quiet:false,start:'21:00',end:'08:00'}});
  let attempts=0;
  const offline=async(url,options)=>{
    if(url.endsWith('/transactions/sync')) {
      attempts++;
      return Response.json({},{status:500});
    }
    return bank.fetch(url,options);
  };
  for(const automatic of [false,true]) {
    t.mock.timers.tick(60_000);
    bank.activity.push({...bank.debit,transaction_id:'raw-provider-pay-'+automatic,name:'Acorn Payroll',amount:-1200,pending:false});
    const deliver=await signed();
    env.PLAID_PRODUCTION_FETCH=offline;
    await deliver(503);
    assert.equal((await ok('state')).decision.status,'hold');
    env.PLAID_PRODUCTION_FETCH=bank.fetch;
    if(automatic) {
      const before=bank.calls.length;
      await runScheduled(env);
      assert.equal(bank.calls.length,before);
      t.mock.timers.tick(15*60_000);
      await runScheduled(env);
    } else {
      await deliver();
      const count=bank.calls.filter(path=>path==='/transactions/sync').length;
      await deliver();
      assert.equal(bank.calls.filter(path=>path==='/transactions/sync').length,count);
    }
    assert.equal(pushes.length,automatic?2:1);
    assert.equal(bank.calls.includes('/accounts/balance/get'),false);
  }
  assert.equal(attempts,4);
});

test('a persistently stale checking balance alerts once even with fresh transactions and clears on recovery',async t=>{
  const {bank,ok,env,pushes}=await connectionFixture(t);
  bank.accounts[0].balances.last_updated_datetime=new Date().toISOString();
  for(let i=1;i<=3;i++) {
    t.mock.timers.tick(day);
    await runScheduled(env);
    const st=await ok('state');
    assert.equal(st.decision.status,'hold');
    assert.equal(pushes.length,i>=2?1:0);
    if(i>=2) assert.match(st.alerts.items[0].title,/balance is delayed/);
  }
  delete bank.accounts[0].balances.last_updated_datetime;
  await ok('run',{});
  assert.deepEqual((await ok('state')).alerts.items,[]);
});

test('a lapsed test subscription leaves budget export, push withdrawal and live erasure accessible without bank reads',async t=>{
  const {ok,request,bank,env,snapshot}=await alertFixture(t);
  const member={'X-PennyKeel-Member':env.PENNYKEEL_LIVE_MEMBER_ID};
  env.REQUIRE_TEST_SUBSCRIPTION='1';
  assert.equal((await request('state')).status,402);
  assert.equal((await request('pilot')).status,402);
  const permissions=(await request('account/permissions',undefined,member)).data;
  assert.equal(permissions.review,'live');
  assert.equal(permissions.push,true);
  const exported=(await request('account/export',{confirm:true},member)).data;
  assert.equal(exported.source,'live');
  assert.equal(exported.settings.cushionCents,profile.cushionCents);
  assert.doesNotMatch(JSON.stringify(exported),/accountId|transactions|deviceId|Fixture|history|accessToken/i);
  assert.deepEqual(bank.calls,[]);
  const off=await request('account/withdraw',{confirm:true,permission:'push',revision:permissions.revision},member);
  assert.equal(off.status,200);
  assert.equal((await request('account/permissions',undefined,member)).data.push,false);
  assert.deepEqual(bank.calls,['/item/webhook/update']);
  await ok('pilot/erase',{confirm:true});
  assert.equal((await snapshot()).privateBank,undefined);
  assert.deepEqual(bank.calls,['/item/webhook/update','/item/remove']);
});

test('a bill scheduled after reservation cancels the push before delivery',async t=>{
  const {env,DB,bank,ok,device,pushes}=await alertFixture(t);
  await ok('alerts',{...device,action:'settings',prefs:{kinds:['due'],quiet:false,start:'21:00',end:'08:00'}});
  const {bills:[bill],decision}=await ok('bills',{label:'Water',amountCents:3500,dueDate:'2027-03-09',
    status:'open',reflected:false,priority:'essential',verified:true});
  const id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const {state,revision}=await loadWorkspace(env,DB,id,new Date().toISOString(),origin);
  const feed=()=>ok('bank/feed?source=live');
  const job=await reservePush(env,state,decision,await feed());
  assert.ok(job);
  await saveWorkspace(env,DB,id,revision,state);
  await ok('bills',{...bill,status:'scheduled'});
  const outcome=await deliverReserved(env,id,origin,job,async()=>({plan:await ok('plan'),feed:await feed()}));
  assert.equal(outcome,'paused');
  assert.deepEqual(pushes,[]);
  assert.deepEqual(bank.calls,[]);
  assert.deepEqual((await ok('state')).alerts.items,[]);
});

test('a missing available balance warns after two days even if bank response timestamps are fresh',async t=>{
  const {bank,ok,pushes}=await connectionFixture(t);
  bank.accounts[0].balances.available=null;
  await ok('run',{});
  assert.equal(pushes.length,0);
  t.mock.timers.tick(2*day);
  await ok('run',{});
  const st=await ok('state');
  assert.equal(st.decision.status,'hold');
  assert.equal(pushes.length,1);
  assert.equal(st.alerts.items[0].kind,'connection');
  assert.match(st.alerts.items[0].title,/balance is delayed/);
  bank.accounts[0].balances.available=1000;
  await ok('run',{});
  assert.deepEqual((await ok('state')).alerts.items,[]);
});

test('a failed first review does not leave a fresh-looking setup balance available',async t=>{
  const {bank,env,ok,enroll,denied}=await fixture(t);
  await enroll();
  await ok('run',{});
  assert.equal((await ok('plan')).status,'ready');
  env.PLAID_PRODUCTION_FETCH=async(url,options)=>url.endsWith('/accounts/balance/get')
    ?Response.json({},{status:500}):bank.fetch(url,options);
  await denied('pilot/start',start,409);
  assert.equal((await ok('pilot')).history,null);
  const plan=await ok('plan');
  assert.equal(plan.status,'hold');
  assert.equal(plan.availableCents,null);
  assert.equal(plan.safeToSpendCents,0);
  env.PLAID_PRODUCTION_FETCH=bank.fetch;
  await ok('pilot/start',start);
  assert.equal((await ok('pilot')).history.daysReviewed,1);
});

test('repeated partial imports warn once after two days and upgrade an ID-only payroll baseline safely',async t=>{
  const {env,DB,bank,ok,pushes}=await connectionFixture(t);
  const credit={...bank.debit,transaction_id:'raw-provider-migration',name:'Spruce Payroll',amount:-750,pending:false};
  bank.activity.push(credit);
  await ok('run',{});
  const feed=await ok('bank/feed?source=live');
  await ok('payday',{source:'live',primaryAccountId:feed.payday.accountId,expectedPayday:profile.nextPayday,
    nextPayday:'2027-03-21',asOf:feed.asOf,reviewIds:feed.payday.newIds});
  bank.status='INITIAL_UPDATE_COMPLETE';
  await ok('run',{});
  const id=env.PENNYKEEL_LIVE_MEMBER_ID;
  const {state,revision}=await loadWorkspace(env,DB,id,new Date().toISOString(),origin);
  state.feedCache.paydayBaseline={asOf:feed.asOf,ids:feed.payday.newIds};
  await saveWorkspace(env,DB,id,revision,state);
  for(let i=1;i<=3;i++) {
    t.mock.timers.tick(day);
    await runScheduled(env);
    assert.equal(pushes.length,i>=2?1:0);
  }
  assert.equal((await ok('state')).alerts.items[0].title,'Bank activity is delayed');
  bank.status='HISTORICAL_UPDATE_COMPLETE';
  const fresh=await ok('run',{});
  assert.equal(fresh.paydayReport.status,'confirmed');
  assert.equal(fresh.decision.paydayReview,false);
  assert.deepEqual((await ok('state')).alerts.items,[]);
  credit.amount=-500;
  assert.equal((await ok('run',{})).paydayReport.status,'review');
});

test('the workspace returns one authenticated private snapshot for checking, activity and review without a bank read',async t=>{
  const {env,bank,ok,enroll,request}=await fixture(t);
  await enroll();
  await ok('pilot/start',start);
  bank.calls.length=0;
  const url='state?include=workspace';
  const read=()=>request(url,null,{'x-pennykeel-member':env.PENNYKEEL_LIVE_MEMBER_ID});
  for(const headers of [{},{'x-pennykeel-member':'another'}])
    assert.equal((await request(url,null,headers)).status,401);
  const {status,data}=await read();
  assert.equal(status,200);
  const {workspace,ledger,...plain}=data;
  assert.deepEqual(ledger,{version:0,scores:[],cards:[],collections:[],monthlyCents:0});
  assert.equal(workspace.credit,null);
  assert.deepEqual(plain,await ok('state'));
  assert.deepEqual(workspace.bank,await ok('bank/feed?source=live'));
  assert.deepEqual(workspace.pilot,await ok('pilot'));
  assert.equal(workspace.bank.asOf,plain.decision.transactionsSyncedAt);
  assert.equal(workspace.bank.payday.through,plain.decision.forecast.days[0].date);
  assert.equal(workspace.bank.payday.accountId,plain.planning.primaryAccountId);
  assert.deepEqual(workspace.pilot.live.accounts,plain.accounts);
  assert.deepEqual(bank.calls,[]);
  await ok('pilot/erase',{confirm:true});
  const after=(await read()).data;
  assert.equal(after.workspace.bank,null);
  assert.equal(after.workspace.pilot.mode,null);
  assert.deepEqual(after.accounts,[]);
});
