// Browser permission belongs to this device. The signed-in account must also
// opt in on the server before receiving a push.
export function pushSupport() {
  const n=globalThis.navigator;
  if(!n || !globalThis.isSecureContext) return 'unsupported';
  const ios=/iPhone|iPad|iPod/.test(n.userAgent) ||
    (/Macintosh/.test(n.userAgent) && n.maxTouchPoints>1);
  if(ios && !n.standalone && !globalThis.matchMedia?.('(display-mode: standalone)').matches) return 'install';
  if(!n.serviceWorker?.register || !globalThis.PushManager || !globalThis.Notification) return 'unsupported';
  return Notification.permission==='denied' ? 'denied' : 'ready';
}

let registration, preparing;
async function prepare() {
  if(registration?.active) return registration;
  if(!preparing) preparing=(async()=>{
    let timer;
    try {
      const ready=async()=>{
        await navigator.serviceWorker.register('/alerts-sw.js',{scope:'/',updateViaCache:'none'});
        return navigator.serviceWorker.ready;
      };
      registration=await Promise.race([ready(),new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Notifications took too long to start. Please try again.')),12000);
      })]);
      return registration;
    } finally {
      clearTimeout(timer);
      preparing=null;
    }
  })();
  return preparing;
}

// Prepare before the enable button is tapped. This never asks for permission.
export async function currentEndpoint() {
  if(pushSupport()!=='ready') return null;
  try {
    const reg=await prepare();
    return (await reg.pushManager.getSubscription())?.endpoint || null;
  } catch { return null; }
}

export async function subscribePush(publicKey) {
  const support=pushSupport();
  if(support==='install') throw Error('Open PennyKeel from your Home Screen to turn on alerts.');
  if(support==='unsupported') throw Error('This browser does not support push notifications.');
  if(support==='denied') throw Error('Allow notifications for PennyKeel in your device settings first.');
  if(!/^[a-zA-Z0-9_-]{87}$/.test(publicKey)) throw Error('Notifications are unavailable. Try again shortly.');
  const bytes=atob(publicKey.replaceAll('-','+').replaceAll('_','/')+'=');
  const applicationServerKey=Uint8Array.from(bytes,c=>c.charCodeAt(0));
  if(applicationServerKey[0]!==4) throw Error('Notifications are unavailable. Try again shortly.');
  try {
    // Safari requires a direct user gesture. Do not wait for a network call or a
    // subscription lookup ahead of the permission request.
    if(!registration?.active && Notification.permission!=='granted' &&
      await Notification.requestPermission()!=='granted') throw Error();
    const reg=registration?.active ? registration : await prepare();
    const sub=await reg.pushManager.subscribe({applicationServerKey,userVisibleOnly:true});
    if(!sub?.endpoint) throw Error();
    return sub.endpoint;
  } catch (err) {
    if(err?.name==='InvalidStateError')
      throw Object.assign(Error('This browser has an older PennyKeel subscription. Removing it stops those notifications on this device.'),{code:'old-subscription'});
    if(Notification.permission!=='granted' || err?.name==='NotAllowedError')
      throw Error('Notifications were not allowed. Check your device settings and try again.');
    throw Error('Could not turn on notifications on this device. Please try again.');
  }
}

export async function unsubscribePush() {
  const reg=await globalThis.navigator?.serviceWorker?.getRegistration('/');
  if(!reg) return;
  const subscription=await reg.pushManager.getSubscription();
  if(subscription && !await subscription.unsubscribe() && await reg.pushManager.getSubscription())
    throw Error('Could not remove notifications on this device. Please try again.');
  if(reg.getNotifications) {
    const notices=await reg.getNotifications({tag:'pennykeel-alerts'}).catch(()=>[]);
    for(const notice of notices) notice.close();
  }
}
