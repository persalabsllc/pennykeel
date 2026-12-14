// Server only. The caller gates enrollment, MFA, owner, consent and expiry.
// No sandbox credentials, persistent cursors, account access grants or payment endpoints.
import {PAY_HISTORY_DAYS, payrollHint} from '../public/pay-history.mjs';

const origin='https://production.plaid.com';
const valid=value=>typeof value==='string' && value.trim().length>0 && value.length<=512;
const timestamp=value=>valid(value)&&Number.isFinite(Date.parse(value))?new Date(value).toISOString():null;
const cents=value=>typeof value==='number'&&Number.isSafeInteger(Math.round(value*100))?Math.round(value*100):null;
const token=(value,kind)=>valid(value)&&value.startsWith(kind+'-production-')&&/^[a-zA-Z0-9_-]+$/.test(value)&&value.length>kind.length+12;
const mutation=Symbol('retry sync');
function check(ok,status=502,message='The bank returned incomplete data. Refresh to retry.') {
  if(!ok) throw Object.assign(new Error(message),{status});
}

// Never forward a raw response, provider error message, request header or key to the browser or logs.
const setupErrors=new Set(['INVALID_API_KEYS','INVALID_SECRET','INVALID_CLIENT_ID','MISSING_FIELDS',
  'INVALID_FIELD','INVALID_HEADERS','INVALID_PRODUCT','UNAUTHORIZED_ENVIRONMENT','UNAUTHORIZED_IP_ADDRESS',
  'ACCESS_NOT_GRANTED','USER_PERMISSION_DENIED','PRODUCTS_NOT_SUPPORTED','PRODUCT_NOT_ENABLED',
  'RATE_LIMIT_EXCEEDED','INSTITUTIONS_GET_LIMIT','PLANNED_MAINTENANCE','INTERNAL_SERVER_ERROR']);
function unavailable(reason,readReason=reason) {
  const message=reason==='INVALID_API_KEYS'
    ? 'Plaid rejected the production credentials. Check the server settings before linking.'
    : 'The bank connection is unavailable. Retry later.';
  throw Object.assign(new Error(message),{status:502,setupReason:reason,readReason});
}

// Only local classifications cross this boundary. Auth failures, throttling,
// malformed responses and changed accounts must not trigger an immediate retry.
const temporaryReads=new Set(['timeout','connection-error','provider-error','INTERNAL_SERVER_ERROR']);
export const temporaryBankRead=error=>temporaryReads.has(error?.readReason);

// Config checks run locally before any request. The ID format is a hint only when
// a field is duplicated. Never substitute credentials or send either value to the UI.
export function pilotCredentialIssue(env) {
  const client=env?.PLAID_PRODUCTION_CLIENT_ID?.trim(), secret=env?.PLAID_PRODUCTION_SECRET?.trim();
  if(!valid(client)||!valid(secret)) return 'missing-key';
  if(client===secret) return /^[a-f0-9]{24}$/i.test(client)?'duplicate-review-secret':'duplicate-review-client-id';
  if(!/^[!-~]+$/.test(client)) return 'client-id-format';
  if(!/^[!-~]+$/.test(secret)) return 'secret-format';
  return null;
}

async function post(env,path,body,deadline=Infinity) {
  const client=env?.PLAID_PRODUCTION_CLIENT_ID?.trim(), secret=env?.PLAID_PRODUCTION_SECRET?.trim();
  check(!pilotCredentialIssue(env),503,'Check the live bank credentials before connecting.');
  const timeout=Math.min(12_000,deadline-Date.now());
  if(timeout<=0) unavailable('timeout');
  const signal=AbortSignal.timeout(timeout);
  let result,ok,status;
  try {
    const response=await (env.PLAID_PRODUCTION_FETCH??fetch)(origin+path,{
      method:'POST',redirect:'error',signal,
      headers:{'Content-Type':'application/json','PLAID-CLIENT-ID':client,'PLAID-SECRET':secret,'Plaid-Version':'2020-09-14'},
      body:JSON.stringify(body)
    });
    ok=response.ok;
    status=response.status;
    result=await response.json();
  } catch(error) {
    if(status===408) unavailable('non-json-response','timeout');
    if(status>=500) unavailable('non-json-response','provider-error');
    if(status && !ok) unavailable(status===403?'http-forbidden':'non-json-response');
    if(signal.aborted || error?.name==='TimeoutError') unavailable('timeout');
    if(status) unavailable('non-json-response');
    unavailable('connection-error');
  }
  if(ok && (signal.aborted || Date.now()>=deadline)) unavailable('timeout');
  if(!ok && path==='/transactions/sync' && result?.error_code==='TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION') throw mutation;
  if(!ok || result?.error_code) {
    if(setupErrors.has(result?.error_code)) unavailable(result.error_code,
      [401,403,429].includes(status)?'request-rejected':result.error_code);
    if(status===401 || status===403) unavailable('http-access-denied');
    if(status===429) unavailable('rate-limit');
    if(result?.error_code==='REQUEST_TIMEOUT' || status===408) unavailable('request-rejected','timeout');
    if(status>=500) unavailable('provider-error',result?.error_code?'request-rejected':'provider-error');
    unavailable('request-rejected');
  }
  check(result && typeof result==='object' && !Array.isArray(result));
  return result;
}

// A directory lookup verifies production credentials without creating a Link session or Item.
export async function checkPilotCredentials(env) {
  const result=await post(env,'/institutions/get',{count:1,offset:0,country_codes:['US']});
  return Array.isArray(result.institutions);
}

async function scoped(owner,item,kind,id) {
  check(valid(owner)&&valid(item)&&valid(id));
  const bytes=new TextEncoder().encode(JSON.stringify(['pennykeel-production',owner,item,kind,id]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
}

function access(connection) {
  check(token(connection?.accessToken,'access')&&valid(connection.itemId)&&valid(connection.providerUser),409,'Reconnect the pilot institution.');
  return {access_token:connection.accessToken};
}

export async function createPilotLink(env,owner) {
  check(valid(owner)&&!owner.includes('@'),401,'Sign in to continue.');
  const {user_id:providerUser}=await post(env,'/user/create',{client_user_id:owner});
  check(valid(providerUser));
  // Desktop web Link uses a popup. Embedded webviews require a redirect handler.
  const {link_token:linkToken,expiration}=await post(env,'/link/token/create',{
    user_id:providerUser,client_name:'PennyKeel',language:'en',country_codes:['US'],
    products:['transactions'],transactions:{days_requested:PAY_HISTORY_DAYS},
    account_filters:{depository:{account_subtypes:['checking','savings']}}
  });
  const expiresAt=timestamp(expiration);
  check(token(linkToken,'link')&&Date.parse(expiresAt)>Date.now());
  return {linkToken,expiresAt,providerUser};
}

async function userItems(env,providerUser) {
  check(valid(providerUser),409,'Start a new bank connection.');
  const {items}=await post(env,'/user/items/get',{user_id:providerUser});
  check(Array.isArray(items)&&items.every(i=>valid(i?.item_id)));
  return items.map(i=>i.item_id);
}

export async function exchangePilotLink(env,providerUser,publicToken) {
  check(token(publicToken,'public'),400,'Complete a new live Link session.');
  const ids=await userItems(env,providerUser);
  check(ids.length,409,'Waiting for Plaid to confirm the connection. Try again.');
  const {access_token:accessToken,item_id:itemId}=await post(env,'/item/public_token/exchange',{public_token:publicToken});
  check(ids.includes(itemId)&&token(accessToken,'access'),403,'The connection could not be verified for this household.');
  return {accessToken,itemId,providerUser};
}

async function accountsFor(owner,connection,send) {
  check(valid(owner),401,'Sign in to continue.');
  const {item,accounts}=await send(access(connection));
  check(item?.item_id===connection.itemId&&!item.error&&Array.isArray(accounts));
  const candidates=accounts.filter(a=>a?.type==='depository'&&['checking','savings'].includes(a.subtype)&&a.balances?.iso_currency_code==='USD');
  const pairs=await Promise.all(candidates.map(async a=>[await scoped(owner,item.item_id,'account',a.account_id),a]));
  check(new Map(pairs).size===pairs.length);
  return new Map(pairs);
}

export async function readPilotAccounts(env,owner,connection) {
  const rows=await accountsFor(owner,connection,body=>post(env,'/accounts/balance/get',body));
  const observed=new Date().toISOString();
  return Array.from(rows,([id,a])=>{
    const b=a.balances,sourceUpdatedAt=timestamp(b.last_updated_datetime);
    check(b.last_updated_datetime==null||sourceUpdatedAt);
    return {id,label:valid(a.name)?a.name.slice(0,160):'Linked account',type:a.type,kind:a.subtype,
      subtype:a.subtype,currency:'USD',availableCents:cents(b.available),currentCents:cents(b.current),
      observedAt:sourceUpdatedAt??observed,sourceUpdatedAt};
  });
}

const statuses=['unknown','NOT_READY','INITIAL_UPDATE_COMPLETE','HISTORICAL_UPDATE_COMPLETE'];
async function stream(read,connection,account,checkWindow) {
  // A changed page invalidates all earlier pages. Start over exactly once.
  for(let attempt=0;attempt<2;attempt++) {
    const rows=new Map(),seen=new Set();
    let cursor;
    try {
      for(let i=0;i<12;i++) {
        checkWindow();
        const page=await read('/transactions/sync',{...access(connection),cursor,count:500,options:{account_id:account}});
        check(typeof page.has_more==='boolean' && [page.added,page.modified,page.removed].every(Array.isArray));
        for(const row of [...page.added,...page.modified]) {
          check(row?.account_id===account && valid(row.transaction_id));
          rows.set(row.transaction_id,row);
        }
        for(const row of page.removed) {
          check(valid(row?.transaction_id)&&(!row.account_id||row.account_id===account));
          rows.delete(row.transaction_id);
        }
        check(rows.size<=6000);
        if(!page.has_more) return {rows,status:Math.max(0,statuses.indexOf(page.transactions_update_status))};
        cursor=page.next_cursor;
        check(typeof cursor==='string'&&cursor.length&&cursor.length<=8192&&!seen.has(cursor));
        seen.add(cursor);
      }
      check(false,409,'Too many transactions to complete a reliable pilot review.');
    } catch(error) {
      if(error!==mutation) throw error;
    }
  }
  check(false,409,'Bank activity changed during the review. Please refresh.');
}

async function normalize(tx,accountId,hash) {
  const amountCents=cents(tx.amount),name=tx.merchant_name||tx.name;
  check(amountCents!==null&&typeof tx.pending==='boolean'&&typeof name==='string');
  const primary=tx.personal_finance_category?.primary;
  const category=String(tx.personal_finance_category?.detailed||primary||tx.category?.[0]||'Uncategorized');
  const row={id:await hash(tx.transaction_id),accountId,date:tx.date,merchant:name.slice(0,160),amountCents,
    category:category.slice(0,100).replaceAll('_',' '),transfer:/^TRANSFER_(IN|OUT)$/.test(primary),
    pending:tx.pending,balanceReflected:null,
    ...(tx.pending_transaction_id?{pendingTransactionId:await hash(tx.pending_transaction_id)}:{})};
  const hint=payrollHint(row,tx.name);
  if(hint) row.payrollHint=hint;
  return row;
}

export async function pilotFeed(env,owner,connection,selectedIds,checkWindow=()=>{}) {
  const ids=selectedIds instanceof Set?[...selectedIds]:selectedIds;
  check(Array.isArray(ids)&&ids.length>0&&ids.length<=16&&new Set(ids).size===ids.length,400,'Select the accounts for this pilot.');
  // One transport retry across the entire import, even with several accounts or
  // pages. Repeat only the interrupted request, never a paid balance check,
  // Link exchange or other change. Leave time to finish the rest of the run.
  let retryAvailable=true;
  // Bound the entire paginated import as well as each request. Leave time
  // for the single balance read and a durable hold before the 60s host limit.
  const deadline=Date.now()+30_000, retryBy=deadline-5_000;
  async function read(path,body) {
    try {return await post(env,path,body,deadline);}
    catch(error) {
      if(!retryAvailable || !temporaryBankRead(error) || Date.now()>=retryBy) throw error;
      retryAvailable=false;
      await new Promise(resolve=>setTimeout(resolve,500));
      checkWindow();
      if(Date.now()>=retryBy) throw error;
      return post(env,path,body,deadline);
    }
  }
  const accounts=await accountsFor(owner,connection,body=>read('/accounts/get',body));
  check(ids.every(id=>accounts.has(id)),409,'The selected bank accounts changed. Review your selection.');
  // Normalize the inclusive window on the household calendar downstream.
  // UTC can be a day ahead when US accounts report a new posting date.
  const from=new Date(Date.now()-PAY_HISTORY_DAYS*86400000).toISOString().slice(0,10);
  const latest=new Date().toISOString().slice(0,10);
  const hash=id=>scoped(owner,connection.itemId,'transaction',id);
  async function collect() {
    let status=statuses.length-1;
    const transactions=[];
    for(const id of ids) {
      const page=await stream(read,connection,accounts.get(id).account_id,checkWindow);
      status=Math.min(status,page.status);
      for(const tx of page.rows.values()) {
        check(typeof tx.date==='string'&&/^\d{4}-\d\d-\d\d$/.test(tx.date)&&timestamp(tx.date)?.slice(0,10)===tx.date);
        if(tx.date<from||tx.date>latest) continue;
        check(tx.iso_currency_code==='USD');
        transactions.push(await normalize(tx,id,hash));
      }
    }
    return {transactions,status};
  }
  const started=Date.now();
  let {transactions,status}=await collect();
  checkWindow();
  const info=await read('/item/get',access(connection));
  check(info.item?.item_id===connection.itemId&&!info.item.error);
  const providerUpdatedAt=timestamp(info.status?.transactions?.last_successful_update);
  if(!providerUpdatedAt) status=0;
  // An Item update can land between reading the first account and getting
  // its timestamp. Re-read the selected accounts once within the original
  // deadline so the new timestamp doesn't describe the older set of rows.
  else if(Date.parse(providerUpdatedAt)>=started && Date.parse(providerUpdatedAt)<=Date.now()) {
    ({transactions,status}=await collect());
  }
  const posted=new Set(transactions.filter(t=>!t.pending&&t.pendingTransactionId).map(t=>t.pendingTransactionId));
  return {transactions:status<2?[]:transactions.filter(t=>!posted.has(t.id)).sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id)),
    asOf:new Date().toISOString(),providerUpdatedAt,historyStatus:statuses[status]};
}

export async function removePilot(env,connection) {
  const body=access(connection);
  try {await post(env,'/item/remove',body);}
  catch(error) {
    // A previous removal may have succeeded after a client timeout. Only a
    // confirmed absence permits the caller to forget its revocation handle.
    if((await userItems(env,connection.providerUser)).includes(connection.itemId)) throw error;
  }
}
