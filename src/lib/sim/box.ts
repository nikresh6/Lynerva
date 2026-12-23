/** Box score built from plays. */
import type { Play, Side, SimPack } from "./types";

export type QbLine = { att: number; cmp: number; yds: number; td: number; int: number; sacked: number; car: number; rush: number; rtd: number };
export type CatchLine = { tgt: number; rec: number; yds: number; td: number };
export type RunLine = { car: number; yds: number; td: number };
export type DefLine = { tkl: number; sack: number; int: number; pbu: number };
export type TeamLine = { plays: number; yards: number; pass: number; rush: number; first: number; turnovers: number; penalties: number; third: [number, number]; seconds: number; punts: number; fg: [number, number]; sacked: number; td: number };
export type SideBox = { qb: QbLine; targets: CatchLine[]; runners: RunLine[]; defenders: DefLine[]; team: TeamLine };
export type Box = [SideBox, SideBox];

export function emptyBox(pack: SimPack): Box {
  const one = (s: Side): SideBox => { const t = pack.teams[s]; return {
    qb: { att: 0, cmp: 0, yds: 0, td: 0, int: 0, sacked: 0, car: 0, rush: 0, rtd: 0 }, targets: t.targets.map(() => ({ tgt: 0, rec: 0, yds: 0, td: 0 })), runners: t.runners.map(() => ({ car: 0, yds: 0, td: 0 })),
    defenders: t.defenders.map(() => ({ tkl: 0, sack: 0, int: 0, pbu: 0 })), team: { plays: 0, yards: 0, pass: 0, rush: 0, first: 0, turnovers: 0, penalties: 0, third: [0, 0], seconds: 0, punts: 0, fg: [0, 0], sacked: 0, td: 0 } }; };
  return [one(0), one(1)];
}

export function add(box: Box, p: Play): Box {
  const o = box[p.off], d = box[p.off === 0 ? 1 : 0], t = o.team, snap = p.kind === "run" || p.kind === "pass" || p.kind === "scramble" || p.kind === "sack", td = p.td === p.off ? 1 : 0;
  if (p.before.phase === "play") t.seconds += p.seconds;
  if (p.kind === "penalty") { if (p.gain < 0) t.penalties++; else d.team.penalties++; if (p.first) t.first++; return box; }
  if (p.kind === "punt") { t.punts++; return box; }
  if (p.kind === "fg") { t.fg[1]++; if (p.result === "good") t.fg[0]++; return box; }
  if (!snap) return box;
  t.plays++; t.td += td; if (p.first || td) t.first++;
  if (p.before.down === 3) { t.third[1]++; if (p.first || td) t.third[0]++; }
  if (p.fumble || p.result === "int") t.turnovers++;
  if (p.kind === "run") { const r = o.runners[p.runner!]!; r.car++; r.yds += p.gain; r.td += td; t.rush += p.gain; t.yards += p.gain; }
  else if (p.kind === "scramble") { o.qb.car++; o.qb.rush += p.gain; o.qb.rtd += td; t.rush += p.gain; t.yards += p.gain; }
  else if (p.kind === "sack") { o.qb.sacked++; t.sacked++; t.pass += p.gain; t.yards += p.gain; if (p.def !== undefined) { d.defenders[p.def]!.sack++; d.defenders[p.def]!.tkl++; } return box; }
  else {
    const c = o.targets[p.target!]!; o.qb.att++; c.tgt++;
    if (p.result === "complete") { o.qb.cmp++; o.qb.yds += p.gain; o.qb.td += td; c.rec++; c.yds += p.gain; c.td += td; t.pass += p.gain; t.yards += p.gain; }
    else { if (p.result === "int") { o.qb.int++; if (p.def !== undefined) d.defenders[p.def]!.int++; } else if (p.def !== undefined) d.defenders[p.def]!.pbu++; return box; }
  }
  if (p.def !== undefined) d.defenders[p.def]!.tkl++;
  return box;
}
export const boxOf = (pack: SimPack, plays: Play[]) => plays.reduce(add, emptyBox(pack));
/** Called passes: throws, sacks and scrambles. */
export const dropbacks = (b: SideBox) => b.qb.att + b.qb.sacked + b.qb.car;
