/* Network-only PWA. No authenticated pages, quotes, or private data cached. */
self.addEventListener("install",event=>event.waitUntil(self.skipWaiting()));
self.addEventListener("activate",event=>event.waitUntil(self.clients.claim()));
self.addEventListener("fetch",event=>{
 const request=event.request,url=new URL(request.url);
 if(request.mode!=="navigate"||request.method!=="GET"||url.origin!==self.location.origin)return;
 event.respondWith(fetch(request).catch(()=>new Response('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Huddlemark offline</title><body style="font:16px system-ui;background:#0b0e12;color:#f4f6f8;padding:32px"><h1>Huddlemark</h1><p>You are offline. Current research and account data are unavailable.</p><a style="color:#f59e0b" href="/">Try again</a></body></html>',{headers:{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store"}})));
});
const updates={
 pregame:{title:"Pregame research updated",body:"A recent saved research briefing is available.",path:"/"},
 results:{title:"New results recorded",body:"Review the published scorecard and forecast accuracy.",path:"/results"},
 digest:{title:"Research report available",body:"Review saved model and context research.",path:"/intelligence"},
 status:{title:"Research status",body:"A saved report is delayed or unavailable.",path:"/updates"}
};
self.addEventListener("push",event=>{
 let data={};try{data=event.data?.json()??{};}catch{}
 const kind=Object.prototype.hasOwnProperty.call(updates,data.kind)?data.kind:"status",item=updates[kind];
 event.waitUntil(self.registration.showNotification("Huddlemark · "+item.title,{body:item.body,icon:"/pwa-icon/192",tag:"huddlemark-"+kind,renotify:false,data:{path:item.path}}));
});
self.addEventListener("notificationclick",event=>{
 event.notification.close();
 const allowed=["/","/results","/intelligence","/updates"],path=allowed.includes(event.notification.data?.path)?event.notification.data.path:"/updates";
 const target=new URL(path,self.location.origin).href;
 event.waitUntil((async()=>{const windows=await self.clients.matchAll({type:"window",includeUncontrolled:true});for(const client of windows)if(client.url===target){await client.focus();return;}await self.clients.openWindow(target);})());
});
