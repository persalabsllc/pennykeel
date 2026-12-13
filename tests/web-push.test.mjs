import test from 'node:test';
import assert from 'node:assert/strict';
import {makePushKeys,preparePush,sendPush,validEndpoint} from '../src/web-push.mjs';
import {openIdentity,sealIdentity} from '../src/identity-crypto.mjs';

const site='https://planner.example';
const token='example-token_123456789012345';
const apple='https://web.push.apple.com/'+token;
const firefox='https://updates.push.services.mozilla.com/wpush/v2/'+token+'=';
const chrome='https://fcm.googleapis.com/fcm/send/instance:'+token;
const modernChrome='https://fcm.googleapis.com/wp/'+token;
const decode=s=>Buffer.from(s,'base64url');
const asJson=s=>JSON.parse(decode(s).toString());

test('empty Web Push uses the subscribed P-256 public key and a verifiable, provider-specific JWT',async()=>{
  const keys=await makePushKeys();
  assert.notEqual(keys.publicKey,(await makePushKeys()).publicKey);
  const bytes=decode(keys.publicKey);
  assert.equal(bytes.length,65);
  assert.equal(bytes[0],4);
  const publicKey=await crypto.subtle.importKey('raw',bytes,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
  for(const endpoint of [apple,firefox,chrome,modernChrome]) {
    assert.ok(validEndpoint(endpoint));
    let request;
    const result=await sendPush(keys,endpoint,site,async(url,options)=>{
      request=new Request(url,options);
      return new Response(null,{status:201});
    });
    assert.equal(result,'accepted');
    assert.equal(request.url,endpoint);
    assert.equal(request.method,'POST');
    assert.equal(request.body,null);
    assert.equal(request.redirect,'error');
    assert.equal(request.credentials,'omit');
    assert.deepEqual([...request.headers.keys()].sort(),['authorization','ttl','urgency']);
    assert.ok(Number(request.headers.get('ttl'))>0);
    const [,jwt,k]=/^vapid t=([\w.-]+), k=([\w-]+)$/.exec(request.headers.get('authorization'));
    assert.equal(k,keys.publicKey);
    const [header,claims,signature]=jwt.split('.');
    assert.deepEqual(asJson(header),{typ:'JWT',alg:'ES256'});
    const {exp}=asJson(claims), now=Math.floor(Date.now()/1000);
    assert.deepEqual(asJson(claims),{aud:new URL(endpoint).origin,exp,sub:site});
    assert.ok(exp>now+3600 && exp<=now+86400);
    assert.equal(decode(signature).length,64);
    assert.ok(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},publicKey,
      decode(signature),Buffer.from(header+'.'+claims)));
  }
});

test('encrypted saved keys retain a valid Apple token across sends and renew it before expiry',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.parse('2027-04-22T12:00:00Z')});
  const keys=await makePushKeys();
  const env={PENNYKEEL_IDENTITY_KEY:Buffer.alloc(32,4).toString('base64url')};
  assert.equal(await preparePush(keys,apple,site),true);
  const jwt=keys.tokens[new URL(apple).origin].jwt;
  const box=await sealIdentity(env,'member','example',keys);
  const restored=await openIdentity(env,'member','example',box);
  const calls=[];
  const dispatch=()=>sendPush(restored,apple,site,async(url,options)=>{
    calls.push(options.headers.Authorization);
    return new Response(null,{status:201});
  });
  t.mock.timers.tick(30*60000);
  assert.equal(await dispatch(),'accepted');
  assert.equal(calls[0],'vapid t='+jwt+', k='+keys.publicKey);
  t.mock.timers.tick(12*3600000);
  assert.equal(await dispatch(),'accepted');
  assert.notEqual(calls[0],calls[1]);
});

test('only exact production service URLs and an HTTPS site origin permit a send',async()=>{
  const keys=await makePushKeys();
  let called=0;
  const fetcher=()=>{called++;return new Response(null,{status:201});};
  for(const value of [null,undefined,1,{},'http://web.push.apple.com/'+token,
    'https://web.push.apple.com.example.net/'+token,'https://web.push.apple.com:443/'+token,
    'https://web.push.apple.com@example.net/'+token,'https://web.push.apple.com/../'+token,
    'https://example.net/'+token,'https://updates.push.services.mozilla.com/'+token,
    'https://fcm.googleapis.com/other/'+token,'https://web.push.apple.com/short',
    chrome+'\n',apple+'?query',apple+'#hash',apple+'%2F',apple+'/',apple+'a'.repeat(2048)]) {
    assert.equal(validEndpoint(value),false);
    assert.equal(await sendPush(keys,value,site,fetcher),'failed');
  }
  for(const value of [null,'http://planner.example',site+'/account',site+'?query','https://user@planner.example'])
    assert.equal(await sendPush(keys,apple,value,fetcher),'failed');
  assert.equal(await sendPush({...keys,privateKey:{}},apple,site,fetcher),'failed');
  assert.equal(called,0);
});

test('expired endpoints are distinct from temporary errors and provider acceptance',async()=>{
  const keys=await makePushKeys();
  for(const [status,expected] of [[201,'accepted'],[202,'accepted'],[301,'failed'],[403,'failed'],
      [404,'gone'],[410,'gone'],[429,'failed'],[500,'failed']]) {
    const result=await sendPush(keys,apple,site,async()=>new Response(null,{status}));
    assert.equal(result,expected);
  }
  const result=await sendPush(keys,apple,site,async url=>{throw Error('network error '+url);});
  assert.equal(result,'failed');
});
