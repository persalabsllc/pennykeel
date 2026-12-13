// Notifications only. No financial data, credentials or cached pages.
self.addEventListener('push',event=>{
  event.waitUntil(self.registration.showNotification('PennyKeel',{
    body:'You have an update. Sign in to review your alerts.',
    icon:'/icon-192.png',
    tag:'pennykeel-alerts',
  }));
});

self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil(openAlerts());
});

async function openAlerts() {
  const target=new URL('/#alerts',self.location.origin);
  const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
  for(const client of windows) {
    const url=new URL(client.url);
    if(url.origin!==target.origin || !['/','/index.html'].includes(url.pathname)) continue;
    try {
      await client.focus();
      await client.navigate(target.href);
      return;
    } catch { /* The window may have closed during launch. */ }
  }
  await self.clients.openWindow(target.href);
}
