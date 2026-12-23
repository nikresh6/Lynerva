/**
 * Point-in-time football context for each player-game, built from the intelligence tables (derive.ts).
 *
 * Walks weeks in order. For every requested player-game it records the context as it stood before the week,
 * then adds that week's outcomes. Nothing from the forecast week or later reaches a context (context.test.ts
 * changes a week's outcome and checks that week's context does not move).
 *
 * Decay is fixed, not tuned: a game half-life of five games and 0.6 carried into a new season for players;
 * six games and 0.5 for team margins. Fixing them avoids another forking path on re-used periods.
 */
import { LAST_REGULAR_WEEK } from "@/lib/nfl/playoffs";
import { duck, lit, rows } from "@/lib/history/duck";
import { derivedPath } from "@/lib/history/build";
import { intelPath } from "./derive";
import { weekIndex } from "@/lib/independent/types";

export const U = {
  games: 0, targets: 1, teamTargets: 2, airYards: 3, teamAirYards: 4, ezTargets: 5, rzTargets: 6, deepTargets: 7,
  neutralTargets: 8, teamNeutralTargets: 9, carries: 10, teamCarries: 11, inside5: 12, teamInside5: 13, rzCarries: 14, teamRzCarries: 15,
  neutralCarries: 16, teamNeutralCarries: 17, receptions: 18, recYards: 19, yac: 20, xyac: 21, recEpa: 22, explosiveRec: 23,
  rushYards: 24, rushEpa: 25, rushSuccess: 26, explosiveRuns: 27, stuffed: 28, lateDownTargets: 29, garbageTargets: 30, garbageCarries: 31,
  recTds: 32, rushTds: 33, insideCarries: 34, outsideCarries: 35,
} as const;
export const U_WIDTH = 36;
const PLAYER_DECAY = 0.5 ** (1 / 5);
const PLAYER_CARRY = 0.6;
const TEAM_DECAY = 0.5 ** (1 / 6);
const TEAM_CARRY = 0.5;
/** Home edge in points, split evenly between the two sides. Fixed (about the league average since 2019). */
export const HOME_POINTS = 1.6;

export type IntelRaw = {
  usage: Record<string, number | string | null>[];
  margins: { gameId: string; season: number; week: number; team: string; opponent: string; margin: number | null; home: boolean }[];
  teamCtx: Record<string, number | string | null>[];
  qb: Record<string, number | string | boolean | null>[];
};

export async function loadIntelRaw(dir: string): Promise<IntelRaw> {
  const db = await duck();
  try {
    const usage = await rows<Record<string, number | string | null>>(db, `SELECT * FROM read_parquet(${lit(intelPath(dir, "usage"))}) ORDER BY season, week`);
    const g = await rows<Record<string, unknown>>(db, `SELECT game_id, season, week, home_team, away_team, home_score, away_score FROM read_parquet(${lit(derivedPath(dir, "games"))})`);
    const margins: IntelRaw["margins"] = [];
    for (const r of g) {
      const done = r.home_score !== null && r.away_score !== null;
      const m = done ? Number(r.home_score) - Number(r.away_score) : null;
      const base = { gameId: String(r.game_id), season: Number(r.season), week: Number(r.week) };
      margins.push({ ...base, team: String(r.home_team), opponent: String(r.away_team), margin: m, home: true });
      margins.push({ ...base, team: String(r.away_team), opponent: String(r.home_team), margin: m === null ? null : -m, home: false });
    }
    const teamCtx = await rows<Record<string, number | string | null>>(db, `SELECT * FROM read_parquet(${lit(intelPath(dir, "team_ctx"))})`);
    const qb = await rows<Record<string, number | string | boolean | null>>(db, `SELECT * FROM read_parquet(${lit(intelPath(dir, "qb_games"))})`);
    return { usage, margins, teamCtx, qb };
  } finally {
    db.closeSync();
  }
}

const n = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export function usageVector(r: Record<string, unknown>): Float64Array {
  const v = new Float64Array(U_WIDTH);
  v[U.games] = 1;
  v[U.targets] = n(r.targets); v[U.teamTargets] = n(r.team_targets); v[U.airYards] = n(r.air_yards); v[U.teamAirYards] = n(r.team_air_yards);
  v[U.ezTargets] = n(r.ez_targets); v[U.rzTargets] = n(r.rz_targets); v[U.deepTargets] = n(r.deep_targets);
  v[U.neutralTargets] = n(r.neutral_targets); v[U.teamNeutralTargets] = n(r.team_neutral_targets);
  v[U.carries] = n(r.carries) - n(r.scrambles); v[U.teamCarries] = n(r.team_designed_runs); v[U.inside5] = n(r.inside5_carries); v[U.teamInside5] = n(r.team_inside5_carries);
  v[U.rzCarries] = n(r.rz_carries); v[U.teamRzCarries] = n(r.team_rz_carries); v[U.neutralCarries] = n(r.neutral_carries); v[U.teamNeutralCarries] = n(r.team_neutral_carries);
  v[U.receptions] = n(r.receptions); v[U.recYards] = n(r.rec_yards); v[U.yac] = n(r.yac); v[U.xyac] = n(r.xyac); v[U.recEpa] = n(r.rec_epa); v[U.explosiveRec] = n(r.explosive_rec);
  v[U.rushYards] = n(r.rush_yards); v[U.rushEpa] = n(r.rush_epa); v[U.rushSuccess] = n(r.rush_success); v[U.explosiveRuns] = n(r.explosive_runs); v[U.stuffed] = n(r.stuffed);
  v[U.lateDownTargets] = n(r.late_down_targets); v[U.garbageTargets] = n(r.garbage_targets); v[U.garbageCarries] = n(r.garbage_carries);
  v[U.recTds] = n(r.rec_tds); v[U.rushTds] = n(r.rush_tds); v[U.insideCarries] = n(r.inside_carries); v[U.outsideCarries] = n(r.outside_carries);
  return v;
}

/** Context known before kickoff for one player-game. */
export type Ctx = {
  /** Decayed usage sums (U fields). Null when the player has no play-level history. */
  usage: Float64Array | null;
  /** Expected final margin for the player's team, points (team ratings plus home edge). */
  expMargin: number;
  teamRating: number;
  oppRating: number;
  /** Team's decayed neutral-script pass rate over expected, percentage points (null without history). */
  proe: number | null;
  /** The quarterback with the most dropbacks in the team's previous game, and his share of them. */
  lastStarter: { id: string; share: number } | null;
  /**
   * Teammate availability (C6). `vacated` sums the decayed shares of teammates who had an opportunity in the
   * team's previous game this season and are known out for this one. Null when no availability list was given.
   */
  avail: { sameTeam: boolean; vacated: { targets: number; carries: number }; out: string[] } | null;
};

/** Players known out before kickoff, by `gameId|team`: injury report Out or Doubtful, or not on the active roster. */
export type Unavailable = ReadonlyMap<string, ReadonlySet<string>>;
const NOT_ACTIVE_ROSTER = new Set(["RES", "CUT", "PUP", "SUS", "NWT", "RET", "EXE", "UFA", "RSN", "RSR"]);
/** The availability rule of amendment v2.4, from a player's status for the game. */
export function knownOut(reportStatus: string | null | undefined, rosterStatus: string | null | undefined) {
  return reportStatus === "Out" || reportStatus === "Doubtful" || (!!rosterStatus && NOT_ACTIVE_ROSTER.has(rosterStatus));
}

class Decayed {
  sum: Float64Array;
  season = -1;
  constructor(width: number, private readonly decay: number, private readonly carry: number) { this.sum = new Float64Array(width); }
  add(season: number, v: ArrayLike<number>) {
    const f = this.season === -1 ? 1 : season === this.season ? this.decay : this.decay * this.carry;
    for (let i = 0; i < this.sum.length; i += 1) this.sum[i] = this.sum[i]! * f + (v[i] ?? 0);
    this.season = season;
  }
}

/**
 * Who starts a team's first playoff game. Many teams rest their quarterback in the last regular-season week, so the
 * last man to start is often the backup. The most common starter of the last four games was right for 68 of 70 playoff
 * teams from 2021 to 2025, the last starter for 51 (scripts/playoff-study.ts). Null once the team has played a playoff game.
 */
export function restedStarter<T extends { id: string; season: number; week: number }>(games: readonly T[], season: number): T | null {
  const own = games.filter((g) => g.season === season), last = own.at(-1);
  if (!last || last.week > LAST_REGULAR_WEEK) return null;
  const recent = own.slice(-4), count = (id: string) => recent.filter((g) => g.id === id).length;
  // Newest first, so a tie goes to the more recent starter.
  return [...recent].reverse().reduce((best, g) => (count(g.id) > count(best.id) ? g : best));
}

/**
 * Builds contexts for the requested keys (`gameId|gsisId`, with team and opponent). Every final week's
 * outcomes are added after the week's contexts are taken.
 */
export function buildContexts(raw: IntelRaw, requests: readonly { key: string; gameId: string; season: number; week: number; id: string; team: string; opponent: string; home: boolean }[], unavailable?: Unavailable): Map<string, Ctx> {
  const weekOf = (s: number, w: number) => weekIndex(s, w);
  const usageByWeek = new Map<number, Record<string, unknown>[]>();
  for (const r of raw.usage) {
    const w = weekOf(Number(r.season), Number(r.week));
    (usageByWeek.get(w) ?? usageByWeek.set(w, []).get(w)!).push(r);
  }
  const marginsByWeek = new Map<number, IntelRaw["margins"]>();
  for (const m of raw.margins) {
    const w = weekOf(m.season, m.week);
    (marginsByWeek.get(w) ?? marginsByWeek.set(w, []).get(w)!).push(m);
  }
  const ctxByWeek = new Map<number, Record<string, unknown>[]>();
  for (const r of raw.teamCtx) {
    const w = weekOf(Number(r.season), Number(r.week));
    (ctxByWeek.get(w) ?? ctxByWeek.set(w, []).get(w)!).push(r);
  }
  const qbByWeek = new Map<number, Record<string, unknown>[]>();
  for (const r of raw.qb) {
    const w = weekOf(Number(r.season), Number(r.week));
    (qbByWeek.get(w) ?? qbByWeek.set(w, []).get(w)!).push(r);
  }
  const starters = new Map<string, { id: string; share: number; season: number }>();
  /** Each team's starters this season, oldest first. Read only for its first playoff game. */
  const started = new Map<string, { id: string; share: number; season: number; week: number }[]>();
  const reqByWeek = new Map<number, typeof requests[number][]>();
  for (const q of requests) {
    const w = weekOf(q.season, q.week);
    (reqByWeek.get(w) ?? reqByWeek.set(w, []).get(w)!).push(q);
  }
  const weeks = [...new Set([...usageByWeek.keys(), ...marginsByWeek.keys(), ...reqByWeek.keys()])].sort((a, b) => a - b);
  const players = new Map<string, Decayed>();
  /** Players with an opportunity in each team's most recent game, and the season of that game. */
  const lastGame = new Map<string, { season: number; ids: string[] }>();
  /** Each player's most recent team and season with an opportunity. */
  const lastTeam = new Map<string, { team: string; season: number }>();
  const shareOf = (id: string, num: number, den: number) => {
    const d = players.get(id);
    return d && d.sum[den]! > 0 ? d.sum[num]! / d.sum[den]! : 0;
  };
  const margin = new Map<string, Decayed>();
  const proe = new Map<string, Decayed>();
  const out = new Map<string, Ctx>();
  const rating = (team: string) => {
    const d = margin.get(team);
    return d ? d.sum[0]! / (d.sum[1]! + 3) : 0; // shrunk toward 0 by three games
  };
  for (const w of weeks) {
    const season = Math.floor(w / 100);
    for (const q of reqByWeek.get(w) ?? []) {
      const p = players.get(q.id);
      const tr = rating(q.team);
      const or = rating(q.opponent);
      const pr = proe.get(q.team);
      out.set(q.key, {
        usage: p ? Float64Array.from(p.sum) : null,
        expMargin: tr - or + (q.home ? HOME_POINTS / 2 : -HOME_POINTS / 2),
        teamRating: tr, oppRating: or,
        proe: pr && pr.sum[1]! > 0 ? pr.sum[0]! / pr.sum[1]! : null,
        lastStarter: (() => { const st = (q.week > LAST_REGULAR_WEEK ? restedStarter(started.get(q.team) ?? [], q.season) : null) ?? starters.get(q.team); return st ? { id: st.id, share: st.share } : null; })(),
        avail: (() => {
          if (!unavailable) return null;
          const lt = lastTeam.get(q.id);
          const prev = lastGame.get(q.team);
          const gone = unavailable.get(`${q.gameId}|${q.team}`);
          const out = prev && prev.season === season && gone ? prev.ids.filter((id) => id !== q.id && gone.has(id)) : [];
          return {
            sameTeam: !!lt && lt.team === q.team && lt.season === season,
            vacated: {
              targets: Math.min(0.9, out.reduce((a, id) => a + shareOf(id, U.targets, U.teamTargets), 0)),
              carries: Math.min(0.9, out.reduce((a, id) => a + shareOf(id, U.carries, U.teamCarries), 0)),
            },
            out,
          };
        })(),
      });
    }
    const played = new Map<string, string[]>();
    for (const r of usageByWeek.get(w) ?? []) {
      const id = String(r.gsis_id);
      const d = players.get(id) ?? players.set(id, new Decayed(U_WIDTH, PLAYER_DECAY, PLAYER_CARRY)).get(id)!;
      d.add(season, usageVector(r));
      const team = String(r.team);
      lastTeam.set(id, { team, season });
      (played.get(team) ?? played.set(team, []).get(team)!).push(id);
    }
    for (const [team, ids] of played) lastGame.set(team, { season, ids });
    for (const m of marginsByWeek.get(w) ?? []) {
      if (m.margin === null) continue;
      const d = margin.get(m.team) ?? margin.set(m.team, new Decayed(2, TEAM_DECAY, TEAM_CARRY)).get(m.team)!;
      // Home edge removed so a rating means points against an average team on a neutral field.
      d.add(season, [m.margin - (m.home ? HOME_POINTS / 2 : -HOME_POINTS / 2), 1]);
    }
    const top = new Map<string, Record<string, unknown>>();
    for (const r of qbByWeek.get(w) ?? []) {
      const t = String(r.team);
      if (!top.has(t) || Number(r.dropbacks) > Number(top.get(t)!.dropbacks)) top.set(t, r);
    }
    for (const [t, r] of top) {
      const st = { id: String(r.gsis_id), share: Number(r.dropback_share ?? 0), season };
      starters.set(t, st);
      (started.get(t) ?? started.set(t, []).get(t)!).push({ ...st, week: w % 100 });
    }
    for (const r of ctxByWeek.get(w) ?? []) {
      if (r.neutral_proe === null || r.neutral_proe === undefined) continue;
      const team = String(r.team);
      const d = proe.get(team) ?? proe.set(team, new Decayed(2, TEAM_DECAY, TEAM_CARRY)).get(team)!;
      d.add(season, [Number(r.neutral_proe) * Number(r.neutral_plays ?? 0), Number(r.neutral_plays ?? 0)]);
    }
  }
  return out;
}

/** Shrunk ratio helpers. Each returns 1 when there is no evidence. */
export function relative(num: number, den: number, league: number, k: number) {
  if (!(league > 0)) return 1;
  return (num + k * league) / (den + k) / league;
}
