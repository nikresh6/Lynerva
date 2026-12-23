// Conditional on active. Prior starter cohorts from scripts/qb-audit.ts through 2024.
// Unassigned mass belongs to unmodeled passers, never to an invented starter.
export type LeadShares={/** Threw 85% or more last game */full:number;/** Left early or shared last game */partial:number;/** Did not start last game */fresh:number};
/** Through v3: last game's starter whenever he was active, so it allowed for him being benched. */
const ANY_ACTIVE:LeadShares={full:.937,partial:.854,fresh:.854};
export function attemptBudget(rows:{id:string;weight:number}[],last:{id:string;share:number;fresh?:boolean}|null,lead:LeadShares=ANY_ACTIVE){
 const shares=new Map<string,number>();
 if(!last||!rows.some(r=>r.id===last.id))return shares;
 const primary=last.fresh?lead.fresh:last.share>=.85?lead.full:lead.partial;
 shares.set(last.id,primary);
 const reserves=rows.filter(r=>r.id!==last.id&&r.weight>0);
 const total=reserves.reduce((s,r)=>s+r.weight,0);
 for(const r of reserves)shares.set(r.id,(1-primary)*r.weight/total);
 return shares;
}

type Passer = { id: string; team: string; gameId: string };
/**
 * Who could throw for each team this week, with his recent share as the weight. The weekly job and the study
 * both use it, so the study measures what is actually published.
 */
export function passerPool<T>(items: readonly T[], read: (t: T) => (Passer & { isQb: boolean; events: number; weeksSinceActive: number | null; threw: boolean; ruledOut: boolean; weight: number | undefined }) | null) {
  const pool = new Map<string, { id: string; weight: number }[]>();
  for (const item of items) {
    const p = read(item);
    if (!p || !p.isQb || !p.events || (p.weeksSinceActive ?? 99) > 6 || !p.threw || p.ruledOut || !p.weight) continue;
    const key = `${p.gameId}|${p.team}`;
    pool.set(key, [...(pool.get(key) ?? []), { id: p.id, weight: p.weight }]);
  }
  return pool;
}
