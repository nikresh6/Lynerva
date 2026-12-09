import type {MarketOpportunity} from "./types";
export function researchReference(market:MarketOpportunity){
 const m=market.canonical,at=market.modelObservation?.capturedAt,prob=market.recommendedProbabilityBps;
 return ["Huddlemark | saved research reference","Contract: "+market.marketTitle,"Platform / contract ID: "+market.platform+" / "+market.platformMarketId,"Subject: "+(m?.subject??"Unknown"),"Stat: "+(m?.family??"Unknown")+(m?.threshold==null?"":" / "+m.threshold),"Observed model side: "+(market.recommendedSide??"Unavailable"),"Model estimate: "+(prob==null?"Unavailable":(prob/100).toFixed(1)+"%"),"Model captured: "+(at??"Unavailable"),"Quote observation time: "+(Number.isFinite(Date.parse(market.updatedAt))?market.updatedAt:"Unavailable"),"Saved research, not a current executable price or an order."].join("\n");
}
