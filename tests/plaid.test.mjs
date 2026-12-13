import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../local/database.mjs';
import { handlePlaid, plaidAvailable } from '../src/plaid.mjs';

async function fixture(t) {
  const DB=openDatabase(':memory:');
  t.after(()=>DB.close());
  for (const id of ['owner1','owner2']) {
    await DB.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES (?,?,?,?,?)')
      .bind(id,id+'@example.test','unused','unused',0).run();
  }
  const calls=[], failed=new Set(), removed=new Set();
  const env={DB,PLAID_CLIENT_ID:'test-client',PLAID_SANDBOX_SECRET:'test-secret',
    PLAID_TOKEN_KEY:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))};
  env.PLAID_FETCH=async(url,options)=>{
    const u=new URL(url);
    assert.equal(u.origin,'https://sandbox.plaid.com');
    assert.equal(options.redirect,'error');
    assert.equal(options.headers['PLAID-SECRET'],env.PLAID_SANDBOX_SECRET);
    const path=u.pathname,body=JSON.parse(options.body);
    calls.push(path);
    if (failed.has(path)) return Response.json({error:'bank error, token contents'},{status:503});
    let result;
    if (path==='/user/create') result={user_id:'usr-'+body.client_user_id};
    else if (path==='/link/token/create') {
      assert.deepEqual(body.products,['transactions']);
      assert.deepEqual(body.account_filters.depository.account_subtypes,['checking','savings']);
      result={link_token:'link-sandbox-'+body.user_id,expiration:new Date(Date.now()+60000).toISOString()};
    } else if (path==='/user/items/get') {
      const owner=body.user_id.split('-').at(-1);
      result={items:removed.has(owner)?[]:[{item_id:'item-'+owner,institution_name:'Test Bank'}]};
    } else if (path==='/item/public_token/exchange') {
      const owner=body.public_token.split('-').at(-1);
      result={item_id:'item-'+owner,access_token:'access-sandbox-'+owner};
    } else if (path==='/accounts/balance/get') {
      const owner=body.access_token.split('-').at(-1);
      result={item:{item_id:'item-'+owner},accounts:[
        {name:'Everyday',type:'depository',subtype:'checking',account_id:'hidden',mask:'9999',
          balances:{current:24.3,available:null,iso_currency_code:'USD'}},
        {name:'Savings',type:'depository',subtype:'savings',account_id:'hidden2',balances:{
          current:33.45,available:24.3,iso_currency_code:'USD',last_updated_datetime:'2026-05-01T00:00:00Z'}},
        {name:'Noncash',type:'credit',subtype:'credit card',balances:{available:1000,iso_currency_code:'USD'}}
      ]};
    } else if (path==='/item/remove') {
      removed.add(body.access_token.split('-').at(-1)); result={};
    } else throw Error('Unexpected provider path');
    return Response.json(result);
  };
  const request=async(owner,op,data,extra={})=>{
    const method=data===undefined?'GET':'POST';
    const req=new Request('https://example.test/api/plaid/'+op,{method,headers:{'content-type':'application/json'},
      body:data===undefined?undefined:JSON.stringify(data)});
    const response=await handlePlaid(req,{...env,...extra},owner);
    return {status:response.status,data:await response.json()};
  };
  const connect=async(owner)=>{
    assert.equal((await request(owner,'link-token',{})).status,200);
    return request(owner,'exchange',{publicToken:'public-sandbox-'+owner});
  };
  return {env,DB,calls,failed,request,connect};
}
test('unconfigured deployments, unauthenticated requests and invalid bodies never reach Plaid',async t=>{
  const f=await fixture(t);
  assert.equal(plaidAvailable({...f.env,PLAID_TOKEN_KEY:'broken'}),false);
  assert.equal((await f.request('owner1','status',undefined,{PLAID_TOKEN_KEY:''})).data.configured,false);
  assert.equal((await f.request('','status')).status,401);
  assert.equal((await f.request('owner1','exchange',{publicToken:'public-sandbox-xyz'})).status,409);
  assert.equal((await f.request('owner1','link-token',{input:'a'.repeat(4200)})).status,413);
  assert.deepEqual(f.calls,[]);
});
test('tenant-bound provider ownership and encrypted tokens isolate connections',async t=>{
  const f=await fixture(t);
  await f.request('owner1','link-token',{});
  const foreign=await f.request('owner1','exchange',{publicToken:'public-sandbox-owner2'});
  assert.equal(foreign.status,403);
  assert.equal(f.calls.includes('/accounts/balance/get'),false);
  assert.equal((await f.connect('owner1')).status,200);
  assert.equal((await f.request('owner2','status')).data.connected,false);
  const row=await f.DB.prepare('SELECT token_box FROM plaid_sandbox_connections WHERE owner_id=?').bind('owner1').first();
  assert.ok(row.token_box && !row.token_box.includes('access-sandbox'));
  await f.connect('owner2');
  // Transplanting ciphertext to a different tenant/Item must fail before the bank request.
  await f.DB.prepare('UPDATE plaid_sandbox_connections SET token_box=? WHERE owner_id=?').bind(row.token_box,'owner2').run();
  const count=f.calls.length;
  assert.equal((await f.request('owner2','refresh',{})).status,503);
  assert.equal(f.calls.length,count);
});
test('fresh balance retrieval keeps unknown available amounts, source age and public fields distinct',async t=>{
  const f=await fixture(t);
  const res=await f.connect('owner1');
  assert.ok(res.data.connected);
  assert.equal(res.data.accounts.length,2);
  assert.equal(res.data.accounts[0].availableCents,null);
  assert.equal(res.data.accounts[0].currentCents,2430);
  assert.equal(res.data.accounts[1].availableCents,2430);
  assert.equal(res.data.accounts[1].sourceUpdatedAt,'2026-05-01T00:00:00Z');
  assert.equal(res.data.asOf,res.data.accounts[1].observedAt);
  assert.ok(!/access-sandbox|item-owner|account_id|mask|token_box|public-sandbox|9999/.test(JSON.stringify(res)));
  const count=f.calls.length;
  assert.equal((await f.request('owner1','exchange',{publicToken:'public-sandbox-owner1'})).status,200);
  assert.equal(f.calls.length,count);
});
test('balance failure after exchange can be retried; revoked reads stop immediately even if removal fails',async t=>{
  const f=await fixture(t);
  f.failed.add('/accounts/balance/get');
  assert.equal((await f.connect('owner1')).status,502);
  assert.equal((await f.request('owner1','status')).data.connected,true);
  f.failed.clear();
  assert.equal((await f.request('owner1','refresh',{})).status,200);
  f.failed.add('/item/remove');
  assert.equal((await f.request('owner1','disconnect',{})).status,502);
  const pending=await f.request('owner1','status');
  assert.equal(pending.data.disconnectPending,true);
  assert.deepEqual(pending.data.accounts,[]);
  assert.equal((await f.request('owner1','refresh',{})).status,409);
  f.failed.clear();
  assert.equal((await f.request('owner1','disconnect',{})).data.connected,false);
  assert.equal((await f.request('owner1','refresh',{})).status,409);
  assert.equal(f.calls.filter(p=>p==='/item/public_token/exchange').length,1);
});
test('a bound read-only preview uses the selected bank and fresh, explicitly reconciled commitments',async t=>{
  const f=await fixture(t);
  const household={
    profile:{horizonDays:15,essentialsCents:1500,cushionCents:200,goal:'balanced'},
    accounts:[{id:'fictional-checking',kind:'checking',availableCents:999999999,observedAt:new Date().toISOString()}],
    bills:[{id:'bill',label:'Custom monthly bill',dueDate:new Date().toISOString().slice(0,10),amountCents:1100,
      priority:'essential',status:'paid',reflected:true,verified:true,provider:'sandbox'}],
    mandate:{enabled:true,limitCents:1000000,billIds:['bill']},funEarmarkedCents:900000,
    deposits:[{amountCents:50000}],receipts:[{status:'paid',amountCents:1100}]
  };
  await f.DB.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)').bind('owner1',JSON.stringify(household)).run();
  const bank=await f.connect('owner1');
  const accountId=bank.data.accounts[0].id;
  const preview=(overrides={},env={})=>f.request('owner1','preview',{accountId,confirmed:true,bills:[{billId:'bill',state:'open'}],...overrides},env);
  assert.equal((await preview({confirmed:false})).data.decision.status,'hold');
  assert.equal((await preview({bills:[]})).data.decision.status,'hold');
  assert.equal((await preview({accountId:'other-household'})).status,400);
  assert.equal((await preview()).data.decision.status,'hold'); // Available is null even when current is positive.
  const fetcher=async (url,options)=>{
    const raw=await f.env.PLAID_FETCH(url,options);
    if (!url.endsWith('/accounts/balance/get')) return raw;
    const data=await raw.json();
    data.accounts[0].balances.available=52.75;
    data.accounts[0].balances.last_updated_datetime=new Date().toISOString();
    return Response.json(data);
  };
  const noModel=t.mock.fn(async()=>{throw Error('Preview must stay local');});
  const good=await preview({},{PLAID_FETCH:fetcher,OPENAI_API_KEY:'fixture-only',FETCH:noModel});
  assert.equal(noModel.mock.callCount(),0);
  assert.equal(good.status,200);
  const result=good.data.decision;
  assert.equal(good.data.source,'plaid_sandbox');
  assert.equal(good.data.executionEnabled,false);
  assert.equal(result.availableCents,5275);
  assert.equal(result.committedCents,1100);
  assert.equal(result.actions[0].decision,'pay'); // Explicitly open even though simulation says paid.
  assert.equal(result.actions[0].executionEligible,false);
  assert.equal(result.discretionaryCents,0);
  const settled=await preview({bills:[{billId:'bill',state:'settled'}]},{PLAID_FETCH:fetcher});
  assert.equal(settled.data.decision.discretionaryCents,3575); // No simulated earmark or payroll.
  const stale=await preview({},{PLAID_FETCH:async(url,o)=>{
    const raw=await fetcher(url,o),data=await raw.json();
    data.accounts[0].balances.last_updated_datetime='2001-01-01T00:00:00Z';
    return Response.json(data);
  }});
  assert.equal(stale.data.decision.status,'hold');
  assert.equal(stale.data.decision.actions.some(a=>a.decision==='pay'),false);
  assert.equal(f.calls.filter(p=>p==='/item/remove').length,0);
  const stored=await f.DB.prepare('SELECT snapshot FROM households WHERE member_id=?').bind('owner1').first();
  assert.deepEqual(JSON.parse(stored.snapshot),household);
});
