/**
 * Point-in-time snapshots. Walks weeks in order; for each week it first records every player-game's
 * history as it stood before the week, then adds the week's final games. Nothing from the forecast week
 * or later can reach a snapshot (features.test.ts changes a week's outcome and checks this).
 */
import { Accumulator, DECAYS, TEAM_DECAYS } from "./ewma";
import { COUNTING, type Counting, type PlayerGame, type StatLine, type TeamGame, weekIndex } from "./types";

/** Player history fields (sums over active games). */
export const P = {
  games: 0, targets: 1, teamTargets: 2, receptions: 3, receivingYards: 4, receivingTds: 5,
  carries: 6, teamCarries: 7, rushingYards: 8, rushingTds: 9,
  attempts: 10, teamAttempts: 11, completions: 12, passingYards: 13, passingTds: 14, interceptions: 15, airYards: 16,
} as const;
const P_WIDTH = 17;

/** Team fields: games then the counting stats. */
const T_FIELDS: readonly Counting[] = COUNTING;
const T_WIDTH = 1 + T_FIELDS.length + 1; // games, stats, plays
const tIndex = (c: Counting) => 1 + T_FIELDS.indexOf(c);

/** What the opponent allowed to one position group (sums of that group's stat lines per game). */
const POS_GROUPS = ["QB", "RB", "WR", "TE"] as const;

export type DecayName = "flat" | "season" | number;
const FLAT = DECAYS.findIndex((x) => x.halfLife === Infinity && x.seasonCarry === 1);
const SEASON = DECAYS.findIndex((x) => x.halfLife === Infinity && x.seasonCarry === 0);
const decayIndex = (d: DecayName) => (d === "flat" ? FLAT : d === "season" ? SEASON : d);
export { P_WIDTH };

export class Snapshot {
  constructor(
    readonly row: PlayerGame,
    readonly playerEvents: number,
    readonly playerSeasonEvents: number,
    private readonly player: Float64Array,
    readonly teamEvents: number,
    private readonly teamOff: Float64Array,
    private readonly oppDef: Float64Array,
    private readonly oppPos: Float64Array | null,
    readonly opponentEvents: number,
    readonly recent: { targets: number[]; carries: number[]; attempts: number[] },
    /** Weeks since the player's last active game, or null when there is none. */
    readonly weeksSinceActive: number | null,
    /** Raw player sums (P fields) for the previous season and for each of the last six active games. */
    readonly previousSeason: Float64Array | null,
    readonly lastGames: Float64Array[],
  ) {}

  playerSum(field: number, decay: DecayName = "flat") {
    return this.player[decayIndex(decay) * P_WIDTH + field]!;
  }
  playerVector() {
    return Array.from(this.player);
  }
  teamSum(stat: Counting | "games" | "plays", decay = 0) {
    const i = stat === "games" ? 0 : stat === "plays" ? T_WIDTH - 1 : tIndex(stat);
    return this.teamOff[decay * T_WIDTH + i]!;
  }
  teamMean(stat: Counting | "plays", decay = 0) {
    const g = this.teamSum("games", decay);
    return g > 0 ? this.teamSum(stat, decay) / g : NaN;
  }
  opponentAllowedSum(stat: Counting | "games", decay = 0) {
    const i = stat === "games" ? 0 : tIndex(stat);
    return this.oppDef[decay * T_WIDTH + i]!;
  }
  opponentAllowedMean(stat: Counting, decay = 0) {
    const g = this.opponentAllowedSum("games", decay);
    return g > 0 ? this.opponentAllowedSum(stat, decay) / g : NaN;
  }
  /** What the opponent allowed per game to this player's position group. */
  opponentPositionMean(stat: Counting, decay = 0) {
    if (!this.oppPos) return NaN;
    const g = this.oppPos[decay * T_WIDTH]!;
    return g > 0 ? this.oppPos[decay * T_WIDTH + tIndex(stat)]! / g : NaN;
  }
}

const statVector = (s: StatLine | null) => T_FIELDS.map((c) => s?.[c] ?? 0);
const groupOf = (position: string) => (position === "FB" ? "RB" : position) as (typeof POS_GROUPS)[number];

/**
 * Builds one snapshot per player-game row. `keep` limits which rows get a snapshot (memory), but every
 * final row still updates history.
 */
export function buildSnapshots(teams: readonly TeamGame[], players: readonly PlayerGame[], keep: (row: PlayerGame) => boolean = () => true): Snapshot[] {
  const weeks = [...new Set([...teams, ...players].map((r) => weekIndex(r.season, r.week)))].sort((a, b) => a - b);
  const teamsByWeek = group(teams, (r) => weekIndex(r.season, r.week));
  const playersByWeek = group(players, (r) => weekIndex(r.season, r.week));
  const teamGameKey = new Map(teams.map((t) => [`${t.gameId}|${t.team}`, t]));

  const playerAcc = new Map<string, Accumulator>();
  const playerSeasonGames = new Map<string, number>();
  const recent = new Map<string, { targets: number[]; carries: number[]; attempts: number[] }>();
  const lastActive = new Map<string, number>();
  const seasonRaw = new Map<string, Float64Array>();
  const lastVectors = new Map<string, Float64Array[]>();
  const off = new Map<string, Accumulator>();
  const def = new Map<string, Accumulator>();
  const posAllowed = new Map<string, Accumulator>();
  const ordinal = new Map(weeks.map((w, i) => [w, i]));

  const get = <T>(m: Map<string, T>, k: string, make: () => T) => {
    let v = m.get(k);
    if (!v) { v = make(); m.set(k, v); }
    return v;
  };
  const snapshots: Snapshot[] = [];

  for (const w of weeks) {
    const weekPlayers = playersByWeek.get(w) ?? [];
    const weekTeams = teamsByWeek.get(w) ?? [];
    const season = Math.floor(w / 100);
    // 1. Snapshot everything as it stood before this week.
    for (const row of weekPlayers) {
      if (!keep(row)) continue;
      const pa = playerAcc.get(row.id);
      const to = off.get(row.team);
      const od = def.get(row.opponent);
      const op = posAllowed.get(`${row.opponent}|${groupOf(row.position)}`);
      const r = recent.get(row.id);
      const last = lastActive.get(row.id);
      snapshots.push(new Snapshot(
        row,
        pa?.events ?? 0,
        pa && pa.lastSeason === season ? playerSeasonGames.get(row.id) ?? 0 : 0,
        pa?.copy() ?? new Float64Array(DECAYS.length * P_WIDTH),
        to?.events ?? 0,
        to?.copy() ?? new Float64Array(TEAM_DECAYS.length * T_WIDTH),
        od?.copy() ?? new Float64Array(TEAM_DECAYS.length * T_WIDTH),
        op?.copy() ?? null,
        od?.events ?? 0,
        { targets: [...(r?.targets ?? [])], carries: [...(r?.carries ?? [])], attempts: [...(r?.attempts ?? [])] },
        last === undefined ? null : ordinal.get(w)! - last,
        seasonRaw.get(`${row.id}|${season - 1}`)?.slice() ?? null,
        [...(lastVectors.get(row.id) ?? [])],
      ));
    }
    // 2. Then add the week's final games.
    for (const t of weekTeams) {
      if (!t.final || !t.stats) continue;
      get(off, t.team, () => new Accumulator(T_WIDTH, TEAM_DECAYS)).add(t.season, [1, ...statVector(t.stats), t.plays ?? 0]);
      get(def, t.opponent, () => new Accumulator(T_WIDTH, TEAM_DECAYS)).add(t.season, [1, ...statVector(t.stats), t.plays ?? 0]);
    }
    const allowedByGroup = new Map<string, StatLine>();
    for (const row of weekPlayers) {
      if (!row.final || !row.active || !row.stats) continue;
      const team = teamGameKey.get(`${row.gameId}|${row.team}`)?.stats;
      const s = row.stats;
      const pa = get(playerAcc, row.id, () => new Accumulator(P_WIDTH));
      if (pa.lastSeason !== row.season) playerSeasonGames.set(row.id, 0);
      playerSeasonGames.set(row.id, (playerSeasonGames.get(row.id) ?? 0) + 1);
      const v = new Array<number>(P_WIDTH).fill(0);
      v[P.games] = 1;
      v[P.targets] = s.targets; v[P.teamTargets] = team?.targets ?? 0; v[P.receptions] = s.receptions; v[P.receivingYards] = s.receivingYards; v[P.receivingTds] = s.receivingTds;
      v[P.carries] = s.carries; v[P.teamCarries] = team?.carries ?? 0; v[P.rushingYards] = s.rushingYards; v[P.rushingTds] = s.rushingTds;
      v[P.attempts] = s.attempts; v[P.teamAttempts] = team?.attempts ?? 0; v[P.completions] = s.completions; v[P.passingYards] = s.passingYards;
      v[P.passingTds] = s.passingTds; v[P.interceptions] = s.interceptions; v[P.airYards] = s.airYards ?? 0;
      pa.add(row.season, v);
      const raw = get(seasonRaw, `${row.id}|${row.season}`, () => new Float64Array(P_WIDTH));
      for (let j = 0; j < P_WIDTH; j += 1) raw[j] += v[j]!;
      lastVectors.set(row.id, [...(lastVectors.get(row.id) ?? []), Float64Array.from(v)].slice(-6));
      const r = get(recent, row.id, () => ({ targets: [] as number[], carries: [] as number[], attempts: [] as number[] }));
      r.targets = [...r.targets, s.targets].slice(-6);
      r.carries = [...r.carries, s.carries].slice(-6);
      r.attempts = [...r.attempts, s.attempts].slice(-6);
      lastActive.set(row.id, ordinal.get(w)!);
      const key = `${row.gameId}|${row.opponent}|${groupOf(row.position)}`;
      const sum = allowedByGroup.get(key) ?? (Object.fromEntries(COUNTING.map((c) => [c, 0])) as StatLine);
      for (const c of COUNTING) sum[c] += s[c];
      allowedByGroup.set(key, sum);
    }
    // Every team-game counts for each position group, even one that recorded nothing.
    for (const t of weekTeams) {
      if (!t.final || !t.stats) continue;
      for (const g of POS_GROUPS) {
        const s = allowedByGroup.get(`${t.gameId}|${t.opponent}|${g}`) ?? null;
        get(posAllowed, `${t.opponent}|${g}`, () => new Accumulator(T_WIDTH, TEAM_DECAYS)).add(t.season, [1, ...statVector(s), 0]);
      }
    }
  }
  return snapshots;
}

function group<T>(rows: readonly T[], key: (r: T) => number) {
  const m = new Map<number, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = m.get(k);
    if (list) list.push(r); else m.set(k, [r]);
  }
  return m;
}
