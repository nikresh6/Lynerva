import {Suspense} from "react";
import Link from "next/link";
import {MarketExplorer} from "@/components/market-explorer";
export default function Picks(){return <div className="space-y-4"><header className="flex flex-wrap items-center justify-between gap-3"><div><h1 className="text-2xl font-semibold tracking-tight">NFL Picks</h1><p className="mt-1 text-xs text-muted">Model scores, market prices and saved forecasts.</p></div><Link href="/intelligence" prefetch={false} className="rounded-lg border bg-surface px-3 py-2 text-xs font-semibold">Model intelligence</Link></header><Suspense fallback={<p className="text-sm text-muted">Loading saved board…</p>}><MarketExplorer emptyMessage="No forecasts match these filters."/></Suspense></div>;}
