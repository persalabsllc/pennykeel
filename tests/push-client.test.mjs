import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

const asset=file=>readFile(new URL('../public/'+file,import.meta.url));
const key=Buffer.alloc(65,251);
key[0]=4;
const publicKey=key.toString('base64url');
async function fixture(t) {
  const events=[];
  let subscription=null;
  const registration={active:true,
    pushManager:{
      getSubscription:async()=>subscription,
      subscribe:async options=>{
        events.push('subscribe');
        assert.equal(options.userVisibleOnly,true);
        assert.deepEqual(Buffer.from(options.applicationServerKey),key);
        return subscription={endpoint:'https://example.test/device',unsubscribe:async()=>{
          events.push('unsubscribe');
          subscription=null;
          return true;
        }};
      },
    },
    getNotifications:async({tag})=>tag==='pennykeel-alerts' ? [{close:()=>events.push('close')}] : [],
  };
  const nav={userAgent:'Example browser',serviceWorker:{
    register:async(path,options)=>{
      events.push('register');
      assert.equal(path,'/alerts-sw.js');
      assert.equal(options.scope,'/');
      return registration;
    },
    getRegistration:async()=>registration,
    ready:Promise.resolve(registration),
  }};
  const notification={permission:'default',requestPermission:async()=>{
    events.push('request');
    return notification.permission='granted';
  }};
  for(const [prop,value] of Object.entries({navigator:nav,Notification:notification,isSecureContext:true,PushManager:class {}})) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,prop);
    Object.defineProperty(globalThis,prop,{value,configurable:true});
    t.after(()=>previous?Object.defineProperty(globalThis,prop,previous):delete globalThis[prop]);
  }
  const client=await import('../public/push-client.mjs?'+crypto.randomUUID());
  return {events,nav,notification,registration,...client};
}

test('Apple browsers show install instructions until launched as a Home Screen app',async t=>{
  const {events,nav,notification,pushSupport,currentEndpoint,subscribePush}=await fixture(t);
  nav.userAgent='iPhone';
  assert.equal(pushSupport(),'install');
  assert.equal(await currentEndpoint(),null);
  await assert.rejects(subscribePush(publicKey),/Home Screen/);
  nav.userAgent='Macintosh';
  nav.maxTouchPoints=5;
  assert.equal(pushSupport(),'install');
  nav.standalone=true;
  assert.equal(pushSupport(),'ready');
  notification.permission='denied';
  assert.equal(pushSupport(),'denied');
  await assert.rejects(subscribePush(publicKey),/settings/);
  delete nav.serviceWorker;
  assert.equal(pushSupport(),'unsupported');
  assert.deepEqual(events,[]);
});

test('preparing alerts is silent, opt-in subscribes during the tap and opt-out retires the endpoint',async t=>{
  const {events,currentEndpoint,subscribePush,unsubscribePush}=await fixture(t);
  assert.deepEqual(await Promise.all([currentEndpoint(),currentEndpoint()]),[null,null]);
  assert.deepEqual(events,['register']);
  const promise=subscribePush(publicKey);
  assert.deepEqual(events,['register','subscribe']);
  assert.equal(await promise,'https://example.test/device');
  assert.equal(await currentEndpoint(),'https://example.test/device');
  await unsubscribePush();
  assert.equal(await currentEndpoint(),null);
  assert.deepEqual(events,['register','subscribe','unsubscribe','close']);
});

test('a prior subscription can be explicitly removed before a new opt-in',async t=>{
  const {events,registration,subscribePush,unsubscribePush,currentEndpoint}=await fixture(t);
  await currentEndpoint();
  await subscribePush(publicKey);
  const subscribe=registration.pushManager.subscribe;
  registration.pushManager.subscribe=async()=>{throw new DOMException('Key mismatch','InvalidStateError');};
  await assert.rejects(subscribePush(publicKey),{code:'old-subscription'});
  assert.equal(events.includes('unsubscribe'),false);
  await unsubscribePush();
  registration.pushManager.subscribe=subscribe;
  assert.equal(await subscribePush(publicKey),'https://example.test/device');
  assert.deepEqual(events,['register','subscribe','unsubscribe','close','subscribe']);
});

test('before registration, permission is requested immediately and a refusal creates no subscription',async t=>{
  const {events,notification,subscribePush}=await fixture(t);
  await assert.rejects(subscribePush('invalid'),/unavailable/);
  assert.deepEqual(events,[]);
  notification.requestPermission=async()=>{events.push('request');return 'denied';};
  const promise=subscribePush(publicKey);
  assert.deepEqual(events,['request']);
  await assert.rejects(promise,/not allowed/);
  assert.deepEqual(events,['request']);
});

test('the notification worker ignores all content and opens only the PennyKeel alert center',async()=>{
  const origin='https://planner.example';
  const handlers={},notices=[],events=[],windows=[];
  const self={
    location:{origin},
    addEventListener:(key,handler)=>{handlers[key]=handler;},
    registration:{showNotification:async(title,options)=>notices.push({title,...options})},
    clients:{matchAll:async()=>windows,openWindow:async url=>events.push(url)},
  };
  runInNewContext((await asset('alerts-sw.js')).toString(),{self,URL});
  assert.deepEqual(Object.keys(handlers).sort(),['notificationclick','push']);
  async function fire(type) {
    let end;
    handlers[type]({
      data:{text:()=>'$5,000 private',json:()=>({url:'https://wrong.example/'})},
      notification:{close:()=>events.push('close')},waitUntil:promise=>{end=promise;},
    });
    assert.ok(end);
    await end;
  }
  await fire('push');
  assert.equal(notices.length,1);
  assert.doesNotMatch(JSON.stringify(notices),/private|wrong|\$/);
  assert.equal(notices[0].title,'PennyKeel');
  assert.equal(notices[0].tag,'pennykeel-alerts');
  await fire('notificationclick');
  windows.push({url:origin+'/#bills',focus:async()=>events.push('focus'),navigate:async url=>events.push(url)});
  await fire('notificationclick');
  assert.deepEqual(events,['close',origin+'/#alerts','close','focus',origin+'/#alerts']);
});

test('standalone app manifest and Apple touch icon ship correctly sized local PNG files',async()=>{
  const manifest=JSON.parse(await asset('manifest.webmanifest'));
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.start_url,'/');
  assert.equal(manifest.scope,'/');
  for(const size of [180,192,512]) {
    const name='icon-'+size+'.png';
    const png=await asset(name);
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16),size);
    assert.equal(png.readUInt32BE(20),size);
    if(size!==180) assert.ok(manifest.icons.some(icon=>icon.src==='/'+name && icon.sizes===size+'x'+size));
  }
});
