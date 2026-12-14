import { assertThat, RequestError } from './store.mjs';
import { plaidTransactionConnection } from './plaid.mjs';
import { matchBills, recurringActivity, spendSummary } from './matches.mjs';
import { householdDay } from './recurring.mjs';
import { analyzePaydays } from './pay-pattern.mjs';
import { payrollHint } from '../public/pay-history.mjs';

const feedWhere = 'owner_id=? AND source=?';
const writeGuard = 'EXISTS(SELECT 1 FROM bank_feeds WHERE owner_id=? AND source=? AND stamp=?)';
const sql = (db, text, ...params) => db.prepare(text).bind(...params);
const conflict = 'The bank feed changed during this request. Refresh and try again.';
const today = () => new Date().toISOString();

function calendarDate(at, zone = 'UTC') {
  const day=householdDay(at,zone);
  assertThat(day,400,'Choose a valid household time zone and observation date.');
  return day;
}
function sampleHistory(accountId, savingsId, anchorDay) {
  const [year,month,day] = anchorDay.split('-').map(Number);
  const rows = [];
  const add = (offset, ordinal, merchant, amountCents, category, account = accountId, transfer = false) => {
    const length = new Date(Date.UTC(year,month+offset,0)).getUTCDate();
    const date = new Date(Date.UTC(year,month-1+offset,Math.min(ordinal,length))).toISOString().slice(0,10);
    if (date > anchorDay) return;
    rows.push({id:'fixture:'+offset+':'+merchant+':'+account,accountId:account,date,merchant,amountCents,
      category,transfer,pending:false,balanceReflected:true});
  };
  for (const offset of [-3,-2,-1,0]) {
    // The last recurring observation is within one month and its next estimate is in the current planning window.
    add(offset, Math.min(day+2,28), 'Cedarline Internet', 6200, 'Utilities');
    add(offset, 7, 'Paper Moon Music', 999, 'Subscriptions');
    add(offset, 1, 'Harbor Works payroll', -218500, 'Income');
    add(offset, 3, 'Lake Market', 7350+offset*190, 'Groceries');
    add(offset, 8, 'Union Station Cafe', 1470+offset*60, 'Restaurants');
    add(offset,15, 'West End Market', 8100-offset*90, 'Groceries');
    if (savingsId) {
      add(offset, 1, 'Savings transfer', 10000, 'Transfer out', accountId, true);
      add(offset, 1, 'Savings transfer', -10000, 'Transfer in', savingsId, true);
    }
  }
  return rows;
}

async function connection(env, owner, state, source) {
  assertThat(['sample','plaid'].includes(source),400,'Choose a supported bank source.');
  const selected = state.planning?.source;
  if (selected && selected !== source) return null;
  const primary = state.planning?.primaryAccountId;
  const savings = state.planning?.savingsAccountIds || [];
  if (source === 'sample') {
    if (!state.connection?.enabled || state.connection.provider !== 'sandbox') return null;
    const checking = state.accounts.find(a => a.kind === 'checking' && (!primary || a.id === primary));
    if (!checking) return null;
    const reserve = state.accounts.filter(a => a.kind === 'savings' && (!selected || savings.includes(a.id)));
    return {key:checking.id,checking:checking.id,accountIds:new Set([checking.id,...reserve.map(a=>a.id)]),
      savings:reserve[0]?.id,anchor:state.connection.consentedAt || checking.observedAt};
  }
  if (selected !== 'plaid' || !primary) return null;
  const link = await plaidTransactionConnection(env,owner);
  if (!link?.accounts.some(a=>a.id===primary && a.subtype==='checking' && a.currency==='USD')) return null;
  const ids = link.accounts.filter(a=> a.currency==='USD' && (a.id===primary || (a.subtype==='savings' && savings.includes(a.id)))).map(a=>a.id);
  return {key:JSON.stringify([link.key,...ids.sort()]),checking:primary,accountIds:new Set(ids),savingsSelection:JSON.stringify(savings),link};
}

// Read the metadata and its rows in one consistent DB transaction, including manual assignments.
async function read(db, owner, source) {
  const data = await db.batch(['bank_feeds','bank_transactions','bank_match_choices'].map(table =>
    sql(db,'SELECT * FROM '+table+' WHERE '+feedWhere,owner,source)));
  return {meta:data[0].results[0],rows:data[1].results.map(row=>JSON.parse(row.payload)),
    choices:Object.fromEntries(data[2].results.map(row=>[row.transaction_id,row.bill_id]))};
}
async function ensure(db, owner, source, context) {
  // Re-check stored consent so an old in-flight request cannot recreate a disconnected feed.
  const gate = source === 'plaid'
    ? 'EXISTS(SELECT 1 FROM plaid_sandbox_connections p JOIN households h ON h.member_id=p.owner_id WHERE p.owner_id=? AND p.item_id=? AND p.revoking=0 AND p.token_box IS NOT NULL AND json_extract(h.snapshot,\'$.planning.source\')=\'plaid\' AND json_extract(h.snapshot,\'$.planning.primaryAccountId\')=? AND COALESCE(json_extract(h.snapshot,\'$.planning.savingsAccountIds\'),\'[]\')=?)'
    : 'EXISTS(SELECT 1 FROM households WHERE member_id=? AND json_extract(snapshot,\'$.connection.enabled\')=1)';
  const args = source==='plaid' ? [owner,context.link.key,context.checking,context.savingsSelection] : [owner];
  await sql(db,'INSERT INTO bank_feeds(owner_id,source,link_key,stamp) SELECT ?,?,?,? WHERE '+gate+
    ' ON CONFLICT(owner_id,source) DO NOTHING',owner,source,context.key,crypto.randomUUID(),...args).run();
  const stored = await read(db,owner,source);
  assertThat(stored.meta?.link_key === context.key,409,conflict);
  return stored;
}

function batchRows(items, step, consume) {
  const result=[];
  for (let offset=0;offset<items.length;offset+=step) result.push(consume(items.slice(offset,offset+step)));
  return result;
}

// A stamp elects exactly one writer. Every change, including the cursor, commits atomically.
// Chunked JSON values keep individual statements small while making multi-page sync efficient.
async function commit(db, owner, source, meta, changes, extras = {}) {
  const stamp = crypto.randomUUID(), gate = [owner,source,stamp];
  const statements=[sql(db,'UPDATE bank_feeds SET stamp=?,cursor=?,as_of=?,history_status=?,provider_updated_at=? WHERE '+feedWhere+' AND stamp=? AND link_key=?',
    stamp,extras.cursor ?? meta.cursor,extras.asOf ?? meta.as_of,extras.historyStatus ?? meta.history_status,Object.hasOwn(extras,'providerUpdatedAt') ? extras.providerUpdatedAt : meta.provider_updated_at,owner,source,meta.stamp,meta.link_key)];
  statements.push(...batchRows(changes.removed || [],64, ids => sql(db,
    'DELETE FROM bank_transactions WHERE '+feedWhere+' AND transaction_id IN(SELECT value FROM json_each(?)) AND '+writeGuard,
    owner,source,JSON.stringify(ids),...gate)));
  statements.push(...batchRows(changes.upsert || [],30, rows => sql(db,
    'INSERT INTO bank_transactions(owner_id,source,transaction_id,payload) SELECT ?,?,json_extract(value,\'$.id\'),value FROM json_each(?) WHERE '+writeGuard+
    ' ON CONFLICT(owner_id,source,transaction_id) DO UPDATE SET payload=excluded.payload',owner,source,JSON.stringify(rows),...gate)));
  const choices=extras.choices || [];
  for (const [tx,bill] of choices) {
    if (bill===null) {
      statements.push(sql(db,'DELETE FROM bank_match_choices WHERE '+feedWhere+' AND transaction_id=? AND '+writeGuard,
        owner,source,tx,...gate));
      continue;
    }
    statements.push(sql(db,'INSERT INTO bank_match_choices(owner_id,source,transaction_id,bill_id) SELECT ?,?,?,? WHERE '+writeGuard+
      ' ON CONFLICT(owner_id,source,transaction_id) DO UPDATE SET bill_id=excluded.bill_id',owner,source,tx,bill,...gate));
  }
  if (extras.event) statements.push(sql(db,'INSERT INTO bank_sample_events(owner_id,source,event_id,fingerprint) SELECT ?,?,?,? WHERE '+writeGuard,
    owner,source,extras.event.id,extras.event.fingerprint,...gate));
  const results = await db.batch(statements);
  return results[0].meta.changes === 1;
}

export function describe(stored, state, source, context, at) {
  const now = calendarDate(at,state.profile?.timeZone);
  const scoped = (state.bills || []).filter(b=>b.bankSource===source || (!b.bankSource && source==='sample'));
  const transactions=(stored?.rows || []).filter(t=>context?.accountIds.has(t.accountId)).sort((a,b)=>b.date.localeCompare(a.date)||a.id.localeCompare(b.id));
  const aliases = new Set(scoped.map(b => JSON.stringify([b.bankAccountId || context?.checking,(b.bankMerchant||b.label).trim().toLowerCase()])));
  const activity=recurringActivity(transactions,now);
  const payday=analyzePaydays(transactions,context?.checking,now);
  payday.accountId=context?.checking??null;
  payday.through=now;
  // Share only notices still backed by selected, posted payroll evidence.
  const validPay=new Set(payday.sources.flatMap(s=>s.deposits.map(d=>d.id)));
  payday.newIds=source==='live'?(stored?.paydayIds||[]).filter(id=>validPay.has(id)):[];
  const candidates=activity.candidates.filter(c=>!aliases.has(JSON.stringify([c.accountId,c.merchant.trim().toLowerCase()])));
  // Older bills lack an explicit account. The planner reserves them against
  // checking, so a similar savings debit must never release that reserve.
  const bills=scoped.map(b=>b.bankAccountId ? b : {...b,bankAccountId:context?.checking});
  const matches=matchBills(bills,transactions,stored?.choices || {},now);
  const sampleBalanceAdjustments=Object.create(null);
  if (source==='sample') for (const tx of transactions) {
    if (tx.simulatedEvent) sampleBalanceAdjustments[tx.accountId]=(sampleBalanceAdjustments[tx.accountId]||0)-tx.amountCents;
  }
  return {source,connected:Boolean(context),asOf:stored?.meta?.as_of||null,providerUpdatedAt:stored?.meta?.provider_updated_at||null,historyStatus:stored?.meta?.history_status||'waiting',
    transactions,candidates,matches,payday,spending:{...spendSummary(transactions,now),patterns:activity.patterns},sampleBalanceAdjustments,
    sampleBalanceAdjustmentCents:sampleBalanceAdjustments[context?.checking]||0};
}

async function seed(env, owner, state, context, stored, at) {
  if (stored.meta.as_of) return stored;
  const anchor=calendarDate(context.anchor||at,state.profile?.timeZone);
  const rows=sampleHistory(context.checking,context.savings,anchor);
  await commit(env.DB,owner,'sample',stored.meta,{upsert:rows},{asOf:at,historyStatus:'fictional'});
  return read(env.DB,owner,'sample');
}
export async function getBankFeed(env,owner,state,{source='sample',nowISO=today()}={}) {
  const context = await connection(env,owner,state,source);
  if (!context) return describe(null,state,source,null,nowISO);
  let stored;
  if (source==='sample') {
    stored=await ensure(env.DB,owner,source,context);
    stored=await seed(env,owner,state,context,stored,nowISO);
  } else stored=await read(env.DB,owner,source);
  return describe(stored.meta?.link_key===context.key ? stored:null,state,source,context,nowISO);
}

function checkedId(value) {
  assertThat(typeof value==='string' && value.length>0 && value.length<=512,502,'The provider returned an invalid transaction identifier.');
  return value;
}
async function normalized(tx,context,id,accountCache) {
  const rawAccount=checkedId(tx.account_id);
  let accountId=accountCache.get(rawAccount);
  if (!accountId) {
    accountId=await context.link.accountId(rawAccount);
    accountCache.set(rawAccount,accountId);
  }
  if (!context.accountIds.has(accountId) || tx.iso_currency_code!=='USD') return null;
  const cents=Math.round(tx.amount*100);
  assertThat(Number.isFinite(tx.amount) && Number.isSafeInteger(cents) && typeof tx.pending==='boolean' &&
    /^\d{4}-\d{2}-\d{2}$/.test(tx.date) && typeof (tx.merchant_name||tx.name)==='string',502,'The bank returned incomplete transaction details.');
  const primary=tx.personal_finance_category?.primary;
  const detail=tx.personal_finance_category?.detailed;
  const category=String(detail || primary || (Array.isArray(tx.category)?tx.category[0]:'') || 'Uncategorized').slice(0,100);
  const row={id,accountId,date:tx.date,amountCents:cents,pending:tx.pending,merchant:(tx.merchant_name||tx.name).slice(0,160),
    category:category.replaceAll('_',' '),transfer:/^TRANSFER_(IN|OUT)$/.test(primary),balanceReflected:null,
    ...(tx.pending_transaction_id ? {pendingTransactionId:await context.link.transactionId(checkedId(tx.pending_transaction_id))} : {})};
  const hint=payrollHint(row,tx.name);
  if(hint) row.payrollHint=hint;
  return row;
}

async function download(context,stream,start) {
  const accountCache=new Map();
  for (let attempt=0;attempt<3;attempt++) {
    let cursor=start;
    const updates=new Map(), removed=new Set(), replacements=new Map();
    try {
      for (let pageCount=0;pageCount<50;pageCount++) {
        const page=await stream.page(cursor);
        assertThat(typeof page.next_cursor==='string' && page.next_cursor.length<=8192 && typeof page.has_more==='boolean' &&
          Array.isArray(page.added) && Array.isArray(page.modified) && Array.isArray(page.removed),502,'The bank returned an incomplete sync page.');
        for (const raw of [...page.added,...page.modified]) {
          const id=await context.link.transactionId(checkedId(raw.transaction_id));
          const tx=await normalized(raw,context,id,accountCache);
          assertThat(!tx || tx.accountId===stream.id,502,'The bank returned activity from an unexpected account.');
          if (tx) {
            updates.set(id,tx); removed.delete(id);
            if (!tx.pending && tx.pendingTransactionId) {
              removed.add(tx.pendingTransactionId); updates.delete(tx.pendingTransactionId);
              replacements.set(tx.pendingTransactionId,id);
            }
          } else { updates.delete(id); removed.add(id); }
        }
        for (const raw of page.removed) {
          const id=await context.link.transactionId(checkedId(raw.transaction_id));
          updates.delete(id); removed.add(id);
        }
        if (!page.has_more) return {cursor:page.next_cursor,historyStatus:page.transactions_update_status || 'unknown',
          upsert:[...updates.values()],removed:[...removed],replacements};
        assertThat(page.next_cursor && page.next_cursor!==cursor,502,'The bank did not advance the transaction cursor.');
        cursor=page.next_cursor;
      }
      throw new RequestError(503,'Bank history exceeded the supported sync window; contact support.');
    } catch (err) {
      if (err.retryPagination && attempt<2) continue;
      if (err instanceof RequestError) throw err;
      throw new RequestError(err.status||502,'The bank activity refresh did not finish. The previous history is available.');
    }
  }
}

export async function syncBankFeed(env,owner,state,{source='sample',nowISO=today()}={}) {
  const context=await connection(env,owner,state,source);
  assertThat(context,409,'Choose and authorize a checking account before syncing its activity.');
  const stored=await ensure(env.DB,owner,source,context);
  if (source==='sample') return describe(await seed(env,owner,state,context,stored,nowISO),state,source,context,nowISO);
  const cursors=JSON.parse(stored.meta.cursor||'{}'), nextCursors={}, statuses=[];
  const delta={removed:[],upsert:[],replacements:new Map()};
  let streams;
  try { streams=await context.link.streams(context.accountIds); }
  catch (err) { throw new RequestError(err.status||502,'The selected bank accounts could not be verified.'); }
  for (const stream of streams) {
    const part=await download(context,stream,cursors[stream.id]);
    nextCursors[stream.id]=part.cursor;
    statuses.push(part.historyStatus);
    delta.removed.push(...part.removed);
    delta.upsert.push(...part.upsert);
    for (const [pending,posted] of part.replacements) delta.replacements.set(pending,posted);
  }
  const statusOrder=['NOT_READY','TRANSACTIONS_UPDATE_STATUS_UNKNOWN','unknown','INITIAL_UPDATE_COMPLETE','HISTORICAL_UPDATE_COMPLETE'];
  const historyStatus=statusOrder.find(status=>statuses.includes(status))||'unknown';
  const providerUpdatedAt=await context.link.lastProviderUpdate();
  const choices=[...delta.replacements].filter(([pending])=>Object.hasOwn(stored.choices,pending)).map(([pending,posted])=>[posted,stored.choices[pending]]);
  const ok=await commit(env.DB,owner,source,stored.meta,delta,{cursor:JSON.stringify(nextCursors),asOf:nowISO,historyStatus,providerUpdatedAt,choices});
  assertThat(ok,409,conflict);
  return getBankFeed(env,owner,state,{source,nowISO});
}

export async function simulateBankActivity(env,owner,state,{eventId,billId,kind,amountCents,nowISO=today()}={}) {
  assertThat(typeof eventId==='string' && /^[\w-]{1,100}$/.test(eventId) && ['pending','post','return'].includes(kind),400,'Choose a valid sample event and request identifier.');
  const source='sample',context=await connection(env,owner,state,source);
  assertThat(context,409,'Connect a sample checking account first.');
  const bill=(state.bills||[]).find(b=>b.id===billId && (!b.bankSource||b.bankSource==='sample'));
  assertThat(bill,404,'Choose a bill in this sample household.');
  const cents=amountCents??bill.amountCents;
  assertThat(Number.isSafeInteger(cents) && cents>0 && cents<=100_000_000_000,400,'Enter a positive amount in cents.');
  const accountId=bill.bankAccountId||context.checking;
  assertThat(context.accountIds.has(accountId),409,'Select the bill’s sample account first.');
  const fingerprint=JSON.stringify([billId,kind,cents]);
  for (let attempt=0;attempt<3;attempt++) {
    const stored=await seed(env,owner,state,context,await ensure(env.DB,owner,source,context),nowISO);
    const done=await sql(env.DB,'SELECT fingerprint FROM bank_sample_events WHERE '+feedWhere+' AND event_id=?',owner,source,eventId).first();
    if (done) {
      assertThat(done.fingerprint===fingerprint,409,'That event identifier has already been used for another observation.');
      return getBankFeed(env,owner,state,{source,nowISO});
    }
    const id='sample:'+eventId, prior=stored.rows.filter(tx=>tx.simulatedBillId===billId && tx.accountId===accountId);
    const tx={id,accountId,date:calendarDate(nowISO,state.profile?.timeZone),merchant:bill.bankMerchant||bill.label,
      category:'Bills',transfer:false,pending:kind==='pending',balanceReflected:true,amountCents:cents,simulatedBillId:billId,simulatedEvent:true};
    const removed=[],choices=[];
    if (kind==='post') {
      const pending=prior.filter(t=>t.pending && t.amountCents===cents);
      assertThat(pending.length<=1,409,'Multiple pending sample debits match that amount.');
      if (pending[0]) {
        tx.pendingTransactionId=pending[0].id;removed.push(pending[0].id);
        if (stored.choices[pending[0].id]) choices.push([id,stored.choices[pending[0].id]]);
      }
    }
    if (kind==='return') {
      const debits=prior.filter(t=>!t.pending && t.amountCents===cents && !prior.some(credit=>credit.reversalOf===t.id));
      assertThat(debits.length===1,409,'The sample return needs one posted debit of the same amount.');
      tx.amountCents=-cents;tx.category='Return';tx.reversalOf=debits[0].id;
    }
    const ok=await commit(env.DB,owner,source,stored.meta,{upsert:[tx],removed},
      {asOf:nowISO,event:{id:eventId,fingerprint},choices});
    if (ok) return getBankFeed(env,owner,state,{source,nowISO});
  }
  throw new RequestError(409,conflict);
}

export async function setBankMatch(env,owner,state,{source='sample',transactionId,billId,undo=false,nowISO=today()}={}) {
  const context=await connection(env,owner,state,source);
  assertThat(context,409,'Connect the selected account first.');
  const stored=await read(env.DB,owner,source);
  assertThat(stored.meta?.link_key===context.key,409,conflict);
  const feed=describe(stored,state,source,context,nowISO);
  const row=feed.matches.find(item=>item.billId===billId);
  assertThat(source==='sample' || feed.historyStatus==='HISTORICAL_UPDATE_COMPLETE',409,'Refresh bank activity before changing a match.');
  if(undo===true) {
    assertThat(row?.assignedIds?.includes(transactionId) && stored.choices[transactionId]===billId,
      409,'This match changed. Check the latest activity.');
  } else {
    if (row && stored.choices[transactionId]===billId && row.matches.some(t=>t.id===transactionId)) return feed;
    assertThat(typeof transactionId==='string' && row?.reviewIds.includes(transactionId),400,'Choose an observed transaction flagged for review on this bill.');
  }
  const ok=await commit(env.DB,owner,source,stored.meta,{},{choices:[[transactionId,undo===true?null:billId]]});
  assertThat(ok,409,conflict);
  return getBankFeed(env,owner,state,{source,nowISO});
}
