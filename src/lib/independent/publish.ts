/**
 * Builds the published week of independent forecasts from the local history and the frozen parameters.
 * Runs in the weekly job only. Pages read the stored artifact and never call this.
 */
import { availability, statusOnly, type AvailabilityTable } from "./availability";
import type { LeagueRates } from "./components";
import { evaluatedPosition, established, FAMILIES } from "./fit";
import { buildSnapshots, type Snapshot } from "./features";
import {
  BASELINES, baselineMean, baselinePmf, distributions, parts, posOf, vacatedFor,
  type BaselineName, type BaselineParams, type Forecast, type PositionLeague, type Spec,
} from "./forecast";
import { LINES } from "./evaluate";
import { leagueMeans } from "./league";
import { atLeast, centralInterval, mean, mixture, point, quantile, shortestInterval, trim, type Pmf } from "./pmf";
import { FAMILY_STATS, weekIndex, type Counting, type Family, type PlayerGame, type TeamGame } from "./types";

export const MODEL_VERSION = "independent-v1";
export const PROTOCOL_VERSION = "independent-protocol-v1";
export const ATTRIBUTION = "Data: nflverse, CC-BY-4.0";
export const LINEAGE = [
  "nflverse-player-stats", "nflverse-team-stats", "nflverse-schedules", "nflverse-weekly-rosters", "nflverse-injuries", "nflverse-players", "nflverse-pbp",
];

export type ModelName = BaselineName | "I1" | "I2" | "I3";
export type Frozen = {
  model: string; protocol: string; fittedOn: string; createdAt: string;
  specs: Record<string, Spec>; baselines: BaselineParams; positionLeague: PositionLeague; availability: AvailabilityTable;
  published: Record<Counting, ModelName>; availabilityPromoted: boolean;
};

export const MODEL_LABEL: Record<ModelName, string> = {
  seasonAverage: "Season average", lastThree: "Last three games", recency: "Recency weighted", recencyPrior: "Recency weighted with prior",
  recencyPriorOpponent: "Recency weighted with prior and opponent", I1: "Opportunity model", I2: "Opportunity model with opponent", I3: "Opportunity model with absences",
};

export type StatForecast = {
  stat: Counting; model: ModelName; mean: number; median: number; q10: number; q90: number; interval80: [number, number];
  /** Shortest range holding at least 80% of the probability. What pages show as the 80% range. Absent before 2026-12-21. */
  range80?: [number, number];
  lines: { line: number; atLeast: number }[]; pmf: { offset: number; p: number[] };
};
export type PlayerForecast = {
  playerId: string; name: string; position: string; team: string; opponent: string; home: boolean; gameId: string; kickoff: string;
  families: Family[]; activeChance: number; report: string | null; practice: string | null; priorGames: number;
  /** Conditional on playing. */
  stats: StatForecast[];
};
export type NoProjection = { playerId: string; name: string; position: string; team: string; reason: string };
export type WeekForecasts = {
  model: string; protocol: string; parametersFittedOn: string; parameterVersion: string; generatedAt: string; attribution: string;
  season: number; week: number; dataThroughWeek: number; firstKickoff: string; injuryReportAvailable: boolean;
  players: PlayerForecast[]; noProjection: NoProjection[];
};

const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** Compact distribution: tails under 1e-5 trimmed, five decimals. Enough for any whole-number threshold. */
export function compact(d: Pmf, places = 5) {
  const t = trim(d, 10 ** -places);
  return { offset: t.offset, p: t.p.map((x) => r(x, places)) };
}

export function summarizeStat(stat: Counting, model: ModelName, d: Pmf): StatForecast {
  return {
    stat, model, mean: r(mean(d), 2), median: quantile(d, 0.5), q10: quantile(d, 0.1), q90: quantile(d, 0.9), interval80: centralInterval(d, 0.8), range80: shortestInterval(d, 0.8),
    lines: LINES[stat].map((line) => ({ line, atLeast: r(atLeast(d, line), 4) })), pmf: compact(d),
  };
}

/** Conditional distributions for one snapshot under the frozen choice of model per statistic. */
export function forecastFor(s: Snapshot, frozen: Frozen, league: LeagueRates, teammates: readonly Snapshot[]): Partial<Record<Counting, { model: ModelName; d: Pmf }>> {
  const pos = posOf(s.row.position);
  if (!pos) return {};
  const out: Partial<Record<Counting, { model: ModelName; d: Pmf }>> = {};
  const cand: Partial<Record<string, Forecast>> = {};
  for (const f of FAMILIES) {
    if (!evaluatedPosition(s, f) || !established(s, f)) continue;
    for (const stat of FAMILY_STATS[f]!) {
      const m = frozen.published[stat];
      if ((BASELINES as readonly string[]).includes(m)) {
        const size = frozen.baselines.size[`${stat}:${pos}`]?.[m as BaselineName] ?? 1;
        out[stat] = { model: m, d: baselinePmf(baselineMean(s, stat, m as BaselineName, frozen.baselines, frozen.positionLeague), size) };
        continue;
      }
      if (!cand[m]) {
        const spec = frozen.specs[m]!;
        const pp = parts(s, spec, league, spec.redistribute ? vacatedFor(teammates, spec) : {});
        cand[m] = pp ? distributions(pp) : {};
      }
      const d = cand[m]![stat];
      if (d) out[stat] = { model: m, d };
    }
  }
  return out;
}

export const activeChance = (frozen: Frozen, s: Snapshot) =>
  frozen.availabilityPromoted ? availability(frozen.availability, s) : statusOnly(frozen.availability, s);

/** Unconditional distribution: inactive counts as zero. */
export const unconditional = (d: Pmf, pActive: number) => mixture([pActive, 1 - pActive], [d, point(0)]);

export function buildWeek(options: {
  teams: readonly TeamGame[]; players: readonly PlayerGame[]; names: Map<string, { name: string }>; frozen: Frozen; parameterVersion: string;
  season: number; week: number; now: Date;
}): { week: WeekForecasts; snapshots: Snapshot[] } {
  const { teams, players, frozen, season, week, now } = options;
  const target = weekIndex(season, week);
  const finals = teams.filter((t) => t.final && weekIndex(t.season, t.week) < target);
  const dataThrough = finals.filter((t) => t.season === season).reduce((a, t) => Math.max(a, t.week), 0);
  const weekTeams = teams.filter((t) => weekIndex(t.season, t.week) === target);
  const league = leagueMeans(teams).get(target) as LeagueRates | undefined;
  const firstKickoff = Math.min(...weekTeams.map((t) => t.kickoff));
  const snaps = buildSnapshots(
    teams.filter((t) => weekIndex(t.season, t.week) <= target),
    players.filter((p) => weekIndex(p.season, p.week) <= target),
    (p) => weekIndex(p.season, p.week) === target && (p.rosterStatus === "ACT" || p.rosterStatus === "INA" || p.rosterStatus === null) && posOf(p.position) !== null,
  );
  const injuryReportAvailable = snaps.some((s) => s.row.reportStatus !== null || s.row.practiceStatus !== null);
  const byTeam = new Map<string, Snapshot[]>();
  for (const s of snaps) byTeam.set(s.row.team, [...(byTeam.get(s.row.team) ?? []), s]);
  const playersOut: PlayerForecast[] = [];
  const none: NoProjection[] = [];
  const stale = dataThrough < week - 1 && week > 1;
  for (const s of snaps) {
    const base = { playerId: s.row.id, name: options.names.get(s.row.id)?.name ?? s.row.name, position: s.row.position, team: s.row.team };
    if (stale || !league) { none.push({ ...base, reason: `Stored results end at week ${dataThrough}, before the week this forecast needs.` }); continue; }
    const families = FAMILIES.filter((f) => evaluatedPosition(s, f) && established(s, f));
    if (!families.length) {
      none.push({ ...base, reason: s.playerEvents === 0 ? "No NFL game in the stored history yet." : "No target, carry or pass attempt in the last six games played." });
      continue;
    }
    const f = forecastFor(s, frozen, league, byTeam.get(s.row.team) ?? []);
    const stats = (Object.entries(f) as [Counting, { model: ModelName; d: Pmf }][]).map(([stat, v]) => summarizeStat(stat, v.model, v.d));
    playersOut.push({
      ...base, opponent: s.row.opponent, home: s.row.home, gameId: s.row.gameId, kickoff: new Date(s.row.kickoff).toISOString(),
      families, activeChance: r(activeChance(frozen, s), 3), report: s.row.reportStatus, practice: s.row.practiceStatus, priorGames: s.playerEvents, stats,
    });
  }
  return {
    snapshots: snaps,
    week: {
      model: MODEL_VERSION, protocol: PROTOCOL_VERSION, parametersFittedOn: frozen.fittedOn, parameterVersion: options.parameterVersion,
      generatedAt: now.toISOString(), attribution: ATTRIBUTION, season, week, dataThroughWeek: dataThrough,
      firstKickoff: new Date(firstKickoff).toISOString(), injuryReportAvailable, players: playersOut, noProjection: none,
    },
  };
}
