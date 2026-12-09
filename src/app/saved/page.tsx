import type {Metadata} from "next";
import {headers} from "next/headers";
import {redirect} from "next/navigation";
import Link from "next/link";
import {sql} from "drizzle-orm";
import {getDb} from "@/db";
import {getAuth} from "@/lib/auth";
import {reportRef,reportTitle,reportPath,type ReportRef} from "@/lib/research/public-report";
import {RemoveBookmark} from "@/components/report-controls";
export const metadata:Metadata={title:"Private saved research",robots:{index:false,follow:false}};
export const dynamic="force-dynamic";
export default async function Page(){
 const session=await getAuth().api.getSession({headers:await headers()});if(!session?.user)redirect("/sign-in");
 const id=session.user.id;
 let items:ReportRef[]=[];let unavailable=false;
 try{const rows=await getDb().execute(sql`SELECT kind,report_key FROM research_bookmarks WHERE user_id=${id} ORDER BY saved_at DESC LIMIT 100`);items=rows.flatMap(row=>{const ref=reportRef(String(row.kind),String(row.report_key));return ref?[ref]:[];});}catch{unavailable=true;}
 return <div className="mx-auto max-w-3xl space-y-4"><header className="rounded-2xl border bg-surface p-6"><p className="eyebrow">Private workspace</p><h1 className="mt-2 text-2xl font-semibold">Saved research</h1><p className="mt-2 text-sm text-muted">Only you can see your bookmarks. Sharing a public report never shares this list, your account, or tracker records.</p><Link href="/research" className="mt-4 inline-block text-sm text-accent">Browse public archive</Link></header>{unavailable?<p className="text-sm text-muted">Saved reports are unavailable.</p>:items.length?<section className="divide-y rounded-2xl border bg-surface p-4">{items.map(ref=><div key={ref.kind+ref.key} className="flex items-center justify-between gap-4 py-3"><Link href={reportPath(ref)} prefetch={false} className="text-sm font-medium hover:text-accent">{reportTitle(ref)}</Link><RemoveBookmark refValue={ref} userId={id}/></div>)}</section>:<p className="rounded-2xl border bg-surface p-5 text-sm text-muted">No saved reports yet.</p>}</div>;
}
