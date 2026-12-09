"use client";
import { useEffect,useState } from "react";
import dynamic from "next/dynamic";
import type { MarketOpportunity } from "@/lib/markets/types";
import { resultsPickKey } from "@/lib/model/results-pick-key";
const Detail = dynamic(() => import("./market-detail").then(m=>m.BetLabDetail),{ssr:false,loading:()=> <p role="status" className="fixed bottom-8 right-4 z-[80] rounded-xl border bg-surface p-4 text-sm">Loading research details…</p>});
export function BetLab({market,onClose,archived=false,snapshotAt}:{market:MarketOpportunity;onClose:()=>void;archived?:boolean;snapshotAt?:string}) {
  const [detail,setDetail]=useState<MarketOpportunity|null>(null);
  const [error,setError]=useState(false);
  const key=resultsPickKey({platform:market.platform,platformMarketId:market.platformMarketId,platformOutcomeId:market.platformOutcomeId,side:market.recommendedSide});
  const quoteAt=market.updatedAt,modelAt=market.modelObservation?.capturedAt;
  useEffect(()=>{
    const controller=new AbortController();
    setDetail(null);setError(false);
    if(!modelAt&&!snapshotAt){setError(true);return;}
    const params=new URLSearchParams({key,quoteAt,...(modelAt?{modelAt}:{}),...(snapshotAt?{snapshotAt}:{}),...(archived?{archive:"1"}:{})});
    const timeout=window.setTimeout(()=>{if(!controller.signal.aborted){setError(true);controller.abort();}},5000);
    fetch("/api/markets/detail?"+params,{signal:controller.signal}).then(async r=>{
      if(!r.ok) throw Error("detail unavailable");
      const body=await r.json() as {market:MarketOpportunity};
      if(!controller.signal.aborted) setDetail(body.market);
    }).catch(()=>{if(!controller.signal.aborted)setError(true);}).finally(()=>window.clearTimeout(timeout));
    return ()=>{window.clearTimeout(timeout);controller.abort();};
  },[key,quoteAt,modelAt,archived,snapshotAt]);
  useEffect(()=>{const listener=(event:KeyboardEvent)=>{if(event.key==="Escape")onClose();};window.addEventListener("keydown",listener);return()=>window.removeEventListener("keydown",listener);},[onClose]);
  if(detail && detail.updatedAt===quoteAt && detail.modelObservation?.capturedAt===modelAt && detail.platformMarketId===market.platformMarketId && detail.recommendedSide===market.recommendedSide) return <Detail market={detail} archived={archived||!modelAt} onClose={onClose}/>;
  return <div role="dialog" aria-modal="true" aria-label="Research details" className="fixed inset-0 z-[70] grid place-items-center bg-[var(--overlay)] p-4"><section className="w-full max-w-sm rounded-2xl border bg-surface p-5"><h2 className="font-semibold">{error?"Saved observation unavailable":"Loading research details"}</h2><p className="mt-2 text-sm text-muted" role="status">{error?"The observation changed or expired. Return to the board for the latest saved research.":"Reading the matching saved model and historical evidence."}</p><button type="button" onClick={onClose} className="mt-4 w-full rounded-lg border px-4 py-2 text-sm">Close</button></section></div>;
}
