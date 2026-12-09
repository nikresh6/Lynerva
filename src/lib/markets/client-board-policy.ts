import type {MarketOpportunity} from "./types";
import type {SnapshotMetadata} from "./snapshot-policy";
export function clientBoardView(data:{opportunities:MarketOpportunity[];stale?:boolean;fetchedAt:string;snapshot?:SnapshotMetadata},now:number,failed=false){
 const stale=Boolean(data.stale||failed&&data.fetchedAt||data.snapshot?.asOf&&now-Date.parse(data.snapshot.asOf)>=600000);
 // Archived captures can lack a verified kickoff. Keep them viewable, not executable.
 const opportunities=stale?data.opportunities.filter(m=>!m.isLive):data.opportunities.filter(m=>!!m.scheduledKickoffAt&&Date.parse(m.scheduledKickoffAt)>now);
 return {stale,opportunities};
}
