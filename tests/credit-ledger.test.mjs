import assert from 'node:assert/strict';
import test from 'node:test';
import {openDatabase} from '../local/database.mjs';
import {api} from '../src/api.mjs';
import {blankHousehold,RequestError} from '../src/store.mjs';
import {publicLedger,editLedger} from '../src/credit-ledger.mjs';

const now='2026-12-14T02:00:00Z', date='2026-12-13';
const context={source:'sample',checking:'cash',version:0};
const score={action:'score',id:'',date,model:'fico9',bureau:'equifax',value:685};
const card={action:'card',id:'',date,label:'Teal card',balanceCents:71000,limitCents:50000};
const debt={action:'collection',id:'',date,label:'Elm recovery',kind:'third',reported:'yes',
  status:'review',balanceCents:50000,originalCents:null,payoffCents:null,written:false};
const verified={...debt,status:'verified',payoffCents:31000,written:true,confirmed:true};
function fixture() {
  const state=blankHousehold();
  state.profile.timeZone='America/New_York';
  Object.assign(state.planning,{source:context.source,primaryAccountId:context.checking,confirmed:true});
  return state;
}
function save(state,fields,at=now) {
  return editLedger(state,{...context,version:publicLedger(state)?.version,...fields},at);
}
function reject(state,fields,code=400) {
  const before=structuredClone(state);
  assert.throws(()=>save(state,fields),e=>e instanceof RequestError && e.code===code);
  assert.deepEqual(state,before,'Failed edits must leave the entire workspace unchanged');
}

test('manual tracking separates checking accounts and sources, rejects stale edits and leaves cash alone',()=>{
  const state=fixture(),before=structuredClone(state);
  assert.equal(publicLedger(blankHousehold()),undefined);
  for(const fields of [card,score,verified,{action:'pace',monthlyCents:7500}])save(state,fields);
  const {creditLedgers,...rest}=state;
  assert.deepEqual(rest,before);
  assert.equal(creditLedgers.length,1);
  assert.equal(publicLedger(state).monthlyCents,7500);
  reject(state,{action:'pace',monthlyCents:25000,version:3},409);
  state.planning.primaryAccountId='other';
  reject(state,score,409);
  assert.deepEqual(publicLedger(state),{version:0,scores:[],collections:[],cards:[],monthlyCents:0});
  save(state,{...score,checking:'other',value:770});
  state.planning.primaryAccountId='cash';
  for(const source of ['live','plaid']) {
    state.planning.source=source;
    assert.equal(publicLedger(state).collections.length,0);
    reject(state,score,409);
  }
  state.planning.source=context.source;
  assert.equal(publicLedger(state).scores[0].value,685);
  state.planning.confirmed=false;
  assert.equal(publicLedger(state),undefined);
  reject(state,verified,409);
});

test('scores are dated in the household zone and unique per date, model and bureau',()=>{
  const state=fixture();
  for(const patch of [{date:'2026-12-14'},{date:'2025-02-29'},{date:'2026-1-20'},{date:'0000-01-01'},
    {date:null},{model:'any'},{bureau:['equifax']},{value:299},{value:851},{value:700.5},{value:'700'}])
    reject(state,{...score,...patch});
  save(state,{...score,date:'2024-02-29',value:300});
  save(state,score);
  reject(state,{...score,value:699});
  save(state,{...score,bureau:'transunion'});
  save(state,{...score,model:'fico8'});
  const rows=publicLedger(state).scores;
  assert.equal(rows.at(-1).date,'2024-02-29');
  const id=rows.find(s=>s.value===685 && s.model===score.model && s.bureau===score.bureau).id;
  assert.match(id,/^[a-f0-9-]{36}$/);
  save(state,{...score,id,value:850});
  assert.equal(rows.length,4);
  assert.equal(rows.find(s=>s.id===id).value,850);
  reject(state,{...score,id,model:'fico8'});
});

test('only validated fields and nicknames are saved, with whole cents and honest over-limit balances',()=>{
  const state=fixture();
  for(const patch of [{label:' '},{label:'<b>tag</b>'},{label:'A'.repeat(53)},{label:'Card １２３４-５６７８'},
    {label:'Account 12 34 56'},{label:'123'},{label:'A\nB'},{limitCents:0},{balanceCents:-1},{balanceCents:1.4},
    {limitCents:100_000_000_001},{balanceCents:NaN},{ssn:'not a field'},{action:'constructor'}])
    reject(state,{...card,...patch});
  for(const n of [-1,0.9,Infinity,'1',null])reject(state,{action:'pace',monthlyCents:n});
  save(state,card);
  const {id,...saved}=publicLedger(state).cards[0];
  assert.deepEqual(saved,{date,label:'Teal card',balanceCents:71000,limitCents:50000});
  reject(state,{...card,label:'TEAL-Card'});
  save(state,{...card,id,balanceCents:0});
  assert.equal(publicLedger(state).cards[0].balanceCents,0);
  save(state,debt);
  reject(state,{...debt,label:' ÉLM.Recovery '});
  reject(state,{...verified,id},409);
});

test('collection verification requires complete confirmations, and disputed or sent money requires fresh review',()=>{
  const state=fixture();
  for(const patch of [{status:'paid'},{reported:true},{kind:'medical loan'},{balanceCents:0},{payoffCents:null},
    {payoffCents:-1},{originalCents:0},{originalCents:1.2},{confirmed:'yes'},{confirmed:false},
    {written:false},{verifiedAt:now},{rechecked:1},{date:'2026-11-12'},{bureau:'experian'}])reject(state,{...verified,...patch});
  save(state,verified);
  const entry=()=>publicLedger(state).collections[0];
  const {id}=entry();
  assert.equal(entry().verifiedAt,now);
  assert.equal(entry().bureau,'other');
  assert.equal(entry().originalCents,null);
  assert.equal(entry().payoffCents,31000);
  assert.equal(entry().balanceCents,50000);
  assert.ok(!Object.hasOwn(entry(),'confirmed'));
  for(const status of ['sent','disputed']) {
    save(state,{...debt,id,status});
    assert.ok(!Object.hasOwn(entry(),'verifiedAt'));
    for(const row of [debt,verified,{...debt,status:'resolved',confirmed:true}])reject(state,{...row,id});
  }
  const later='2026-12-15T01:00:00Z';
  save(state,{...verified,id,rechecked:true},later);
  assert.equal(entry().verifiedAt,later);
  const done={...debt,id,status:'resolved',balanceCents:null};
  reject(state,done);
  save(state,{...done,confirmed:true});
  assert.equal(entry().balanceCents,0);
  assert.equal(entry().status,'resolved');
  assert.ok(!Object.hasOwn(entry(),'verifiedAt'));
});

test('collection verification pins the current bureau until another explicit verification',()=>{
  const state=fixture();
  save(state,score);
  save(state,{...score,date:'2026-12-10',bureau:'experian'});
  save(state,{...debt,label:'Unverified example'});
  assert.equal(publicLedger(state).collections[0].bureau,'equifax');
  save(state,{...verified,date:'2026-11-13'});
  const book=publicLedger(state),id=book.collections[1].id;
  assert.equal(book.collections[1].bureau,'equifax');
  save(state,{...score,bureau:'transunion'});
  assert.equal(book.scores[0].bureau,'transunion');
  assert.equal(book.collections[0].bureau,'equifax');
  assert.equal(book.collections[1].bureau,'equifax');
  save(state,{...verified,id});
  assert.equal(book.collections[1].bureau,'transunion');
});

test('single removal and clear both require consent and advance the version, including after clearing',()=>{
  const state=fixture();
  save(state,card);
  save(state,verified);
  save(state,{action:'pace',monthlyCents:9000});
  const remove={action:'remove',group:'cards',id:publicLedger(state).cards[0].id,confirmed:true};
  reject(state,{...remove,confirmed:'true'});
  reject(state,{...remove,group:'__proto__'});
  reject(state,{...remove,group:'collections'},409);
  save(state,remove);
  reject(state,remove,409);
  assert.equal(publicLedger(state).collections.length,1);
  reject(state,{action:'clear'});
  save(state,{action:'clear',confirmed:true});
  assert.deepEqual(publicLedger(state),{version:5,scores:[],cards:[],collections:[],monthlyCents:0});
  reject(state,{...card,version:0},409);
  assert.ok(!JSON.stringify(state).includes('Elm recovery'));
});

test('a full collection list still permits edits but refuses additional rows',()=>{
  const state=fixture();
  for(let i=0;i<40;i++)save(state,{...debt,label:'Collector '+i});
  reject(state,debt);
  save(state,{...verified,id:publicLedger(state).collections[0].id});
  assert.equal(publicLedger(state).collections.length,40);
  assert.equal(publicLedger(state).collections[0].status,'verified');
});

test('only the selected signed-in workspace returns manual credit entries, and tracking does not fund a payment',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse(now)});
  const env={DB:openDatabase(':memory:')}, origin='https://workspace.example';
  t.after(()=>env.DB.close());
  async function household(email) {
    let cookie='',memberId;
    async function send(path,body,status=200,member=memberId) {
      const res=await api(new Request(origin+'/api/'+path,{method:body?'POST':'GET',
        headers:{origin,cookie,'content-type':'application/json',
          ...(member?{'x-pennykeel-member':member}:{})},body:JSON.stringify(body)}),env);
      assert.match(res.headers.get('cache-control'),/no-store/);
      const data=await res.json();
      assert.equal(res.status,status,path+' '+(data.error||''));
      if(data.user) {
        cookie=res.headers.get('set-cookie').split(';')[0];
        memberId=data.user.id;
      }
      return data;
    }
    await send('auth/signup',{email,password:'fictional household test passphrase'});
    await send('profile',{name:'Example',timeZone:'America/New_York',horizonDays:14,goal:'balanced',
      essentialsCents:10000,cushionCents:20000});
    await send('connect',{scenario:'steady',consent:true});
    return {send,member:memberId};
  }
  const {send}=await household('ledger@example.test'), other=await household('other@example.test');
  const path='state?include=workspace',before=await send(path);
  const form={...context,checking:before.planning.primaryAccountId,...verified};
  for(const member of [null,other.member]) {
    await send('credit-plan',form,401,member);
    await send(path,undefined,401,member);
  }
  await other.send('credit-plan',form,409);
  const saved=await send('credit-plan',form);
  assert.deepEqual(saved,{ok:true});
  await send('credit-plan',form,409);
  await send('credit-plan',{...context,version:1,checking:form.checking,action:'example',confirmed:true},409);
  const after=await send(path);
  assert.equal(after.ledger.version,1);
  assert.equal(after.ledger.collections[0].label,verified.label);
  assert.deepEqual(after.bills,before.bills);
  assert.deepEqual(after.decision,before.decision);
  assert.equal((await other.send(path)).ledger.collections.length,0);
  for(const data of [saved,after.workspace,await send('state'),await send('plan'),await send('credit/status'),
    await send('account/export',{confirm:true})])
    assert.doesNotMatch(JSON.stringify(data),/"(?:ledger|creditLedgers)"|Elm recovery/);
  await send('credit-plan',{...context,checking:form.checking,action:'clear',version:1,confirmed:true});
  assert.equal((await send(path)).ledger.collections.length,0);
});
