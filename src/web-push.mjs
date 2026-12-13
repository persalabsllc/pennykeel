// RFC 8292 VAPID. Only publicKey is sent to the client. Keep the signing
// key and its short-lived tokens inside the member's encrypted workspace.
const algorithm={name:'ECDSA',namedCurve:'P-256'};
const encoder=new TextEncoder();
function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
const segment=value=>encode(encoder.encode(JSON.stringify(value)));

export async function makePushKeys() {
  const pair=await crypto.subtle.generateKey(algorithm,true,['sign','verify']);
  const raw=await crypto.subtle.exportKey('raw',pair.publicKey);
  return {publicKey:encode(new Uint8Array(raw)),privateKey:await crypto.subtle.exportKey('jwk',pair.privateKey)};
}

// An endpoint is a sensitive capability provided by a client. Match the whole
// string before URL normalization, including an exact host and a single token.
export function validEndpoint(value) {
  if(typeof value!=='string' || value.length>2048) return false;
  const split=value.lastIndexOf('/')+1;
  const base=value.slice(0,split), token=value.slice(split);
  if(base==='https://fcm.googleapis.com/fcm/send/' || base==='https://fcm.googleapis.com/wp/')
    return token.length>=16 && /^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?$/.test(token);
  return (base==='https://web.push.apple.com/' || base==='https://updates.push.services.mozilla.com/wpush/v2/') &&
    /^[A-Za-z0-9_-]{16,}={0,2}$/.test(token);
}

// Persist the result with a delivery reservation so serverless invocations can
// reuse the same authorization for each service, including Apple Web Push.
export async function preparePush(keys,endpoint,origin) {
  try {
    if(!validEndpoint(endpoint) || !/^[A-Za-z0-9_-]{87}$/.test(keys.publicKey)) return false;
    const subject=new URL(origin);
    if(subject.protocol!=='https:' || subject.origin!==origin) return false;
    const aud=new URL(endpoint).origin, now=Math.floor(Date.now()/1000);
    const cached=keys.tokens?.[aud];
    if(cached?.sub===origin && cached.exp>now+300 && cached.exp<=now+43200) return true;
    const key=await crypto.subtle.importKey('jwk',keys.privateKey,algorithm,false,['sign']);
    const claims={aud,exp:now+43200,sub:origin};
    const input=segment({typ:'JWT',alg:'ES256'})+'.'+segment(claims);
    const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encoder.encode(input));
    keys.tokens??={};
    keys.tokens[aud]={...claims,jwt:input+'.'+encode(new Uint8Array(signature))};
    return true;
  } catch {
    return false;
  }
}

// RFC 8030. Empty push only. The service worker supplies the same generic
// message for every alert. Acceptance does not establish delivery to a phone.
export async function sendPush(keys,endpoint,origin,fetcher=fetch) {
  if(!await preparePush(keys,endpoint,origin)) return 'failed';
  try {
    const {jwt}=keys.tokens[new URL(endpoint).origin];
    const response=await fetcher(endpoint,{
      method:'POST',redirect:'error',credentials:'omit',signal:AbortSignal.timeout(5000),
      headers:{TTL:'900',Urgency:'normal',Authorization:'vapid t='+jwt+', k='+keys.publicKey}
    });
    response.body?.cancel().catch(()=>{});
    if(response.status===404 || response.status===410) return 'gone';
    return response.ok?'accepted':'failed';
  } catch {
    // Network exceptions can contain the entire endpoint. Never propagate it.
    return 'failed';
  }
}
