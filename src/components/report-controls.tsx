"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";
import {Bookmark,Copy,Download,Share2} from "lucide-react";
import {useSession} from "@/lib/auth-client";
import {setResearchBookmark} from "@/app/saved/actions";
import {reportPath,type PublicReport,type ReportRef} from "@/lib/research/public-report";
const button="inline-flex items-center justify-center gap-2 rounded-lg border bg-background min-h-11 px-3 py-2.5 text-xs font-medium disabled:opacity-50";
function reportUrl(ref:ReportRef){return new URL(reportPath(ref),"https://huddlemark.vercel.app").href;}
export function ReportControls({report,preview=false}:{report:PublicReport;preview?:boolean}){
 return preview?<PublicReportControls report={report}/>:<AuthenticatedReportControls report={report}/>;
}
function AuthenticatedReportControls({report}:{report:PublicReport}){const {data,isPending}=useSession();return <PublicReportControls report={report} userId={data?.user.id} accountPending={isPending} allowSave/>;}
function PublicReportControls({report,userId,accountPending=false,allowSave=false}:{report:PublicReport;userId?:string;accountPending?:boolean;allowSave?:boolean}){
 const [message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 async function copy(){try{await navigator.clipboard.writeText(reportUrl(report.ref));setMessage("Public report link copied.");}catch{setMessage(reportUrl(report.ref));}}
 async function share(){if(!navigator.share){await copy();return;}try{await navigator.share({title:report.title,text:"Saved Huddlemark research report",url:reportUrl(report.ref)});}catch(e){if(!(e instanceof DOMException&&e.name==="AbortError"))await copy();}}
 async function save(){const id=userId;if(!id){setMessage("Sign in to save privately.");return;}setBusy(true);try{const result=await setResearchBookmark(report.ref.kind,report.ref.key,true,id);setMessage(result.message);}catch{setMessage("Unable to save report.");}finally{setBusy(false);}}
 async function download(){
  try{
   const canvas=document.createElement("canvas");canvas.width=1200;canvas.height=760;
   const ctx=canvas.getContext("2d");if(!ctx)throw Error();
   ctx.fillStyle="#0b0e12";ctx.fillRect(0,0,1200,760);ctx.fillStyle="#2458d2";ctx.fillRect(60,60,6,74);
   ctx.font="bold 26px system-ui";ctx.fillStyle="#86acff";ctx.fillText("HUDDLEMARK  /  RESEARCH",85,94);
   ctx.font="bold 50px system-ui";ctx.fillStyle="#f4f7fa";ctx.fillText(report.title,60,177,1080);
   ctx.font="22px system-ui";ctx.fillStyle="#a1aab5";ctx.fillText("Published "+report.publishedAt.slice(0,16).replace("T"," ")+" UTC",60,220);
   for(let i=0;i<report.metrics.length;i++){const m=report.metrics[i]!,x=60+i%2*550,y=255+Math.floor(i/2)*145;ctx.fillStyle="#171c23";ctx.fillRect(x,y,530,125);ctx.fillStyle="#a1aab5";ctx.font="22px system-ui";ctx.fillText(m.label,x+24,y+35,485);ctx.fillStyle="#f4f7fa";ctx.font="bold 44px system-ui";ctx.fillText(m.value,x+24,y+91,485);}
   ctx.fillStyle="#a1aab5";ctx.font="21px system-ui";ctx.fillText(report.ref.kind==="week"?"Selected sample. Recovered records separate from frozen forecasts.":"Shadow model only. Production model unchanged.",60,593,1080);ctx.fillText("Research only. Actual execution and profitability are not established.",60,628,1080);
   ctx.fillStyle="#86acff";ctx.font="20px system-ui";ctx.fillText(reportUrl(report.ref),60,690,1080);
   const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,"image/png"));if(!blob)throw Error();
   const url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="huddlemark-"+report.ref.kind+"-"+report.ref.key+".png";a.click();window.setTimeout(()=>URL.revokeObjectURL(url),5000);setMessage("Research card generated.");
  }catch{setMessage("Unable to create card on this device.");}
 }
 return <div className="mt-5"><div className="flex flex-wrap gap-2"><button className={button} onClick={()=>void share()}><Share2 size={15}/>Share report</button><button className={button} onClick={()=>void copy()}><Copy size={15}/>Copy link</button><button className={button} onClick={()=>void download()}><Download size={15}/>Download card</button>{allowSave&&!accountPending&&userId?<button className={button} disabled={busy} onClick={()=>void save()}><Bookmark size={15}/>Save privately</button>:allowSave&&!accountPending?<a className={button} href="/sign-in"><Bookmark size={15}/>Sign in to save</a>:null}</div><p className="mt-2 break-all text-xs text-muted" role="status">{message}</p></div>;
}
export function RemoveBookmark({refValue,userId}:{refValue:ReportRef;userId:string}){
 const router=useRouter(),[busy,setBusy]=useState(false),[error,setError]=useState("");
 async function remove(){setBusy(true);try{const result=await setResearchBookmark(refValue.kind,refValue.key,false,userId);if(result.ok)router.refresh();else setError(result.message);}catch{setError("Unable to remove.");}finally{setBusy(false);}}
 return <div className="text-right"><button className={button} disabled={busy} onClick={()=>void remove()}>Remove</button>{error?<p role="status" className="mt-1 text-xs text-muted">{error}</p>:null}</div>;
}
