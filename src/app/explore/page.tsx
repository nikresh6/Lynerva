import {Suspense} from "react";
import Link from "next/link";
import {MarketExplorer} from "@/components/market-explorer";
import {ScreenHeading} from "@/components/consumer-ui";
export default function Explore(){return <div className="space-y-5"><ScreenHeading kicker="NFL model" title="Explore forecasts" description="Search player, stat or matchup. Scores are unvalidated research estimates." action={<Link className="hm-button" href="/builder" prefetch={false}>Research builder</Link>}/><Suspense fallback={<div className="hm-panel text-sm text-muted">Preparing research filters…</div>}><MarketExplorer emptyMessage="No saved upcoming forecasts match this search."/></Suspense></div>;}
