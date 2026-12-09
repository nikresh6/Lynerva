import type {Metadata} from "next";
import Link from "next/link";
import {listPublicReports} from "@/lib/research/public-data";
import {reportPath} from "@/lib/research/public-report";
export const metadata:Metadata={title:"Public research archive",description:"Saved NFL forecast evaluations and published model research reports."};
export const dynamic="force-dynamic";
export default async function Page(){
 let reports:Awaited<ReturnType<typeof listPublicReports>>=[];let unavailable=false;try{reports=await listPublicReports();}catch{unavailable=true;}
 return <div className="mx-auto max-w-5xl space-y-6"><header className="rounded-3xl border bg-surface p-6 sm:p-9"><p className="eyebrow">Public research archive</p><h1 className="mt-2 text-3xl font-semibold tracking-tight sm:text-4xl">Evidence, not hindsight.</h1><p className="mt-3 max-w-xl text-sm leading-6 text-muted">Review saved scorecard audits, including missed forecasts and recovered records, and prospective evaluations of the experimental context model. No account is needed. These reports never refresh the upstream market feed.</p><Link href="/saved" prefetch={false} className="mt-4 inline-block rounded-lg border px-4 py-2 text-sm">My private saved reports</Link></header>
 {unavailable?<p className="rounded-xl border p-4 text-sm text-muted">The archive is temporarily unavailable.</p>:!reports.length?<p className="rounded-xl border p-4 text-sm text-muted">No saved public reports have been published yet.</p>:<div className="grid gap-4 md:grid-cols-2">{(["week","context"] as const).map(kind=><section key={kind} className="rounded-2xl border bg-surface p-5"><h2 className="text-lg font-semibold">{kind==="week"?"Weekly scorecard history":"Dated context reports"}</h2><div className="mt-4 divide-y">{reports.filter(r=>r.kind===kind).map(ref=><Link key={ref.key} href={reportPath(ref)} prefetch={false} className="flex justify-between gap-3 py-3 text-sm hover:text-accent"><span>{ref.title}</span><span className="text-muted">View report</span></Link>)}{!reports.some(r=>r.kind===kind)?<p className="py-3 text-sm text-muted">Not yet published.</p>:null}</div></section>)}</div>}</div>;
}
