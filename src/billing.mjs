import { memberDb, limitRequests, isSampleAccount } from './store.mjs';

const encoder = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);
const stripeId = (id, prefix) => typeof id === 'string' && new RegExp('^'+prefix+'_[A-Za-z0-9]+$').test(id);
const active = (row, at=now()) => !!row && ['active','trialing'].includes(row.status) && row.access_until > at;
const json = (value,status=200) => Response.json(value, {status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const configured = env => /^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_SECRET_KEY || '') &&
  stripeId(env.STRIPE_TEST_PRICE_ID,'price') && /^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_WEBHOOK_SECRET || '');
export const paidAccessRequired = env => env.REQUIRE_TEST_SUBSCRIPTION === '1';
async function disposable(db,id) {
  const member=await db.prepare('SELECT email FROM members WHERE id=?').bind(id).first();
  return isSampleAccount(member?.email);
}
export async function canUseFinance(env, userId) {
  if (!paidAccessRequired(env)) return true;
  // The disposable walkthrough cannot enroll with a bank or use checkout.
  if (await disposable(memberDb(env),userId)) return true;
  if (!configured(env)) return false;
  return active(await memberDb(env).prepare('SELECT status,access_until FROM billing_members WHERE member_id=?').bind(userId).first());
}
async function stripe(env, fetcher, path, params, key) {
  const headers = {Authorization:'Bearer '+env.STRIPE_TEST_SECRET_KEY, 'Stripe-Version':'2024-06-20'};
  if (key) headers['Idempotency-Key']=key;
  const options = {method:params?'POST':'GET',headers,redirect:'error',signal:AbortSignal.timeout(10000)};
  if(params) {headers['Content-Type']='application/x-www-form-urlencoded';options.body=new URLSearchParams(params).toString();}
  const resp=await fetcher('https://api.stripe.com/v1/'+path,options);
  if(!resp.ok) throw Error('Stripe test-mode request failed');
  return resp.json();
}
function checkoutOrigin(request,env) {
  const origin = new URL(env.BILLING_APP_ORIGIN || request.url);
  if(origin.protocol!=='https:' && !(origin.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname))) {
    throw Error('Configure HTTPS billing origin');
  }
  return origin.origin;
}
function hostedURL(value,host) {
  if(typeof value!=='string') throw Error('Missing hosted URL');
  const u = new URL(value);
  if(u.origin!=='https://'+host) throw Error('Invalid hosted URL');
  return u.href;
}
async function getCustomer(db, env, memberId, fetcher) {
  await db.prepare('INSERT OR IGNORE INTO billing_members(member_id) VALUES(?)').bind(memberId).run();
  const existing=await db.prepare('SELECT customer_id FROM billing_members WHERE member_id=?').bind(memberId).first();
  if(existing.customer_id) return existing.customer_id;
  const c=await stripe(env,fetcher,'customers',{},'daybook-customer-'+memberId);
  if(c.livemode!==false || !stripeId(c.id,'cus')) throw Error('Invalid test customer');
  await db.prepare('UPDATE billing_members SET customer_id=? WHERE member_id=? AND customer_id IS NULL').bind(c.id,memberId).run();
  return (await db.prepare('SELECT customer_id FROM billing_members WHERE member_id=?').bind(memberId).first()).customer_id;
}

async function latestSubscription(env,fetcher,customer) {
  const query=new URLSearchParams({customer,price:env.STRIPE_TEST_PRICE_ID,status:'all',limit:'100'});
  const response=await stripe(env,fetcher,'subscriptions?'+query);
  if(!Array.isArray(response.data) || response.has_more) throw Error('Test subscription reconciliation requires review');
  const plans=response.data.filter(s=>s.livemode===false && s.customer===customer &&
    s.items?.data?.some(item=>item.price?.id===env.STRIPE_TEST_PRICE_ID));
  const ordered=plans.sort((a,b)=>b.created-a.created);
  const selected=ordered.find(s=>['active','trialing'].includes(s.status) && s.current_period_end>now()) || ordered[0];
  return {status:selected?.status || 'pending',until:Number.isSafeInteger(selected?.current_period_end)?selected.current_period_end:0};
}

export async function handleBilling(request,env,memberId,fetcher=fetch) {
  const path=new URL(request.url).pathname;
  const db=memberDb(env);
  if(await disposable(db,memberId)) {
    if(request.method==='GET' && path==='/api/billing/status')
      return json({configured:false,required:false,eligible:true,status:'demo',hasCustomer:false,testMode:true});
    return json({error:'Temporary demos cannot open billing.'},403);
  }
  if(request.method==='GET' && path==='/api/billing/status'){
    const row=configured(env)?await db.prepare('SELECT customer_id,status,access_until FROM billing_members WHERE member_id=?').bind(memberId).first():null;
    return json({configured:configured(env),required:paidAccessRequired(env),eligible:!paidAccessRequired(env)||active(row),
      status:['active','trialing'].includes(row?.status) && !active(row)?'expired':
        row?.status || (configured(env)?'pending':paidAccessRequired(env)?'unavailable':'free'),
      hasCustomer:!!row?.customer_id,testMode:true});
  }
  if(request.method!=='POST' || !['/api/billing/checkout','/api/billing/portal'].includes(path)) return json({error:'Billing route unavailable.'},404);
  if(!configured(env)) return json({error:'Configure Stripe test billing before using checkout.'},503);
  await limitRequests(db,'billing/'+memberId,3600,40);
  try {
    const origin=checkoutOrigin(request,env);
    if(path==='/api/billing/portal') {
      const row=await db.prepare('SELECT customer_id FROM billing_members WHERE member_id=?').bind(memberId).first();
      if(!row?.customer_id) return json({error:'Start a test subscription first.'},409);
      const p=await stripe(env,fetcher,'billing_portal/sessions',{customer:row.customer_id,return_url:origin+'/'});
      return json({url:hostedURL(p.url,'billing.stripe.com')});
    }
    const customer=await getCustomer(db,env,memberId,fetcher);
    const plan=await latestSubscription(env,fetcher,customer);
    if(['active','trialing','past_due','unpaid','incomplete','paused'].includes(plan.status))
      return json({error:'Manage the existing test subscription in the customer portal.'},409);
    // One test checkout per household during the session lifetime, including concurrent retries.
    const at=now();
    await db.prepare('UPDATE billing_members SET checkout_key=?,checkout_until=? WHERE member_id=? AND checkout_until<=?')
      .bind(crypto.randomUUID(),at+3600,memberId,at).run();
    const row=await db.prepare('SELECT checkout_key,checkout_until FROM billing_members WHERE member_id=?').bind(memberId).first();
    const session=await stripe(env,fetcher,'checkout/sessions',{mode:'subscription',customer,
      'line_items[0][price]':env.STRIPE_TEST_PRICE_ID,'line_items[0][quantity]':'1',
      success_url:origin+'/?billing=returned',cancel_url:origin+'/?billing=canceled',expires_at:String(row.checkout_until)},
      'daybook-checkout-'+row.checkout_key);
    if(session.livemode!==false || !session.id?.startsWith('cs_test_')) throw Error('Test sessions only');
    return json({url:hostedURL(session.url,'checkout.stripe.com')});
  } catch { return json({error:'Stripe test billing is temporarily unavailable. Check the test configuration before retrying.'},503); }
}

async function signedEvent(request,env,at) {
  const parts=(request.headers.get('stripe-signature') || '').split(',').map(s=>s.trim().split('='));
  const timestamp=parts.find(([k])=>k==='t')?.[1];
  if(!/^\d{10}$/.test(timestamp || '') || Math.abs(Number(timestamp)-at)>300) return null;
  const signatures=parts.filter(([k,v])=>k==='v1' && /^[a-f0-9]{64}$/i.test(v)).slice(0,8).map(([,v])=>Uint8Array.from(v.match(/../g), n=>parseInt(n,16)));
  if(!signatures.length || !request.body) return null;
  const reader=request.body.getReader(), chunks=[];
  let size=0;
  for(;;) {
    const {done,value}=await reader.read();
    if(done) break;
    size+=value.byteLength;
    if(size>1024*1024){ await reader.cancel();return null; }
    chunks.push(value);
  }
  const prefix=encoder.encode(timestamp+'.');
  const message=new Uint8Array(prefix.length+size); message.set(prefix); let offset=prefix.length;
  for(const part of chunks){message.set(part,offset);offset+=part.length;}
  const key=await crypto.subtle.importKey('raw',encoder.encode(env.STRIPE_TEST_WEBHOOK_SECRET),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  const match=await Promise.all(signatures.map(s=>crypto.subtle.verify('HMAC',key,s,message)));
  if(!match.some(Boolean)) return null;
  try{return JSON.parse(new TextDecoder().decode(message.subarray(prefix.length)));}catch{return null;}
}

const watchedEvents = new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted',
  'customer.subscription.paused','customer.subscription.resumed','checkout.session.completed']);
export async function handleBillingWebhook(request,env,fetcher=fetch) {
  if(request.method!=='POST') return json({error:'Use POST.'},405);
  if(!configured(env))return json({error:'Test billing unavailable.'},503);
  const event=await signedEvent(request,env,now());
  if(!event || event.livemode!==false || !stripeId(event.id,'evt')) return json({error:'Invalid test event.'},400);
  if(!watchedEvents.has(event.type))return json({received:true});
  const customer=event.data?.object?.customer;
  if(!stripeId(customer,'cus')) return json({received:true});
  const db=memberDb(env);
  if(await db.prepare('SELECT event_id FROM billing_events WHERE event_id=?').bind(event.id).first())return json({received:true});
  const row=await db.prepare('SELECT member_id,revision FROM billing_members WHERE customer_id=?').bind(customer).first();
  if(!row) return json({received:true});
  try {
    // Re-read Stripe's current state. Event arrival order and metadata never decide which tenant gets access.
    const plan=await latestSubscription(env,fetcher,customer);
    const results=await db.batch([
      db.prepare('UPDATE billing_members SET status=?,access_until=?,revision=revision+1 WHERE member_id=? AND revision=?')
        .bind(plan.status,plan.until,row.member_id,row.revision),
      db.prepare('INSERT OR IGNORE INTO billing_events(event_id,received_at) SELECT ?,? WHERE changes()=1').bind(event.id,now())
    ]);
    if(!results[0].meta.changes) return json({error:'Concurrent reconciliation. Retry event.'},503);
    return json({received:true});
  } catch {return json({error:'Could not reconcile test subscription. Retry event.'},503);}
}
