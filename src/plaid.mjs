import { decide } from './model.mjs';
import { emptyAllocation } from './engine.mjs';
import { getSnapshot } from './store.mjs';

// Tenant-scoped, read-only Plaid Sandbox adapter. The dispatcher authenticates
// the session and supplies its member id. Provider data never joins the payment book.
const origin = 'https://sandbox.plaid.com';
const encode = new TextEncoder();
const decode = new TextDecoder();
const fields = 'owner_id, provider_user, link_expires, item_id, token_box, institution, snapshot, observed_at, revoking';
const view = (object, status = 200) => Response.json(object, {status, headers: {'cache-control':'no-store'}});
class IntegrationError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function reject(status, message) { throw new IntegrationError(status, message); }
function bytes(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); }
function base64(b) { return btoa(String.fromCharCode(...b)); }
function validKey(value) {
  try { return typeof value === 'string' && bytes(value).byteLength === 32; }
  catch { return false; }
}
export function plaidAvailable(env) {
  return Boolean(env?.PLAID_CLIENT_ID && env?.PLAID_SANDBOX_SECRET && validKey(env.PLAID_TOKEN_KEY));
}
async function cryptKey(env) {
  return crypto.subtle.importKey('raw', bytes(env.PLAID_TOKEN_KEY), 'AES-GCM', false, ['encrypt','decrypt']);
}
function aad(owner, item) { return encode.encode(JSON.stringify(['daybook-plaid-sandbox',owner,item])); }
async function seal(env, owner, item, token) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(owner,item)}, await cryptKey(env), encode.encode(token));
  return base64(iv) + '.' + base64(new Uint8Array(encrypted));
}
async function unseal(env, row) {
  const [iv, cipher] = row.token_box.split('.');
  try {
    const clear = await crypto.subtle.decrypt({name:'AES-GCM', iv:bytes(iv), additionalData:aad(row.owner_id,row.item_id)}, await cryptKey(env), bytes(cipher));
    return decode.decode(clear);
  } catch { reject(503,'The stored bank connection could not be unlocked.'); }
}
async function plaid(env, path, body) {
  // The paths supplied by this module and sandbox hostname are compile-time constants.
  let response;
  try {
    response = await (env.PLAID_FETCH || fetch)(origin + path, {
      method:'POST', redirect:'error', signal: AbortSignal.timeout(12_000),
      headers:{'Content-Type':'application/json', 'PLAID-CLIENT-ID':env.PLAID_CLIENT_ID, 'PLAID-SECRET':env.PLAID_SANDBOX_SECRET, 'Plaid-Version':'2020-09-14'},
      body:JSON.stringify(body)
    });
  } catch { reject(502,'The sandbox bank connection could not be reached.'); }
  if (!response.ok) {
    if (path === '/transactions/sync') {
      const details = await response.json().catch(() => ({}));
      if (details?.error_code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') {
        const err = new IntegrationError(409, 'Bank activity changed while fetching pages.');
        err.retryPagination = true;
        throw err;
      }
    }
    reject(502,'Plaid could not complete this sandbox request. Retry or reconnect the institution.');
  }
  try { return await response.json(); }
  catch { reject(502,'The sandbox bank returned an unreadable response.'); }
}
function empty(configured) {
  return {configured,environment:'sandbox',connected:false,disconnectPending:false,institution:null,asOf:null,accounts:[]};
}
function representation(row) {
  if (!row?.token_box || row.revoking) return {...empty(true),disconnectPending:Boolean(row?.revoking)};
  return {...empty(true),connected:true,institution:row.institution,asOf:row.observed_at,accounts:JSON.parse(row.snapshot || '[]')};
}
function changed(result) { return result?.meta?.changes === 1; }
async function bodyOf(request,limit) {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const stream = new TextDecoder();
  let size = 0, text = '';
  try {
    for (;;) {
      const data = await reader.read();
      if (data.done) break;
      size += data.value.byteLength;
      if (size > limit) { await reader.cancel(); reject(413,'Request is too large.'); }
      text += stream.decode(data.value,{stream:true});
    }
    const body = JSON.parse((text + stream.decode()) || '{}');
    if (!body || typeof body !== 'object' || Array.isArray(body)) reject(400,'Expected a JSON object.');
    return body;
  } catch (err) {
    if (err instanceof IntegrationError) throw err;
    reject(400,'Expected a JSON object.');
  }
}
async function getRow(db, owner) {
  return db.prepare('SELECT ' + fields + ' FROM plaid_sandbox_connections WHERE owner_id=?').bind(owner).first();
}
async function lock(db, owner) {
  const id = crypto.randomUUID(), now = Date.now();
  await db.prepare('INSERT INTO plaid_sandbox_connections(owner_id) VALUES (?) ON CONFLICT(owner_id) DO NOTHING').bind(owner).run();
  const result = await db.prepare('UPDATE plaid_sandbox_connections SET lock_id=?,lock_until=? WHERE owner_id=? AND lock_until<=?')
    .bind(id,now+120_000,owner,now).run();
  if (!changed(result)) reject(409,'Another bank connection update is in progress.');
  return id;
}
async function update(db,owner,id,set,values) {
  const result = await db.prepare('UPDATE plaid_sandbox_connections SET '+set+' WHERE owner_id=? AND lock_id=?')
    .bind(...values,owner,id).run();
  if (!changed(result)) reject(409,'The bank connection changed. Refresh the page.');
}
function amount(value,currency) {
  if (currency !== 'USD' || typeof value !== 'number' || !Number.isFinite(value)) return null;
  const result = Math.round(value*100);
  return Number.isSafeInteger(result) ? result : null;
}
async function scopedId(owner,item,id) {
  const input = encode.encode(JSON.stringify([owner,item,id]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', input)), n => n.toString(16).padStart(2,'0')).join('');
}

// Only the read-only sync method crosses this boundary. The caller never receives a token.
export async function plaidTransactionConnection(env, owner) {
  if (!plaidAvailable(env)) return null;
  const row = await getRow(env.DB, owner);
  if (!row?.token_box || row.revoking) return null;
  return {
    key: row.item_id,
    accounts: JSON.parse(row.snapshot || '[]'),
    accountId: raw => scopedId(owner, row.item_id, raw),
    transactionId: raw => scopedId(owner, row.item_id, ['transaction',raw]),
    async lastProviderUpdate() {
      // Optional provenance: missing metadata must not discard a successful activity sync.
      try {
        const info=await plaid(env,'/item/get',{access_token:await unseal(env,row)});
        const date=info.item?.item_id===row.item_id && info.status?.transactions?.last_successful_update;
        return typeof date==='string' && Number.isFinite(Date.parse(date)) ? new Date(date).toISOString() : null;
      } catch { return null; }
    },
    async streams(selected) {
      const token = await unseal(env,row);
      const response = await plaid(env,'/accounts/get',{access_token:token});
      if (response.item?.item_id!==row.item_id || !Array.isArray(response.accounts)) reject(502,'The bank could not verify the selected accounts.');
      const streams = [];
      for (const account of response.accounts) {
        if (account.type!=='depository' || !['checking','savings'].includes(account.subtype) || !account.account_id) continue;
        const id = await scopedId(owner,row.item_id,account.account_id);
        if (!selected.has(id)) continue;
        streams.push({id, page: cursor => plaid(env,'/transactions/sync',{access_token:token,
          ...(cursor ? {cursor} : {}),count:500,options:{account_id:account.account_id}})});
      }
      if (streams.length!==selected.size) reject(409,'The selected accounts changed. Refresh and review the bank connection.');
      return streams;
    }
  };
}
async function refresh(env,row,id) {
  const result = await plaid(env,'/accounts/balance/get',{access_token:await unseal(env,row)});
  if (!Array.isArray(result.accounts) || result.item?.item_id!==row.item_id) reject(502,'The bank could not verify the requested balances.');
  const asOf=new Date().toISOString();
  const selected=result.accounts.filter(a=>typeof a.account_id==='string' && a.type==='depository' && ['checking','savings'].includes(a.subtype));
  const accounts=await Promise.all(selected.map(async a=>{
    const id=await scopedId(row.owner_id,row.item_id,a.account_id);
    const b=a.balances || {}, currency=b.iso_currency_code ?? null;
    return {id,label:typeof a.name==='string'?a.name.slice(0,160):'Linked account', type:a.type,subtype:a.subtype,currency,
      availableCents:amount(b.available,currency),currentCents:amount(b.current,currency),observedAt:asOf,
      sourceUpdatedAt:typeof b.last_updated_datetime==='string'?b.last_updated_datetime:null};
  }));
  await update(env.DB,row.owner_id,id,'snapshot=?,observed_at=?',[JSON.stringify(accounts),asOf]);
}
const reviewStates = {
  open: {status:'open',reflected:false},
  issued: {status:'issued',reflected:false},
  'pending-reflected': {status:'submitted',reflected:true},
  settled: {status:'paid',reflected:true}
};
async function linkedPreview(env,row,body) {
  const accounts=JSON.parse(row.snapshot || '[]');
  const checking=accounts.filter(a=>a.subtype==='checking' && a.currency==='USD');
  const source=body.accountId===undefined && checking.length===1 ? checking[0] : checking.find(a=>a.id===body.accountId);
  if (!source) reject(400,'Select a linked USD checking account.');
  const now=new Date().toISOString();
  const basis={source:'plaid_sandbox', accountLabel:source.label,observedAt:source.observedAt,
    sourceUpdatedAt:source.sourceUpdatedAt,executionEnabled:false};
  const hold=summary=>({...basis,decision:{engine:'policy',status:'hold',summary,actions:[],allocation:emptyAllocation(),
    availableCents:source.availableCents,discretionaryCents:0,shortfallCents:0,committedCents:null,issues:[summary]}});
  if (body.confirmed!==true) return hold('Review this account’s open and already-issued bills, living costs and cushion before using its balance.');
  const {state,revision}=await getSnapshot(env.DB,row.owner_id);
  if (!Array.isArray(body.bills) || body.bills.length!==state.bills.length) return hold('Review every listed bill for this checking account, including those paid from another account.');
  const answers=new Map();
  for (const entry of body.bills) {
    if (!entry || typeof entry.billId!=='string' || answers.has(entry.billId)
        || (entry.state!=='exclude' && !Object.hasOwn(reviewStates,entry.state))) return hold('Choose a current status for every listed bill.');
    answers.set(entry.billId,entry.state);
  }
  const bills=[];
  for (const bill of state.bills) {
    const answer=answers.get(bill.id);
    if (!answer) return hold('Your bill list changed. Review the current list before requesting another preview.');
    if (answer!=='exclude') bills.push({id:bill.id,label:bill.label,amountCents:bill.amountCents,
      dueDate:bill.dueDate,priority:bill.priority,provider:'portal',verified:true,...reviewStates[answer]});
  }
  // The available field is the only funding figure. Never refresh a stale source
  // timestamp just because this server has recently observed the response.
  const mapAccount=(a,kind)=>({id:a.id,kind,availableCents:a.availableCents,observedAt:a.sourceUpdatedAt??a.observedAt});
  const facts={profile:state.profile,accounts:[mapAccount(source,'checking'),...accounts
    .filter(a=>a.subtype==='savings' && a.currency==='USD').map(a=>mapAccount(a,'savings'))],
    bills,mandate:{enabled:false,billIds:[],limitCents:0,allowSavings:true,allowInvesting:true,allowFun:true}};
  const decision=await decide(facts,now,env);
  const latest=await getSnapshot(env.DB,row.owner_id);
  if (latest.revision!==revision) return hold('The household plan changed during review. Reconfirm the current bills and expenses.');
  return {...basis,decision:{...decision,actions:decision.actions.map(action=>({...action,executionEligible:false,
    executionReason:'Linked-account previews are read-only.'}))}};
}

async function run(op,body,owner,env,row,id) {
  const db=env.DB;
  if (op==='disconnect') {
    if (row.token_box) {
      await update(db,owner,id,'revoking=1,snapshot=NULL,observed_at=NULL,link_expires=NULL',[]);
      try { await plaid(env,'/item/remove',{access_token:await unseal(env,row)}); }
      catch (err) {
        // A previous remote removal may already have succeeded. Reconcile before forgetting the key.
        const mine=await plaid(env,'/user/items/get',{user_id:row.provider_user});
        if (!Array.isArray(mine.items) || mine.items.some(item=>item.item_id===row.item_id)) throw err;
      }
    }
    await update(db,owner,id,'item_id=NULL,token_box=NULL,institution=NULL,snapshot=NULL,observed_at=NULL,revoking=0,link_expires=NULL',[]);
    return empty(true);
  }
  if (row.revoking) reject(409,'Finish disconnecting this institution first.');
  if (op==='link-token') {
    if (row.token_box) reject(409,'Disconnect the existing institution first.');
    let providerUser=row.provider_user;
    if (!providerUser) {
      const created=await plaid(env,'/user/create',{client_user_id:owner});
      providerUser=created.user_id;
      if (typeof providerUser!=='string' || !providerUser) reject(502,'Plaid did not provide a sandbox user ID. Use a client enabled for the new Users API.');
      await update(db,owner,id,'provider_user=?',[providerUser]);
    }
    const link=await plaid(env,'/link/token/create',{client_name:'PennyKeel',country_codes:['US'],language:'en',user_id:providerUser,
      products:['transactions'],transactions:{days_requested:180},account_filters:{depository:{account_subtypes:['checking','savings']}}});
    const expiry=Date.parse(link.expiration);
    if (!Number.isFinite(expiry) || expiry<=Date.now() || !link.link_token?.startsWith('link-sandbox-')) reject(502,'Plaid did not create a valid sandbox Link session.');
    await update(db,owner,id,'link_expires=?',[expiry]);
    return {linkToken:link.link_token};
  }
  if (op==='exchange') {
    if (row.token_box) return representation(row);
    if (!row.provider_user || !(row.link_expires>Date.now())) reject(409,'Start a new bank connection first.');
    if (typeof body.publicToken!=='string' || !/^public-sandbox-[A-Za-z0-9-]{1,150}$/.test(body.publicToken)) reject(400,'A Plaid Sandbox public token is required.');
    const items=await plaid(env,'/user/items/get',{user_id:row.provider_user});
    if (!Array.isArray(items.items) || !items.items.length) reject(409,'Plaid has not confirmed this household’s completed Link session yet. Try again.');
    const exchange=await plaid(env,'/item/public_token/exchange',{public_token:body.publicToken});
    const item=items.items.find(entry=>entry.item_id===exchange.item_id);
    if (!item || typeof exchange.access_token!=='string' || !exchange.access_token.startsWith('access-sandbox-')) reject(403,'The bank connection does not match this household.');
    const box=await seal(env,owner,item.item_id,exchange.access_token);
    await update(db,owner,id,'item_id=?,token_box=?,institution=?,link_expires=NULL',[item.item_id,box,typeof item.institution_name==='string'?item.institution_name.slice(0,160):null]);
    row=await getRow(db,owner);
    // Save the verified Item before fetching so a failed balance call can be retried without replaying Link.
  }
  if (!row.token_box) reject(409,'Connect a sandbox institution first.');
  await refresh(env,row,id);
  const snapshot=await getRow(db,owner);
  return op==='preview'?linkedPreview(env,snapshot,body):representation(snapshot);
}
export async function readLinkedBalances(env,owner,requestFresh=false) {
  if(!plaidAvailable(env)) return [];
  let row=await getRow(env.DB,owner);
  if(!row?.token_box || row.revoking) return [];
  if(requestFresh) {
    const lease=await lock(env.DB,owner);
    try {
      row=await getRow(env.DB,owner);
      if(!row?.token_box || row.revoking) return [];
      await refresh(env,row,lease);
      row=await getRow(env.DB,owner);
    } finally {
      await env.DB.prepare('UPDATE plaid_sandbox_connections SET lock_until=0,lock_id=NULL WHERE owner_id=? AND lock_id=?')
        .bind(owner,lease).run();
    }
  }
  return representation(row).accounts.filter(a=>a.currency==='USD').map(a=>({...a,kind:a.subtype,
    observedAt:a.sourceUpdatedAt??a.observedAt}));
}
export async function handlePlaid(request,env,userId) {
  try {
    if (typeof userId!=='string' || !userId) reject(401,'Sign in first.');
    const op=new URL(request.url).pathname.replace(/^\/api\/plaid\//,'');
    if (!['status','link-token','exchange','refresh','disconnect','preview'].includes(op)) reject(404,'Unknown bank connection request.');
    if (op==='status') {
      if (request.method!=='GET') reject(405,'Use GET for connection status.');
      return view(plaidAvailable(env)?representation(await getRow(env.DB,userId)):empty(false));
    }
    if (request.method!=='POST') reject(405,'Use POST to update a bank connection.');
    if (!plaidAvailable(env)) reject(503,'Plaid Sandbox has not been configured for this installation.');
    const body=await bodyOf(request,op==='preview'?96*1024:4096);
    const id=await lock(env.DB,userId);
    try { return view(await run(op,body,userId,env,await getRow(env.DB,userId),id)); }
    finally { await env.DB.prepare('UPDATE plaid_sandbox_connections SET lock_until=0,lock_id=NULL WHERE owner_id=? AND lock_id=?').bind(userId,id).run(); }
  } catch (err) {
    return view({error:err instanceof IntegrationError?err.message:'The bank connection could not be updated.'},err instanceof IntegrationError?err.status:500);
  }
}
