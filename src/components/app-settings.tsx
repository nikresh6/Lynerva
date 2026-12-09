"use client";
import {useEffect,useState,useRef} from "react";
import {Bell,Download,RefreshCw,Smartphone} from "lucide-react";
import {DEFAULT_TOPICS,TOPICS} from "@/lib/notifications/policy";
import Link from "next/link";
type Settings={configured:boolean;signedIn:boolean;publicKey?:string|null;devices?:number;preview?:boolean;registered?:{id:string;topics:number;lastStatus:string|null;lastAttemptAt:string|null}[]};
type Status={available:boolean;marketAt?:string|null;resultsAt?:string|null;researchAt?:string|null};
type InstallEvent=Event&{prompt:()=>Promise<void>;userChoice:Promise<{outcome:string}>};
const date=(s?:string|null)=>s?new Date(s).toLocaleString():"Unavailable";
function decode(v:string){const s=atob(v.replace(/-/g,"+").replace(/_/g,"/").padEnd(Math.ceil(v.length/4)*4,"="));return Uint8Array.from(s,x=>x.charCodeAt(0));}
export function AppSettings(){
 const [settings,setSettings]=useState<Settings|null>(null),[status,setStatus]=useState<Status|null>(null),[busy,setBusy]=useState(false),[message,setMessage]=useState(""),[installed,setInstalled]=useState(false),[supported,setSupported]=useState(false),[permission,setPermission]=useState("unknown"),[device,setDevice]=useState(false),[canInstall,setCanInstall]=useState(false);
 const install=useRef<InstallEvent|null>(null);
 const [topics,setTopics]=useState(DEFAULT_TOPICS),[deviceId,setDeviceId]=useState<string|null>(null);
 const selectedDevice=settings?.registered?.find(d=>d.id===deviceId);
 async function subscriptionId(sub:PushSubscription){const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(sub.endpoint));return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,"0")).join("");}
 async function identify(){try{const reg=await navigator.serviceWorker.getRegistration("/"),sub=await reg?.pushManager.getSubscription();setDevice(Boolean(sub));setDeviceId(sub?await subscriptionId(sub):null);}catch{setDeviceId(null);}}
 async function load(){const results=await Promise.allSettled([fetch("/api/notifications",{cache:"no-store",signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():Promise.reject()),fetch("/api/app-status",{signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():Promise.reject())]);setSettings(results[0].status==="fulfilled"?results[0].value:null);setStatus(results[1].status==="fulfilled"?results[1].value:{available:false});}
 useEffect(()=>{
 const standalone=()=>setInstalled(matchMedia("(display-mode: standalone)").matches||Boolean((navigator as Navigator&{standalone?:boolean}).standalone));
 standalone();setSupported("serviceWorker" in navigator&&"PushManager" in window&&"Notification" in window);if("Notification" in window)setPermission(Notification.permission);
 const prompt=(e:Event)=>{e.preventDefault();install.current=e as InstallEvent;setCanInstall(true);};const onInstall=()=>{standalone();setInstalled(true);setCanInstall(false);};
 window.addEventListener("beforeinstallprompt",prompt);window.addEventListener("appinstalled",onInstall);
 void load();if("serviceWorker" in navigator)void identify();
 return()=>{window.removeEventListener("beforeinstallprompt",prompt);window.removeEventListener("appinstalled",onInstall);};
 },[]);
 useEffect(()=>{if(selectedDevice)setTopics(selectedDevice.topics);},[selectedDevice?.id,selectedDevice?.topics]);
 async function enable(){
 if(!settings?.publicKey||busy||!topics)return;setBusy(true);setMessage("");
 let created:PushSubscription|null=null;
 try{
  // Permission must be requested directly from the user's click.
  const result=await Notification.requestPermission();setPermission(result);if(result!=="granted")throw Error("Notification permission was not granted.");
  const reg=await navigator.serviceWorker.getRegistration("/");if(!reg?.active)throw Error("App is not ready yet. Reopen this page and try again.");
  let sub=await reg.pushManager.getSubscription();
  if(!sub){sub=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:decode(settings.publicKey)});created=sub;}
  const json=sub.toJSON(),response=await fetch("/api/notifications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({endpoint:sub.endpoint,p256dh:json.keys?.p256dh,auth:json.keys?.auth,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,topics}),signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw Error((await response.json().catch(()=>({}))).error??"Could not save preferences.");
  setDevice(true);setDeviceId(await subscriptionId(sub));setMessage("Research update preferences saved.");await load();
 }catch(e){if(created)await created.unsubscribe().catch(()=>undefined);setMessage(e instanceof Error?e.message:"Unable to enable notifications.");}
 finally{setBusy(false);}
 }
 async function disable(all=false){
 setBusy(true);setMessage("");
 try{if(!all&&!deviceId)throw Error("No registered device.");const response=await fetch("/api/notifications"+(all?"":"?device="+deviceId),{method:"DELETE",signal:AbortSignal.timeout(5000)});if(!response.ok)throw Error("Unable to disable account notifications.");const reg=await navigator.serviceWorker.getRegistration("/");const sub=await reg?.pushManager.getSubscription();await sub?.unsubscribe().catch(()=>undefined);setDevice(false);setDeviceId(null);setMessage(all?"All account research notifications disabled.":"This device has been disabled.");await load();}
 catch(e){setMessage(e instanceof Error?e.message:"Unable to disable notifications.");}finally{setBusy(false);}
 }
 async function installApp(){const e=install.current;if(!e)return;try{await e.prompt();const result=await e.userChoice;if(result.outcome==="accepted")setInstalled(true);}catch{setMessage("Use your browser menu to install the app.");}finally{install.current=null;setCanInstall(false);}}
 return <div className="mx-auto max-w-3xl space-y-5"><header><Link href="/updates" prefetch={false} className="text-xs font-semibold text-accent">Research update inbox</Link><p className="hm-kicker mt-4">Huddlemark workspace</p><h1 className="mt-2 text-3xl font-semibold tracking-tight">App and notifications</h1><p className="mt-2 text-sm text-muted">Install the research dashboard and choose how you receive updates.</p></header>
 <section className="rounded-2xl border bg-surface p-5 sm:p-6"><div className="flex items-center gap-3"><Smartphone className="size-6 text-accent"/><h2 className="text-lg font-semibold">Home Screen app</h2></div><p className="mt-3 text-sm text-muted">{installed?"Running as an installed app.":"Install Huddlemark without an app store. On iPhone or iPad, open in Safari, tap Share, choose Add to Home Screen, then open the new icon."}</p>{canInstall&&!installed?<button onClick={()=>void installApp()} className="mt-4 inline-flex items-center gap-2 rounded-lg border bg-background px-4 py-3 text-sm"><Download size={16}/>Install Huddlemark</button>:<p className="mt-3 text-xs text-muted">Desktop and Android: use the browser's Install app or Add to Home Screen option when supported.</p>}<p className="mt-3 text-xs text-muted">Offline mode never presents old prices as current. An internet connection is required for research and accounts.</p></section>
 <section className="rounded-2xl border bg-surface p-5 sm:p-6"><div className="flex items-center gap-3"><Bell className="size-5 text-accent"/><h2 className="text-lg font-semibold">Your update preferences</h2></div><p className="mt-3 text-sm text-muted">Optional, at most one delivery attempt per device per 24 hours, between 9 AM and 8 PM in the timezone captured when enabling. Choose research updates. No automatic orders, picks, odds or urgent wagering alerts.</p>
 <div className="mt-4 divide-y">{([{key:"pregame",title:"Pregame briefing",description:"Recent saved research for an upcoming slate."},{key:"results",title:"Postgame results",description:"Newly recorded scorecard outcomes."},{key:"digest",title:"Model research",description:"Published context and evaluation reports."},{key:"status",title:"Research status",description:"Delayed or unavailable reports."}] as const).map(t=><label key={t.key} className="flex min-h-16 items-center justify-between gap-4 py-3"><span><span className="block font-semibold text-sm">{t.title}</span><span className="block mt-1 text-xs text-muted">{t.description}</span></span><input type="checkbox" className="size-5 shrink-0 accent-[var(--accent)]" checked={Boolean(topics&TOPICS[t.key])} onChange={e=>setTopics(v=>e.target.checked?v|TOPICS[t.key]:v&~TOPICS[t.key])}/></label>)}</div>
 <p className="mt-3 text-xs text-muted">{!settings?"Preferences unavailable.":settings.preview?"Notification setup is disabled in the read-only preview.":!settings.signedIn?"Sign in to manage devices.":!settings.configured?"Push service is not configured yet.":!supported?"This browser does not support web push. On iOS 16.4+ open the installed Home Screen app.":permission==="denied"?"Permission blocked in browser or device settings.":(settings.devices??0)+" registered account device(s). "+(device?"This browser has a push subscription.":"This browser is not subscribed.")}</p>
 <div className="mt-4 flex flex-wrap gap-3">{settings&&!settings.preview&&!settings.signedIn?<a href="/sign-in" className="rounded-lg border px-4 py-3 text-sm">Sign in</a>:null}<button disabled={busy||!topics||!settings?.configured||!settings.signedIn||!supported||permission==="denied"} onClick={()=>void enable()} className="rounded-lg border bg-background px-4 py-3 text-sm disabled:opacity-50">Save preferences / enable</button>{selectedDevice?<button disabled={busy} onClick={()=>void disable(false)} className="hm-button disabled:opacity-50">Disable this device</button>:null}{settings?.signedIn&&settings.devices?<button disabled={busy} onClick={()=>{if(window.confirm("Disable research notifications on all account devices?"))void disable(true);}} className="hm-button disabled:opacity-50">Disable all devices</button>:null}</div><p role="status" className="mt-3 text-xs text-muted">{message}</p>{selectedDevice?<p className="mt-2 text-xs text-muted">Last delivery attempt: {date(selectedDevice.lastAttemptAt)} · {selectedDevice.lastStatus??"None"}. Provider acceptance does not prove device receipt.</p>:null}</section>
 <section className="rounded-2xl border bg-surface p-5 sm:p-6"><div className="flex items-center justify-between gap-3"><h2 className="text-lg font-semibold">Saved research status</h2><button onClick={()=>void load()} aria-label="Refresh saved status" className="rounded-lg border p-2"><RefreshCw size={16}/></button></div><div className="mt-4 space-y-3 text-sm">{[["Market snapshot",status?.marketAt],["Results publication",status?.resultsAt],["Context research report",status?.researchAt]].map(([label,at])=><div key={label} className="flex flex-wrap justify-between gap-2 border-b pb-2"><span className="text-muted">{label}</span><span>{status?.available?date(at):"Unavailable"}</span></div>)}</div><p className="mt-3 text-xs text-muted">These are stored publication times, not a claim of current quotes. Refreshing this page does not start collection.</p></section></div>;
}
