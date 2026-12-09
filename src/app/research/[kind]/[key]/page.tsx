import type {Metadata} from "next";
import Link from "next/link";
import {notFound} from "next/navigation";
import {getPublicReport} from "@/lib/research/public-data";
import {reportRef,reportTitle} from "@/lib/research/public-report";
import {ReportControls} from "@/components/report-controls";
type Props={params:Promise<{kind:string;key:string}>};
export const dynamic="force-dynamic";
export async function generateMetadata({params}:Props):Promise<Metadata>{const {kind,key}=await params;const ref=reportRef(kind,key);return ref?{title:reportTitle(ref)+" | Huddlemark",description:"Saved public forecast audit. Research only; no private account data.",openGraph:{title:reportTitle(ref)+" | Huddlemark",description:"Review published forecast evidence and validation limits.",type:"website"}}:{title:"Research report unavailable",robots:{index:false,follow:false}};}
export default async function Page({params}:Props){
 const {kind,key}=await params,ref=reportRef(kind,key);if(!ref)notFound();
 const report=await getPublicReport(ref).catch(()=>null);
 if(!report)return <div className="mx-auto max-w-2xl rounded-2xl border bg-surface p-6"><h1 className="text-xl font-semibold">Saved report unavailable</h1><p className="mt-3 text-sm text-muted">This observation has not been published or the archive cannot be read. No new collection has been started.</p><Link href="/research" className="mt-4 inline-block text-sm text-accent">Return to archive</Link></div>;
 return <article className="mx-auto max-w-4xl space-y-5"><Link href="/research" prefetch={false} className="text-sm text-muted">Public archive /</Link><header className="rounded-3xl border bg-surface p-6 sm:p-9"><p className="eyebrow">Huddlemark / published research</p><h1 className="mt-3 text-3xl font-semibold tracking-tight sm:text-4xl">{report.title}</h1><p className="mt-3 text-sm leading-6 text-muted">{report.summary}</p><p className="mt-2 text-xs text-muted">Publication: {report.publishedAt.slice(0,16).replace("T"," ")} UTC. {kind==="week"?"Weekly link shows latest saved audit; downloaded cards carry their own timestamp.":"Dated archive observation."}</p><ReportControls report={report} preview={process.env.HUDDLEMARK_READ_ONLY_PREVIEW==="true"}/></header>
 <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">{report.metrics.map(m=><section key={m.label} className="rounded-2xl border bg-surface p-4"><p className="text-xs text-muted">{m.label}</p><p className="mt-2 text-2xl font-semibold tabular">{m.value}</p></section>)}</div>
 <div className="grid gap-4 md:grid-cols-2">{report.sections.map(s=><section key={s.title} className="rounded-2xl border bg-surface p-5"><h2 className="font-semibold">{s.title}</h2><div className="mt-3 divide-y">{s.lines.map(line=><p key={line} className="py-2 text-sm text-muted">{line}</p>)}</div></section>)}</div><section className="rounded-2xl border bg-surface p-5"><h2 className="font-semibold">Interpretation and limitations</h2>{report.notes.map(n=><p key={n} className="mt-2 text-sm leading-6 text-muted">{n}</p>)}</section></article>;
}
