import {normalizeManualTrackerBet,type ManualTrackerBet} from "./manual";
// Limit writes to well-formed manual records. Invalid input rejects the whole
// batch; no silent truncation or partial sync.
export function validatedManualBatch(input:unknown):ManualTrackerBet[]|null{
 if(!Array.isArray(input)||input.length>100)return null;
 const rows:ManualTrackerBet[]=[],seen=new Set<string>();
 for(const raw of input){
  const b=normalizeManualTrackerBet(raw);
  if(!b||b.id.length>128||seen.has(b.id)||b.description.length>1000||b.legs.length>32||b.legMarketIds.length>32||b.legSides.length>32||b.legEntryPriceBps.length>32||b.legEntryModelProbabilityBps.length>32||b.stake>10000000||b.payout>10000000||!Number.isFinite(Date.parse(b.date+"T12:00:00Z"))||JSON.stringify(b).length>48000)return null;
  seen.add(b.id);rows.push(b);
 }
 return rows;
}
