/* Network-only PWA. No authenticated pages, quotes, or private data cached. */
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("fetch",event=>{
 const request=event.request,url=new URL(request.url);
 if(request.mode!=="navigate"||request.method!=="GET"||url.origin!==self.location.origin)return;
 event.respondWith(fetch(request).catch(()=>new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Huddlemark offline</title><body style="font:16px system-ui;background:#0b0e12;color:#f4f6f8;padding:32px"><h1>Huddlemark</h1><p>You are offline. Current research and account data are unavailable.</p><a style="color:#f59e0b" href="/">Try again</a></body></html>',{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}})));
});
self.addEventListener("push",event=>{
 let data={};try{data=event.data?.json()??{};}catch{}
 const status=data.kind==="status";
 event.waitUntil(self.registration.showNotification(status?"Huddlemark research status":"Huddlemark research digest",{body:status?"The saved research report is unavailable or delayed.":"A saved research report is available to review.",icon:"/pwa-icon/192",tag:status?"huddlemark-status":"huddlemark-digest",renotify:false,data:{path:status?"/app-settings":"/sources"}}));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const path=event.notification.data?.path==="/sources"?"/sources":"/app-settings";
 const target=new URL(path,self.location.origin).href;
 event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});for(const client of windows)if(client.url===target){await client.focus();return;}await self.clients.openWindow(target);})());
});
