import assert from 'node:assert/strict';
import test from 'node:test';
import { openDatabase } from '../local/database.mjs';
import { handlePlaid } from '../src/plaid.mjs';
import { blankHousehold } from '../src/store.mjs';
import { connectSandbox } from '../src/providers.mjs';
import { getBankFeed,syncBankFeed,simulateBankActivity,setBankMatch } from '../src/transactions.mjs';

const nowISO='2026-12-12T18:30:00.000Z';
async function household(DB,id,state) {
  await DB.prepare('INSERT INTO members(id,email,password_salt,password_hash,created_at) VALUES(?,?,?,?,?)').bind(id,id+'@example.test','x','x',0).run();
  await DB.prepare('INSERT INTO households(member_id,snapshot) VALUES(?,?)').bind(id,JSON.stringify(state)).run();
}
async function persist(DB,id,state) {
  await DB.prepare('UPDATE households SET snapshot=? WHERE member_id=?').bind(JSON.stringify(state),id).run();
}
function base(t) {
  const DB=openDatabase(':memory:');
  t.after(()=>DB.close());
  return {DB};
}
async function sample(env,id) {
  const state={...blankHousehold(),...connectSandbox('steady',nowISO),connection:{enabled:true,provider:'sandbox',consentedAt:nowISO}};
  await household(env.DB,id,state);
  return state;
}

test('fictional bank history yields a recurring suggestion and spending summaries without altering bills',async t=>{
  const env=base(t),state=await sample(env,'person');
  const feed=await getBankFeed(env,'person',state,{source:'sample',nowISO});
  assert.equal(feed.candidates[0].merchant,'Cedarline Internet');
  assert.equal(feed.candidates[0].predictedDate,'2026-12-14');
  assert.ok(feed.spending.months[1].spendingCents>0);
  assert.equal(feed.spending.months[1].incomeCents,218500);
  assert.equal(new Set(feed.transactions.map(tx=>tx.accountId)).size,2);
  assert.equal(feed.matches.every(row=>row.status==='open'),true);
  assert.equal(state.bills.length,2);
  assert.equal(feed.sampleBalanceAdjustmentCents,0);
  assert.deepEqual((await getBankFeed(env,'person',state,{nowISO})).transactions,feed.transactions);
});
test('sample pending, partial post, bank return, and idempotent replay update only one household',async t=>{
  const env=base(t),a=await sample(env,'a'),b=await sample(env,'b');
  const post=(state,owner,id,kind,amountCents=3200)=>simulateBankActivity(env,owner,state,{billId:state.bills[1].id,eventId:id,kind,amountCents,nowISO});
  const pending=await post(a,'a','p1','pending');
  assert.equal(pending.matches[1].status,'pending');
  assert.equal(pending.sampleBalanceAdjustmentCents,-3200);
  const partial=await post(a,'a','p2','post');
  assert.equal(partial.matches[1].status,'partial');
  assert.equal(partial.matches[1].remainingCents,3600);
  assert.equal(partial.sampleBalanceAdjustmentCents,-3200);
  assert.equal(partial.transactions.some(tx=>tx.pending),false);
  assert.equal((await post(a,'a','p2','post')).matches[1].postedCents,3200);
  await assert.rejects(post(a,'a','p2','post',3100),{code:409});
  const returned=await post(a,'a','r1','return');
  assert.equal(returned.matches[1].status,'returned');
  assert.equal(returned.sampleBalanceAdjustmentCents,0);
  await assert.rejects(post(a,'a','r2','return'),{code:409});
  const other=await post(b,'b','p2','post',6800);
  assert.equal(other.matches[1].status,'matched');
  assert.equal(other.matches[1].creditorConfirmed,false);
  a.connection.enabled=false;
  await persist(env.DB,'a',a);
  assert.equal((await getBankFeed(env,'a',a,{nowISO})).transactions.length,0);
  assert.equal(await env.DB.prepare("SELECT COUNT(*) AS n FROM bank_transactions WHERE owner_id='a'").first('n'),0);
});
test('ambiguous observations require an explicit assignment and persist across reads',async t=>{
  const env=base(t),a=await sample(env,'a');
  a.bills.push({...a.bills[1],id:'second-bill'});
  await persist(env.DB,'a',a);
  const observed=await simulateBankActivity(env,'a',a,{billId:a.bills[1].id,eventId:'event',kind:'post',nowISO});
  assert.equal(observed.matches[1].status,'review');
  const tx=observed.matches[1].reviewIds[0];
  const first=await setBankMatch(env,'a',a,{billId:'second-bill',transactionId:tx,nowISO});
  assert.equal(first.matches[1].status,'open');
  assert.equal(first.matches[2].status,'matched');
  assert.equal((await getBankFeed(env,'a',a,{nowISO})).matches[2].status,'matched');
  await assert.rejects(setBankMatch(env,'a',a,{billId:a.bills[0].id,transactionId:tx,nowISO}),{code:400});
  const undo={source:'sample',billId:'second-bill',transactionId:tx,undo:true,nowISO};
  await assert.rejects(setBankMatch(env,'a',a,{...undo,billId:a.bills[1].id}),{code:409});
  const restored=await setBankMatch(env,'a',a,undo);
  assert.equal(restored.matches[2].status,'review');
  assert.deepEqual(restored.matches[2].assignedIds,[]);
  assert.deepEqual(restored.matches[1].reviewIds,[tx]);
  await assert.rejects(setBankMatch(env,'a',a,undo),{code:409});
});

function delta(added=[],opts={}) {
  return {added,modified:[],removed:[],has_more:false,next_cursor:'end',transactions_update_status:'HISTORICAL_UPDATE_COMPLETE',...opts};
}
function debit(id,account='checking',patch={}) {
  return {account_id:account,transaction_id:id,iso_currency_code:'USD',merchant_name:'Blue Utility',name:'Blue Utility',
    amount:50,date:nowISO.slice(0,10),pending:false,personal_finance_category:{primary:'RENT_AND_UTILITIES'},...patch};
}
async function setupPlaid(t) {
  const env=base(t),calls=[];
  const accounts=['checking','savings','spare'].map(id=>({account_id:id,name:id,type:'depository',subtype:id==='checking'?'checking':'savings',balances:{iso_currency_code:'USD',current:500,available:450}}));
  Object.assign(env,{PLAID_CLIENT_ID:'sandbox',PLAID_SANDBOX_SECRET:'sandbox',PLAID_TOKEN_KEY:btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))});
  let fetchPage=async()=>delta();
  env.PLAID_FETCH=async(url,opts)=>{
    const {origin,pathname}=new URL(url);
    assert.equal(origin,'https://sandbox.plaid.com');
    const body=JSON.parse(opts.body);
    calls.push({pathname,body});
    if (pathname==='/user/create') return Response.json({user_id:'local-owner'});
    if (pathname==='/link/token/create') {
      assert.equal(body.transactions.days_requested,180);
      return Response.json({link_token:'link-sandbox-local',expiration:new Date(Date.now()+100000).toISOString()});
    }
    if (pathname==='/user/items/get') return Response.json({items:[{item_id:'connected'}]});
    if (pathname==='/item/public_token/exchange') return Response.json({item_id:'connected',access_token:'access-sandbox-worker-key'});
    if (pathname==='/item/get') return Response.json({item:{item_id:'connected'},status:{transactions:{last_successful_update:'2026-12-11T14:00:00Z'}}});
    if (pathname==='/item/remove') return Response.json({});
    assert.equal(body.access_token,'access-sandbox-worker-key');
    if (['/accounts/get','/accounts/balance/get'].includes(pathname)) return Response.json({accounts,item:{item_id:'connected'}});
    assert.equal(pathname,'/transactions/sync');
    assert.equal(body.count,500);
    assert.ok(['checking','savings'].includes(body.options.account_id));
    const result=await fetchPage(body.options.account_id,body.cursor);
    return result instanceof Response ? result : Response.json(result);
  };
  const req=async(op,body)=>{
    const response=await handlePlaid(new Request('http://localhost/api/plaid/'+op,{method:'POST',body:JSON.stringify(body)}),env,'owner');
    assert.equal(response.status,200);
    return response.json();
  };
  const state=blankHousehold();
  await household(env.DB,'owner',state);
  await req('link-token',{});
  const linked=await req('exchange',{publicToken:'public-sandbox-x'});
  const checking=linked.accounts[0].id,savings=linked.accounts[1].id;
  state.planning={source:'plaid',primaryAccountId:checking,savingsAccountIds:[savings]};
  state.bills=[{id:'electric',label:'Electric',bankMerchant:'Blue Utility',bankSource:'plaid',bankAccountId:checking,amountCents:5000,dueDate:nowISO.slice(0,10)}];
  await persist(env.DB,'owner',state);
  return {env,state,calls,req,checking,savings,provide:fn=>{fetchPage=fn;},
    sync:()=>syncBankFeed(env,'owner',state,{source:'plaid',nowISO}),get:()=>getBankFeed(env,'owner',state,{source:'plaid',nowISO})};
}
test('sandbox sync uses a separate stream per selected account, restarts mutated pagination and reconciles deltas',async t=>{
  const f=await setupPlaid(t),seen=[];
  let mutated=false;
  f.provide((account,cursor)=>{
    seen.push([account,cursor]);
    if (account==='savings') return delta([],{next_cursor:'S1'});
    if (!cursor) return delta([debit(mutated?'accepted':'discarded','checking',{pending:true})],{has_more:true,next_cursor:'middle'});
    if (!mutated) {
      mutated=true;
      return Response.json({error_code:'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'},{status:400});
    }
    return delta([],{next_cursor:'C1'});
  });
  let feed=await f.sync();
  assert.deepEqual(seen,[['checking',undefined],['checking','middle'],['checking',undefined],['checking','middle'],['savings',undefined]]);
  assert.equal(feed.transactions.length,1);
  assert.equal(feed.matches[0].status,'pending');
  assert.equal(feed.transactions[0].accountId,f.checking);
  assert.match(feed.transactions[0].id,/^[0-9a-f]{64}$/);
  assert.equal(feed.transactions[0].balanceReflected,null);
  assert.equal(feed.providerUpdatedAt,'2026-12-11T14:00:00.000Z');
  f.provide((account,cursor)=>{
    assert.equal(cursor,account==='checking'?'C1':'S1');
    return account==='checking'?delta([debit('posted','checking',{pending_transaction_id:'accepted'})],{removed:[{transaction_id:'accepted'}],next_cursor:'C2'}):delta([],{next_cursor:'S2'});
  });
  feed=await f.sync();
  assert.equal(feed.transactions.length,1);
  assert.equal(feed.matches[0].status,'matched');
  f.provide((account,cursor)=>{
    assert.match(cursor,/2$/);
    return account==='checking'?delta([],{modified:[debit('posted','checking',{amount:30})],next_cursor:'C3'}):delta([],{next_cursor:'S3'});
  });
  assert.equal((await f.sync()).matches[0].remainingCents,2000);
  f.provide((account)=>delta([],{removed:account==='checking'?[{transaction_id:'posted'}]:[]}));
  assert.equal((await f.sync()).matches[0].status,'open');
});
test('failed second-account sync leaves both cursors unchanged; revoked consent deletes cached records',async t=>{
  const f=await setupPlaid(t);
  f.provide(account=>account==='checking'?delta([debit('one')],{next_cursor:'check-1'}):delta([],{next_cursor:'save-1'}));
  await f.sync();
  f.provide(account=>account==='checking'?delta([],{removed:[{transaction_id:'one'}],next_cursor:'uncommitted'}):Response.json({}, {status:502}));
  await assert.rejects(f.sync(),{code:502});
  assert.equal((await f.get()).matches[0].status,'matched');
  f.provide((account,cursor)=>{
    assert.equal(cursor,account==='checking'?'check-1':'save-1');
    return delta([]);
  });
  await f.sync();
  await f.req('disconnect',{});
  const disconnected=await f.get();
  assert.equal(disconnected.connected,false);
  assert.equal(disconnected.transactions.length,0);
  assert.equal(await f.env.DB.prepare('SELECT COUNT(*) AS n FROM bank_feeds').first('n'),0);
  await assert.rejects(f.sync(),{code:409});
});
test('concurrent sync never overwrites a newer completed cursor; changed selection wipes old activity',async t=>{
  const f=await setupPlaid(t);
  let release,signal;
  const wait=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{signal=resolve;});
  let first=true;
  f.provide(async(account)=>{
    if(account==='checking' && first) { first=false;signal();await wait;return delta([debit('old')],{next_cursor:'stale'}); }
    return delta(account==='checking'?[debit('current')]:[],{next_cursor:'current'});
  });
  const old=f.sync();
  await started;
  await f.sync();
  release();
  await assert.rejects(old,{code:409});
  assert.equal((await f.get()).transactions.length,1);
  const staleState=structuredClone(f.state);
  f.state.planning.savingsAccountIds=[];
  await persist(f.env.DB,'owner',f.state);
  assert.equal((await f.get()).transactions.length,0);
  await assert.rejects(syncBankFeed(f.env,'owner',staleState,{source:'plaid',nowISO}),{code:409});
});
