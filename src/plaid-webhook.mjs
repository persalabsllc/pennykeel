import {RequestError,assertThat,digest} from './store.mjs';
import {pilotCredentialIssue} from './pilot-provider.mjs';

// Verification only authenticates Plaid. The caller must still match itemId to
// an active, opted-in household and deduplicate before processing the event.
const badSignature='Bank notification could not be verified.';
const unavailable='Bank notifications are temporarily unavailable.';
const check=ok=>assertThat(ok,401,badSignature);
const text=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
const bodyLimit=32*1024;
const cache=new WeakMap();

async function post(env,path,body) {
  assertThat(!pilotCredentialIssue(env),503,unavailable);
  try {
    const response=await (env.PLAID_PRODUCTION_FETCH??fetch)('https://production.plaid.com'+path,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(4500),
      headers:{'Content-Type':'application/json','Plaid-Version':'2020-09-14',
        'PLAID-CLIENT-ID':env.PLAID_PRODUCTION_CLIENT_ID.trim(),'PLAID-SECRET':env.PLAID_PRODUCTION_SECRET.trim()},
      body:JSON.stringify(body)
    });
    if(response.ok) {
      const data=await response.json();
      if(data && !data.error_code) return data;
    }
  } catch { /* Never propagate Plaid response bodies, URLs or credentials. */ }
  throw new RequestError(503,unavailable);
}

// The URL comes from the configured deployment, never from a browser field.
export async function registerHook(env,access,url) {
  assertThat(typeof access?.accessToken==='string' && /^access-production-[a-zA-Z0-9_-]+$/.test(access.accessToken) &&
    typeof access.itemId==='string' && access.itemId.length>0,409,'Reconnect your bank to enable alerts.');
  if(url!=='') {
    let target;
    try { target=new URL(url); } catch { /* Fail closed below. */ }
    assertThat(target?.protocol==='https:' && target.origin===env.PENNYKEEL_LIVE_ORIGIN && target.href===url &&
      !target.username && !target.password && !target.search && !target.hash,400,'Invalid bank notification address.');
  }
  // Plaid requires JSON null to clear the webhook and reports an empty URL.
  const {item}=await post(env,'/item/webhook/update',{access_token:access.accessToken,webhook:url||null});
  assertThat(item?.item_id===access.itemId && (item.webhook===url || (url==='' && item.webhook===null)),502,unavailable);
}

async function verificationKey(env,kid) {
  // One short-lived key per transport. A change of kid always fetches a new
  // key from the fixed Plaid host, never from a URL embedded in the token.
  assertThat(!pilotCredentialIssue(env),503,unavailable);
  const transport=env.PLAID_PRODUCTION_FETCH??fetch;
  const last=cache.get(transport);
  if(last?.kid===kid && last.until>Date.now()) return last.key;
  const {key:jwk}=await post(env,'/webhook_verification_key/get',{key_id:kid});
  check(jwk?.kid===kid && jwk.alg==='ES256' && jwk.kty==='EC' && jwk.crv==='P-256' &&
    jwk.use==='sig' && jwk.expired_at===null && !('d' in jwk));
  const key=await crypto.subtle.importKey('jwk',jwk,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  cache.set(transport,{kid,key,until:Date.now()+60000});
  return key;
}

function decode(segment) {
  check(/^[A-Za-z0-9_-]+$/.test(segment));
  const binary=atob(segment.replaceAll('-','+').replaceAll('_','/'));
  return Uint8Array.from(binary,c=>c.charCodeAt(0));
}

async function rawBody(request) {
  const tooLarge='Bank notification is too large.';
  assertThat(Number(request.headers.get('content-length')||0)<=bodyLimit,413,tooLarge);
  check(request.body);
  const reader=request.body.getReader(), bytes=new Uint8Array(bodyLimit);
  let size=0;
  try {
    while(true) {
      const {value,done}=await reader.read();
      if(done) return bytes.subarray(0,size);
      if(size+value.byteLength>bodyLimit) {
        reader.cancel().catch(()=>{});
        throw new RequestError(413,tooLarge);
      }
      bytes.set(value,size);
      size+=value.byteLength;
    }
  } finally { reader.releaseLock(); }
}

export async function verifiedHook(env,request) {
  try {
    const token=request.headers.get('Plaid-Verification');
    check(request.method==='POST' && token && token.length<=4096);
    const parts=token.split('.');
    check(parts.length===3);
    const [header,payload,signature]=parts;
    const h=JSON.parse(decoder.decode(decode(header)));
    check(h?.alg==='ES256' && (h.typ===undefined||h.typ==='JWT') &&
      h.crit===undefined && h.b64===undefined && typeof h.kid==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(h.kid));
    const sig=decode(signature);
    check(sig.length===64);
    const bytes=await rawBody(request);
    const signed=header+'.'+payload;
    const key=await verificationKey(env,h.kid);
    check(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,text.encode(signed)));
    const claims=JSON.parse(decoder.decode(decode(payload)));
    const now=Math.floor(Date.now()/1000);
    check(Number.isSafeInteger(claims?.iat) && claims.iat>=now-300 && claims.iat<=now+30 &&
      (claims.exp===undefined || (Number.isSafeInteger(claims.exp) && now<claims.exp)) &&
      (claims.nbf===undefined || (Number.isSafeInteger(claims.nbf) && claims.nbf<=now)));
    const expected=claims.request_body_sha256;
    check(typeof expected==='string' && /^[a-f0-9]{64}$/i.test(expected));
    // Hash the exact bytes, including whitespace. Compare all 32 bytes.
    const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
    let difference=0;
    for(let i=0;i<32;i++) difference|=hash[i]^parseInt(expected.slice(i*2,i*2+2),16);
    check(!difference);
    const body=JSON.parse(decoder.decode(bytes));
    check(body?.environment==='production');
    const kind=body.webhook_type==='TRANSACTIONS' && body.webhook_code==='SYNC_UPDATES_AVAILABLE' ? 'sync' :
      body.webhook_type==='ITEM' && body.webhook_code==='ERROR' ? 'error' : null;
    if(!kind) return null;
    check(typeof body.item_id==='string' && body.item_id.length<=512 && body.item_id.trim().length>0);
    // Sync bodies can be identical for distinct updates. Include the signed
    // issuance time but exclude the non-deterministic ECDSA signature.
    return {itemId:body.item_id,id:await digest(signed),kind};
  } catch(error) {
    if(error instanceof RequestError) throw error;
    throw new RequestError(401,badSignature);
  }
}
