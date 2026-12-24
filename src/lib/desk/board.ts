/** Puts Huddlemark's stored forecasts next to live prices. Pure: the job supplies both. */
import type { PlayerForecast, WeekForecasts } from "@/lib/independent/publish";
import type { Pmf } from "@/lib/independent/pmf";
import { nameKey } from "./contracts";
import { alone, gradeSide } from "./grade";
import type { Contract, DeskBoard, DeskMarket, PlayerStat, Rung } from "./types";
import { farApart, MAX_OUTSIDE_AGE_MS, MIX_STAT, MIX_VERSION, mixMean, moveTo, OURS, rangeOf, type MixPart, type MixSummary, type MixWeek } from "./mix";
import { roomKey, unclearRegulars } from "./unclear";
import { addDistributions, bestSide, boundChance, chanceAtLeast } from "./value";

/** Joint score chances for one game, from the published projected score. [home, away, chance]. */
export type GameMass = { gameId: string; homeWin: number; homeScore: number; awayScore: number; generatedAt: string; model: string; mass: [number, number, number][] };

const COUNTING: Record<Exclude<PlayerStat, "anyTd">, string> = {
  passingYards: "passingYards", passingTds: "passingTds", interceptions: "interceptions",
  rushingYards: "rushingYards", receivingYards: "receivingYards", receptions: "receptions",
};
const RULED_OUT = /^(out|doubtful|ir|suspended)/i;

export function playerDistribution(f: PlayerForecast, stat: PlayerStat): { d: Pmf; mean: number; range: [number, number] | null } | null {
  const find = (id: string) => f.stats.find((s) => s.stat === id);
  if (stat !== "anyTd") {
    const s = find(COUNTING[stat]);
    return s ? { d: s.pmf, mean: s.mean, range: s.range80 ?? s.interval80 } : null;
  }
  const parts = [find("rushingTds"), find("receivingTds")].filter((s) => s !== undefined);
  if (!parts.length) return null;
  const d = parts.map((s) => s.pmf as Pmf).reduce(addDistributions);
  return { d, mean: parts.reduce((a, s) => a + s.mean, 0), range: null };
}

function gameChance(g: GameMass, c: Contract): number | null {
  const isHome = c.team === c.home;
  if (c.stat === "winner") return boundChance(isHome ? g.homeWin : 1 - g.homeWin);
  const hit = (h: number, a: number) => c.stat === "total" ? h + a >= c.line!
    : c.stat === "teamTotal" ? (isHome ? h : a) >= c.line! : (isHome ? h - a : a - h) >= c.line!;
  return boundChance(g.mass.reduce((sum, [h, a, w]) => sum + (hit(h, a) ? w : 0), 0));
}

function mixFor(mix: { week: MixWeek; summary: MixSummary } | null | undefined, f: PlayerForecast, stat: PlayerStat, ours: number, at: string, now: Date) {
  const weights = mix?.summary.stats.find((s) => s.stat === MIX_STAT[stat])?.weights, saved = mix?.week.players[f.playerId];
  if (!mix || !weights || !saved || mix.week.week !== mix.summary.week) return null;
  const said: Omit<MixPart, "weight">[] = [{ source: OURS, value: ours, at }];
  for (const [source, when] of Object.entries(saved.at)) { const v = saved.said[MIX_STAT[stat]]?.[source]; if (v !== undefined && now.getTime() - Date.parse(when) <= MAX_OUTSIDE_AGE_MS) said.push({ source: source as MixPart["source"], value: v, at: when }); }
  return mixMean(weights, said);
}

const round = (v: number, d = 4) => Math.round(v * 10 ** d) / 10 ** d;

export function buildBoard(o: {
  contracts: readonly Contract[]; players: WeekForecasts | null; games: readonly GameMass[];
  season: number; week: number; now: Date; gaps: string[]; skipped: Record<string, number>;
  /** Outside projections and the learned weights. Without them a market uses our forecast alone. */
  mix?: { week: MixWeek; summary: MixSummary } | null;
}): DeskBoard {
  const byName = new Map<string, PlayerForecast[]>();
  for (const p of o.players?.players ?? []) {
    const k = `${p.gameId}|${p.team}|${nameKey(p.name)}`;
    byName.set(k, [...(byName.get(k) ?? []), p]);
  }
  const mass = new Map(o.games.map((g) => [g.gameId, g]));
  const unclear = unclearRegulars(o.contracts, o.players?.players ?? []);
  const markets = new Map<string, DeskMarket>();
  const missed: Record<string, number> = { ...o.skipped };
  const miss = (reason: string) => { missed[reason] = (missed[reason] ?? 0) + 1; };

  for (const c of o.contracts) {
    let chance: number | null = null, base: Omit<DeskMarket, "rungs"> | null = null;
    const shared = { stat: c.stat, gameId: c.gameId, kickoff: c.kickoff, home: c.home, away: c.away, team: c.team };
    if (c.player) {
      const found = byName.get(`${c.gameId}|${c.team}|${nameKey(c.player)}`) ?? [];
      if (found.length !== 1) { miss(found.length ? "Two players share this name" : "No Huddlemark forecast for this player yet"); continue; }
      const f = found[0]!;
      if (f.report && RULED_OUT.test(f.report)) { miss("Player is out or doubtful"); continue; }
      const dist = playerDistribution(f, c.stat as PlayerStat);
      if (!dist) { miss("No Huddlemark forecast for this statistic"); continue; }
      const mixed = mixFor(o.mix, f, c.stat as PlayerStat, dist.mean, o.players!.generatedAt, o.now);
      const d = mixed ? moveTo(dist.d, mixed.mean, c.stat as PlayerStat) : dist.d;
      chance = chanceAtLeast(d, c.line!);
      base = { ...shared, id: `${c.gameId}:${f.playerId}:${c.stat}`, playerId: f.playerId, name: f.name, position: f.position,
        mean: round(mixed?.mean ?? dist.mean, 1), range: mixed && dist.range ? rangeOf(d) : dist.range, activeChance: f.activeChance, report: f.report, forecastModel: mixed ? MIX_VERSION : o.players!.model, forecastAt: o.players!.generatedAt };
      const regular = unclear.get(roomKey(c.gameId, c.team, f.position));
      if (regular) base.unclear = regular;
      if (mixed) base.mix = { ours: round(dist.mean, 2), parts: mixed.parts.map((p) => ({ ...p, value: round(p.value, 2), weight: round(p.weight) })), ...(farApart(dist.mean, mixed.mean) ? { apart: true as const } : {}) };
    } else {
      const g = mass.get(c.gameId);
      if (!g) { miss("No projected score for this game yet"); continue; }
      chance = gameChance(g, c);
      const isHome = c.team === c.home;
      const mean = c.stat === "total" ? g.homeScore + g.awayScore : c.stat === "teamTotal" ? (isHome ? g.homeScore : g.awayScore)
        : c.stat === "spread" ? (isHome ? g.homeScore - g.awayScore : g.awayScore - g.homeScore) : null;
      base = { ...shared, id: `${c.gameId}:${c.team ?? "game"}:${c.stat}`, playerId: null, name: c.team ?? `${c.away} at ${c.home}`, position: null,
        mean: mean === null ? null : round(mean, 1), range: null, activeChance: null, report: null, forecastModel: g.model, forecastAt: g.generatedAt };
    }
    if (chance === null || !base) continue;
    const q = { yesBid: c.yesBid, yesAsk: c.yesAsk, noBid: c.noBid, noAsk: c.noAsk, yesSize: c.yesSize, noSize: c.noSize };
    const best = bestSide(chance, q);
    const rung: Rung = { ticker: c.ticker, line: c.line, volume: c.volume, ...q, chance: round(chance),
      best: best && { ...best, price: round(best.price), chance: round(best.chance), edge: round(best.edge), roi: round(best.roi),
        grade: base.unclear || base.mix?.apart || alone(base) ? null : gradeSide({ chance: best.chance, price: best.price, activeChance: base.activeChance, quote: q }) } };
    const m = markets.get(base.id) ?? { ...base, rungs: [] };
    m.rungs.push(rung);
    markets.set(base.id, m);
  }
  const list = [...markets.values()];
  for (const m of list) m.rungs.sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
  return {
    season: o.season, week: o.week, pricedAt: o.now.toISOString(), gaps: o.gaps, playerForecasts: list.some((m) => m.playerId !== null),
    markets: list.sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.id.localeCompare(b.id)),
    unmatched: Object.entries(missed).map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count),
  };
}
