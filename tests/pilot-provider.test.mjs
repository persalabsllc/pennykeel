import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPilotLink,exchangePilotLink,readPilotAccounts,pilotFeed,removePilot} from '../src/pilot-provider.mjs';

const user='usr_private',owner='member-1';
const connection={accessToken:'access-production-fake',itemId:'item-private',providerUser:user};
const day=(back=0)=>new Date(Date.now()-back*86400000).toISOString().slice(0,10);
const account=(subtype,currency='USD')=>({name:'Example account',type:'depository',subtype,account_id:'private-'+subtype,mask:'1234',
  balances:{current:103.47,available:null,iso_currency_code:currency}});
const tx=(id,extra={})=>({account_id:'private-checking',transaction_id:id,
  date:day(1),merchant_name:'Shop',amount:10.77,iso_currency_code:'USD',pending:false,...extra});
const page=(fields={})=>({added:[],modified:[],removed:[],has_more:false,transactions_update_status:'HISTORICAL_UPDATE_COMPLETE',...fields});
function fixture() {
  const calls=[];
  const accounts=[account('checking'),account('savings'),account('cash management'),account('checking','CAD')];
  Object.assign(accounts[1].balances,{last_updated_datetime:'2025-06-01T14:00:00Z',available:101.26});
  const item={item_id:connection.itemId};
  const sourceTime=new Date(Date.now()-3600000).toISOString();
  const handlers={
    '/user/create':()=>({user_id:user}),
    '/link/token/create':()=>({link_token:'link-production-fake',expiration:new Date(Date.now()+60000).toISOString()}),
    '/user/items/get':()=>({items:[item]}),
    '/item/public_token/exchange':()=>({access_token:connection.accessToken,...item}),
    '/accounts/balance/get':()=>({item,accounts}),
    '/accounts/get':()=>({item,accounts}),
    '/transactions/sync':()=>page({added:[tx('private-transaction')]}),
    '/item/get':()=>({item,status:{transactions:{last_successful_update:sourceTime}}}),
    '/item/remove':()=>({request_id:'test'})
  };
  const env={PLAID_PRODUCTION_CLIENT_ID:'client-test',PLAID_PRODUCTION_SECRET:'secret-test',
    PLAID_PRODUCTION_FETCH:async(url,opts)=>{
      const path=new URL(url).pathname,body=JSON.parse(opts.body);
      calls.push({path,body,opts,url});
      const data=handlers[path](body);
      return data instanceof Response?data:Response.json(data);
    }};
  const selected=async()=>[(await readPilotAccounts(env,owner,connection))[0].id];
  return {env,calls,handlers,sourceTime,selected};
}

test('production provider is inert with sandbox secrets, invalid sessions or a foreign token',async()=>{
  const {env,handlers,calls}=fixture();
  const disabled={...env,PLAID_PRODUCTION_SECRET:undefined,PLAID_SANDBOX_SECRET:'wrong'};
  await assert.rejects(createPilotLink(disabled,owner),{status:503});
  await assert.rejects(createPilotLink(env,'sample@example.org'),{status:401});
  await assert.rejects(exchangePilotLink(env,user,'public-sandbox-x'),{status:400});
  await assert.rejects(readPilotAccounts(env,owner,{...connection,accessToken:'access-sandbox-x'}),{status:409});
  assert.equal(calls.length,0);
  handlers['/user/items/get']=()=>({items:[{item_id:'unrelated'}]});
  await assert.rejects(exchangePilotLink(env,user,'public-production-fake'),{status:403});
  assert.deepEqual(calls.map(c=>c.path),['/user/items/get','/item/public_token/exchange']);
});

test('desktop Link requests read-only Transactions and exchanges an item bound to the caller',async()=>{
  const {env,calls,handlers}=fixture();
  const link=await createPilotLink(env,owner);
  assert.equal(link.linkToken,'link-production-fake');
  assert.ok(Date.parse(link.expiresAt)>Date.now());
  assert.equal(link.providerUser,user);
  assert.deepEqual(calls[0].body,{client_user_id:owner});
  assert.deepEqual(calls[1].body,{client_name:'PennyKeel',user_id:user,language:'en',country_codes:['US'],
    products:['transactions'],transactions:{days_requested:120},account_filters:{depository:{account_subtypes:['checking','savings']}}});
  assert.deepEqual(await exchangePilotLink(env,link.providerUser,'public-production-fake'),connection);
  for(const {path,url,opts} of calls) {
    assert.equal(url,'https://production.plaid.com'+path);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.headers['PLAID-SECRET'],env.PLAID_PRODUCTION_SECRET);
    assert.equal(opts.headers['PLAID-CLIENT-ID'],env.PLAID_PRODUCTION_CLIENT_ID);
  }
  handlers['/link/token/create']=()=>({link_token:'link-sandbox-fake',expiration:new Date(Date.now()+60000).toISOString()});
  await assert.rejects(createPilotLink(env,owner),{status:502});
});

test('balance response scopes identifiers, omits non-USD accounts and preserves stale or missing figures',async()=>{
  const {env,handlers}=fixture();
  const rows=await readPilotAccounts(env,owner,connection);
  assert.deepEqual(rows.map(a=>a.kind),['checking','savings']);
  assert.equal(rows[0].availableCents,null);
  assert.equal(rows[0].currentCents,10347);
  assert.equal(rows[1].availableCents,10126);
  assert.equal(rows[1].observedAt,'2025-06-01T14:00:00.000Z');
  assert.equal(rows[1].sourceUpdatedAt,rows[1].observedAt);
  assert.doesNotMatch(JSON.stringify(rows),/private|account_id|1234|production-fake/);
  assert.notEqual(rows[0].id,(await readPilotAccounts(env,'member-2',connection))[0].id);
  handlers['/accounts/balance/get']=()=>({item:{item_id:'foreign'},accounts:[]});
  await assert.rejects(readPilotAccounts(env,owner,connection),{status:502});
});

test('a mutated sync restarts once and applies changes, removals and pending replacement before returning data',async()=>{
  const {env,handlers,calls,sourceTime,selected}=fixture();
  const ids=await selected();
  let pages=0;
  handlers['/transactions/sync']=()=>{
    switch(++pages) {
      case 1:return page({added:[tx('discard')],has_more:true,next_cursor:'A'});
      case 2:return Response.json({error_code:'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'},{status:400});
      case 3:return page({added:[tx('private-pending',{pending:true}),tx('old',{date:day(140)}),tx('changed'),tx('removed')],has_more:true,next_cursor:'B'});
      default:return page({added:[tx('private-paid',{pending_transaction_id:'private-pending',amount:-75,personal_finance_category:{primary:'TRANSFER_IN'}})],
        modified:[tx('changed',{amount:29})],removed:[{transaction_id:'removed'}]});
    }
  };
  const feed=await pilotFeed(env,owner,connection,new Set(ids));
  const sync=calls.filter(c=>c.path==='/transactions/sync');
  assert.deepEqual(sync.map(c=>c.body.cursor),[undefined,'A',undefined,'B']);
  assert.ok(sync.every(c=>c.body.options.account_id==='private-checking'));
  assert.equal(feed.historyStatus,'HISTORICAL_UPDATE_COMPLETE');
  assert.equal(feed.providerUpdatedAt,sourceTime);
  assert.ok(Date.parse(feed.asOf)>Date.parse(sourceTime));
  assert.deepEqual(feed.transactions.map(t=>t.amountCents).sort((a,b)=>a-b),[-7500,2900]);
  assert.ok(feed.transactions.every(t=>t.accountId===ids[0]&&!t.pending));
  const credit=feed.transactions.find(t=>t.transfer);
  assert.equal(credit.pendingTransactionId.length,64);
  assert.doesNotMatch(JSON.stringify(feed),/private|access-production|account_id|transaction_id/);
});

test('a feed retries the interrupted page only once across all read endpoints',async()=>{
  const {env,handlers,calls,selected}=fixture();
  const ids=await selected();
  const cursors=[];
  handlers['/transactions/sync']=({cursor})=>{
    cursors.push(cursor);
    if(!cursor) return page({has_more:true,next_cursor:'B'});
    if(cursors.length===2) throw Error('disconnected');
    return page();
  };
  handlers['/item/get']=()=>new Response('unavailable',{status:503});
  await assert.rejects(pilotFeed(env,owner,connection,ids),{status:502});
  assert.deepEqual(cursors,[undefined,'B','B']);
  assert.equal(calls.filter(c=>c.path==='/item/get').length,1);
});

test('retry rechecks access and never repeats authentication failures, throttling or invalid data',async()=>{
  const {env,handlers,calls,selected}=fixture();
  const ids=await selected();
  for(const result of [Response.json({error_code:'ITEM_LOGIN_REQUIRED'},{status:400}),
    new Response('',{status:401}), new Response('',{status:429}),new Response('invalid')]) {
    calls.length=0;
    handlers['/accounts/get']=()=>result;
    await assert.rejects(pilotFeed(env,owner,connection,ids),{status:502});
    assert.equal(calls.length,1);
  }
  calls.length=0;
  handlers['/accounts/get']=()=>new Response('',{status:503});
  await assert.rejects(pilotFeed(env,owner,connection,ids,()=>{throw Error('expired');}),/expired/);
  assert.equal(calls.length,1);
});

test('missing source time, partial account readiness, changed accounts and repeated cursors fail closed',async()=>{
  const {env,handlers}=fixture();
  const ids=(await readPilotAccounts(env,owner,connection)).map(a=>a.id);
  const feed=()=>pilotFeed(env,owner,connection,ids);
  await assert.rejects(pilotFeed(env,'other',connection,ids),{status:409});
  await assert.rejects(feed(),{status:502}); // checking rows in a savings stream
  handlers['/transactions/sync']=()=>page({has_more:true,next_cursor:'repeat'});
  await assert.rejects(feed(),{status:502});
  handlers['/transactions/sync']=body=>body.options.account_id==='private-checking'?page({added:[tx('one')]}):page({transactions_update_status:'NOT_READY'});
  const partial=await feed();
  assert.equal(partial.historyStatus,'NOT_READY');
  assert.deepEqual(partial.transactions,[]);
  handlers['/item/get']=()=>({item:{item_id:connection.itemId}});
  const unknown=await feed();
  assert.equal(unknown.historyStatus,'unknown');
  assert.equal(unknown.providerUpdatedAt,null);
  assert.deepEqual(unknown.transactions,[]);
});

test('disconnect retries only discard an absent item and errors never echo provider details',async()=>{
  const {env,handlers}=fixture();
  await removePilot(env,connection);
  handlers['/item/remove']=()=>Response.json({message:'private provider message'},{status:503});
  await assert.rejects(removePilot(env,connection),err=>err.status===502&&!err.message.includes('private'));
  handlers['/user/items/get']=()=>{throw Error('secret-test '+connection.accessToken);};
  await assert.rejects(removePilot(env,connection),err=>err.status===502&&!/production|secret-test/.test(err.message));
  handlers['/user/items/get']=()=>({items:[]});
  await removePilot(env,connection);
});

test('a Plaid update during an import replaces the older pages once across all selected accounts',async()=>{
  const {env,calls,handlers}=fixture();
  const ids=(await readPilotAccounts(env,owner,connection)).map(a=>a.id);
  calls.length=0;
  const readItem=handlers['/item/get'];
  let update;
  handlers['/item/get']=()=>{
    update=new Date().toISOString();
    return {...readItem(),status:{transactions:{last_successful_update:update}}};
  };
  handlers['/transactions/sync']=({options:{account_id}})=>page({
    added:[tx(account_id,{account_id,date:day(),pending:!update,amount:update?12:9})]
  });
  const result=await pilotFeed(env,owner,connection,ids);
  assert.equal(result.providerUpdatedAt,update);
  assert.equal(result.transactions.length,ids.length);
  assert.ok(result.transactions.every(t=>!t.pending && t.amountCents===1200));
  assert.deepEqual(calls.map(c=>c.path),['/accounts/get','/transactions/sync','/transactions/sync',
    '/item/get','/transactions/sync','/transactions/sync']);
});
