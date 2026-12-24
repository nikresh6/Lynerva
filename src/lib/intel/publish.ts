/**
 * Builds the week's intelligence artifacts from local nflverse data, the intelligence tables and the frozen
 * context model (params-v2.json). Script-only (scripts/intel-publish.ts): pages read the stored result.
 *
 * Everything for week W uses games before W plus W's roster and injury report. No outcome of W is read.
 */
import { countedGames } from "@/lib/nfl/playoffs";
import { attemptBudget, passerPool, type LeadShares } from "./attempts";
import { startsOnly } from "./starts";
import path from "node:path";
import { derivedPath } from "@/lib/history/build";
import { duck, lit, rows } from "@/lib/history/duck";
import type { LeagueRates } from "@/lib/independent/components";
import { LINES } from "@/lib/independent/evaluate";
import { buildSnapshots, type Snapshot } from "@/lib/independent/features";
import { BASELINES, baselineMean, baselinePmf, parts, posOf, type BaselineName, type BaselineParams, type PositionLeague, type Spec } from "@/lib/independent/forecast";
import { leagueMeans } from "@/lib/independent/league";
import type { History } from "@/lib/independent/load";
import { atLeast, mean as pmfMean, quantile, shortestInterval, type Pmf } from "@/lib/independent/pmf";
import { FAMILY_STATS, weekIndex, type Counting } from "@/lib/independent/types";
import { buildIndex, teamSignals, tdCheck, tdRates, type RoleSignal } from "./breakout";
import { buildContexts, knownOut, type Ctx, type IntelRaw } from "./context";
import { intelPath } from "./derive";
import { LEVELS, adjust, distributionsV2, partMeans, resolveRole, type Level, type Pace, type QbRole, type V2Params } from "./model";
import { applyV3, inputFor, rooms, teamStrength, type V3Params } from "./v3";
import { supported } from "./why";
import type { BuildStep, DefenderIntel, Dist, Finding, IntelWeek, PlayerIntel, TeamIntel, WatchEntry, WeekPoint, WithWithout } from "./types";
import { opportunity, type PlayerWeek } from "./weeks";
import { isTeammate, rosterTeams, teammateParticipation } from "./teammate-evidence";

/** One published distribution, kept whole so the weekly job can freeze it before kickoff. */
export type FreezeSource = { gameId: string; playerId: string; name: string; team: string; opponent: string; position: string; kickoff: number; stat: Counting; model: string; pmf: Pmf };
export type Frozen = { model: string; protocol: string; spec: Spec; baselines: BaselineParams; positionLeague: PositionLeague; v2: V2Params; published: Record<Counting, string>; /** Present from v3 on: levels C7 and C8. */ v3?: V3Params; /** From v3.1: what a starting quarterback throws and how he runs, from starts alone. */ v31?: { lead: LeadShares }; /** From v3.2: a starting quarterback scores more per throw when he throws less. */ v32?: { pace: Pace } };
export type Research = {
  breakout: { history2020to2025: Record<string, { n: number; kept: number; keptCi: number[]; residual: number; residualCi: number[] }>; touchdownRegression: { aboveByTwoOrMore: { n: number; laterTdsAboveExpectedPerGame: number }; belowByTwoOrMore: { n: number; laterTdsAboveExpectedPerGame: number } } };
  holdout: Record<string, unknown>;
  validation: { decisions: Record<string, { bestBaseline: string; published: string; tests: { candidate: string; against: string; logScoreDiff: number; ci95: number[]; pitMaxDeviation: number; pass: boolean }[] }> };
};

const SKILL = new Set(["QB", "RB", "WR", "TE", "FB"]);
const r = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const STEP_FOR: Record<Level, BuildStep["key"]> = { C0: "opponent", C1: "qb", C2: "script", C3: "earned", C4: "td", C5: "depth", C6: "teammates", C7: "room", C8: "team" };
const YARDS = new Set<Counting>(["receivingYards", "rushingYards", "passingYards"]);

const lo80hi80 = (d: Pmf) => { const [lo80, hi80] = shortestInterval(d, 0.8); return { lo80, hi80 }; };
function dist(stat: Counting, d: Pmf): Dist {
  const width = YARDS.has(stat) ? (stat === "passingYards" ? 20 : 10) : 1;
  const bars = new Map<number, number>();
  d.p.forEach((p, i) => {
    const x = d.offset + i;
    const b = Math.floor(x / width) * width;
    bars.set(b, (bars.get(b) ?? 0) + p);
  });
  const hi = quantile(d, 0.995);
  return {
    stat, mean: r(pmfMean(d), 2), q10: quantile(d, 0.1), q50: quantile(d, 0.5), q90: quantile(d, 0.9), ...lo80hi80(d), width,
    bars: [...bars].filter(([x, p]) => x <= hi && p > 0.0005).sort((a, b) => a[0] - b[0]).map(([x, p]) => ({ x, p: r(p, 4), ge: r(atLeast(d, x), 4) })),
    lines: LINES[stat].map((line) => ({ line, p: r(atLeast(d, line), 4) })),
  };
}

const noOpp = (s: Spec): Spec => {
  const z = <T extends { opp: number }>(o: Record<string, T>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, opp: 0 }]));
  return { ...s, volume: z(s.volume) as Spec["volume"], rates: z(s.rates), yards: z(s.yards), opponent: false };
};

/** Quarterback role from the previous game's starter and his status this week. */
/** What else explains a rise (types.ts WatchEntry.context). Only rises are checked; a fade needs no second cause. */
export function contextFor(sig: RoleSignal): WatchEntry["context"] {
  if (sig.rise <= 0 || sig.kind === "fading") return undefined;
  const base = { prior: sig.prior, neutralRecent: sig.neutralRecent, neutralEarlier: sig.neutralEarlier };
  if (sig.kind !== "conditional" && sig.kind !== "vacated" && sig.ledBefore) return { kind: "established", ...base };
  if (sig.prior !== null && sig.prior >= sig.recent - 0.02) return { kind: "returning", ...base };
  if (sig.neutralRecent !== null && sig.neutralEarlier !== null && sig.neutralRecent - sig.neutralEarlier < sig.rise * 0.33) return { kind: "script", ...base };
  return undefined;
}

export function qbRole(ctx: Ctx | undefined, id: string, starterRow: { team: string; rosterStatus: string | null; reportStatus: string | null } | undefined, team: string): QbRole {
  const last = ctx?.lastStarter;
  if (!last) return "backup";
  if (last.id === id) return "starter";
  const gone = !starterRow || starterRow.team !== team || starterRow.rosterStatus === "RES" || starterRow.reportStatus === "Out" || starterRow.reportStatus === "Doubtful";
  return gone ? "next" : "backup";
}

type DefRow = Record<string, number | string | null>;

export async function buildIntelWeek(o: { dir: string; h: History; raw: IntelRaw; weeks: PlayerWeek[]; frozen: Frozen; research: Research; season: number; week: number; now?: Date;
  /** Quarterbacks reported as this week's starter, by team, for when last game's starter is not it. */
  starters?: ReadonlyMap<string, string> }) {
  const { dir, h, raw, weeks, frozen, research, season: S, week: W } = o;
  const league = leagueMeans(h.teams).get(weekIndex(S, W)) as LeagueRates | undefined;
  if (!league) throw new Error(`No league averages before ${S} week ${W}`);
  const snaps = buildSnapshots(h.teams, h.players, (x) => x.season === S && x.week === W && SKILL.has(x.position));
  const key = (s: Snapshot) => `${s.row.gameId}|${s.row.id}`;
  // Amendment v2.4: teammates known out before kickoff, from this week's roster and injury report as collected.
  const unavailable = new Map<string, Set<string>>();
  for (const p of h.players) {
    if (p.season !== S || p.week !== W || !knownOut(p.reportStatus, p.rosterStatus)) continue;
    const k = `${p.gameId}|${p.team}`;
    (unavailable.get(k) ?? unavailable.set(k, new Set()).get(k)!).add(p.id);
  }
  const ctxs = buildContexts(raw, snaps.map((s) => ({ key: key(s), gameId: s.row.gameId, season: S, week: W, id: s.row.id, team: s.row.team, opponent: s.row.opponent, home: s.row.home })), unavailable);
  const statusRow = new Map(h.players.filter((p) => p.season === S && p.week === W).map((p) => [p.id, p]));
  const index = buildIndex(weeks);
  const db = await duck();
  try {
    // ---------------------------------------------------------------- defense and defenders (season to date)
    const def = await rows<DefRow>(db, `SELECT defense, sum(runs) runs, sum(run_epa) run_epa, sum(runs_inside) ri, sum(run_epa_inside) rei, sum(runs_outside) ro, sum(run_epa_outside) reo,
        sum(runs_explosive) rx, sum(dropbacks) db, sum(pressures) pr, sum(pass_epa) pe, sum(deep_att) da, sum(deep_epa) de, sum(short_att) sa, sum(short_epa) se,
        sum(wr_targets) wt, sum(wr_epa) we, sum(te_targets) tt, sum(te_epa) te, sum(rb_targets) bt, sum(rb_epa) be, count(*) games
      FROM read_parquet(${lit(intelPath(dir, "def_ctx"))}) WHERE season = ${S} AND week < ${W} GROUP BY ALL`);
    const off = await rows<DefRow>(db, `SELECT team, sum(neutral_dropbacks) nd, sum(neutral_plays) np, sum(pressured) pr, sum(dropbacks) db, avg(plays) plays
      FROM read_parquet(${lit(intelPath(dir, "team_ctx"))}) WHERE season = ${S} AND week < ${W} GROUP BY ALL`);
    const defGames = await rows<DefRow>(db, `SELECT defense, week, dropbacks, pressures FROM read_parquet(${lit(intelPath(dir, "def_ctx"))}) WHERE season = ${S} AND week < ${W}`);
    const defenders = await rows<DefRow>(db, `SELECT team, gsis_id, any_value(name) name, any_value(position) pos, sum(sacks) + sum(qb_hits) pressures, count(DISTINCT week) games
      FROM read_parquet(${lit(intelPath(dir, "defenders"))}) WHERE season = ${S} AND week < ${W} GROUP BY team, gsis_id`);
    const rosters = await rows<DefRow>(db, `SELECT team, week, gsis_id, any_value(status) status, any_value(status_description_abbr) abbr FROM read_parquet(${lit(path.join(dir, "files", "weekly_rosters", `roster_weekly_${S}.parquet`))})
      WHERE ${countedGames("game_type")} AND week <= ${W} GROUP BY ALL`);
    const injuries = await rows<DefRow>(db, `SELECT gsis_id, week, any_value(report_status) report, any_value(report_primary_injury) injury, any_value(team) team FROM read_parquet(${lit(path.join(dir, "files", "injuries", `injuries_${S}.parquet`))}) WHERE ${countedGames("game_type")} AND week = ${W} GROUP BY ALL`);
    const passers = await rows<DefRow>(db, `SELECT q.receiver_id, q.passer_id, any_value(p.name) name, sum(q.targets) targets FROM read_parquet(${lit(derivedPath(dir, "qb_targets"))}) q
      LEFT JOIN (SELECT gsis_id, any_value(name) name FROM read_parquet(${lit(derivedPath(dir, "players"))}) GROUP BY ALL) p ON p.gsis_id = q.passer_id
      WHERE q.season = ${S} AND q.week < ${W} GROUP BY ALL`);
    const qbGames = await rows<DefRow>(db, `SELECT * FROM read_parquet(${lit(intelPath(dir, "qb_games"))}) WHERE season = ${S} AND week < ${W}`);

    const injuryNow = new Map(injuries.map((i) => [String(i.gsis_id), i]));
    // An absence reported before the team filed anything is already on the player's row (withReportedOut). It is not a filed report.
    for (const [id, p] of statusRow) if (p.reportStatus && !injuryNow.get(id)?.report) injuryNow.set(id, { ...injuryNow.get(id), gsis_id: id, week: W, report: p.reportStatus, injury: injuryNow.get(id)?.injury ?? null, team: p.team });
    const reportTeams = [...new Set(injuries.map((i) => String(i.team)))].sort();
    const rosterStatus = new Map(rosters.map((x) => [`${x.gsis_id}|${x.week}`, String(x.status)]));
    // The league's roster designation: an active-roster player coded I01 or I02 carries an injury into this week.
    // Active status alone does not mean he plays, so these players are never called "expected back".
    const injuryDesignated = new Set(rosters.filter((x) => Number(x.week) === W && /^I0/.test(String(x.abbr ?? ""))).map((x) => String(x.gsis_id)));

    // League ranks for defensive metrics: rank 1 = most generous to offenses.
    const per = (a: unknown, b: unknown) => (Number(b) > 0 ? Number(a) / Number(b) : 0);
    const defMetrics: Record<string, (d: DefRow) => number> = {
      runEpaInside: (d) => per(d.rei, d.ri), runEpaOutside: (d) => per(d.reo, d.ro), explosiveRunRate: (d) => per(d.rx, d.runs),
      pressureRate: (d) => -per(d.pr, d.db), passEpa: (d) => per(d.pe, d.db), deepEpa: (d) => per(d.de, d.da), shortEpa: (d) => per(d.se, d.sa),
      wrEpa: (d) => per(d.we, d.wt), teEpa: (d) => per(d.te, d.tt), rbTargetEpa: (d) => per(d.be, d.bt),
    };
    const defBy = new Map(def.map((d) => [String(d.defense), d]));
    const rank = (metric: string, team: string) => {
      const vals = def.map((d) => ({ t: String(d.defense), v: defMetrics[metric]!(d) })).sort((a, b) => b.v - a.v);
      const i = vals.findIndex((x) => x.t === team);
      const raw = defBy.get(team);
      const v = raw ? defMetrics[metric]!(raw) : 0;
      return { key: metric, value: r(metric === "pressureRate" ? -v : v, 4), leagueRank: i + 1, teams: vals.length };
    };

    // ---------------------------------------------------------------- forecasts
    const levelsUsed = new Set(Object.values(frozen.published).filter((m): m is Level => (LEVELS as readonly string[]).includes(m)));
    const top: Level = [...LEVELS].reverse().find((l) => levelsUsed.has(l)) ?? "C0";
    const specNoOpp = noOpp(frozen.spec);
    const teamsPlaying = new Map<string, { opponent: string; home: boolean; kickoff: number; gameId: string }>();
    for (const t of h.teams) if (t.season === S && t.week === W) teamsPlaying.set(t.team, { opponent: t.opponent, home: t.home, kickoff: t.kickoff, gameId: t.gameId });

    const players = new Map<string, PlayerIntel>();
    const freeze: FreezeSource[] = [];
    const pool = passerPool(snaps, (s) => {
      if (posOf(s.row.position) !== "QB") return null;
      const row = statusRow.get(s.row.id);
      return {
        id: s.row.id, team: s.row.team, gameId: s.row.gameId, isQb: true, events: s.playerEvents, weeksSinceActive: s.weeksSinceActive, threw: s.recent.attempts.some((v) => v > 0),
        ruledOut: row?.reportStatus === "Out" || row?.rosterStatus === "RES", weight: parts(s, frozen.spec, league)?.share.attempts?.mean,
      };
    });
    // The reported starter shares out the passes like any starter whose job is not yet settled (attemptBudget's lower share).
    const promoted = new Map<string, string>();
    const first = (team: string, gameId: string, last: { id: string; share: number } | null): { id: string; share: number; fresh?: boolean } | null => {
      const id = o.starters?.get(team);
      if (!id || id === last?.id || !pool.get(`${gameId}|${team}`)?.some((x) => x.id === id)) return last;
      promoted.set(team, id);
      return { id, share: 0, fresh: true };
    };
    const starts = frozen.v31 ? startsOnly(h, S, W) : null;
    const everyone = frozen.v3 ? rooms(snaps) : null, strengths = frozen.v3 ? teamStrength(h.teams, S, W) : null;
    for (const s of snaps) {
      const pos = posOf(s.row.position);
      if (!pos || s.playerEvents === 0) continue;
      const recentOpp = [...s.recent.targets, ...s.recent.carries, ...s.recent.attempts].some((v) => v > 0);
      if (!recentOpp || (s.weeksSinceActive ?? 99) > 6) continue;
      const ctx = ctxs.get(key(s));
      const starter = ctx?.lastStarter ? statusRow.get(ctx.lastStarter.id) : undefined;
      const pp = parts(s, frozen.spec, league);
      const lead = first(s.row.team, s.row.gameId, ctx?.lastStarter ?? null);
      const budget=pos==="QB"?attemptBudget(pool.get(`${s.row.gameId}|${s.row.team}`)??[],lead,frozen.v31?.lead):null;
      const allocated=budget?.get(s.row.id);
      const role = allocated!==undefined ? (s.row.id===lead?.id?"starter":"backup") : pos === "QB" ? resolveRole(qbRole(ctx, s.row.id, starter, s.row.team), pp?.share.attempts?.mean) : null;
      const base = parts(s, specNoOpp, league);
      if (!pp || !base) continue;
      const byLevel = new Map<Level, ReturnType<typeof adjust>>();
      for (const lv of LEVELS) { byLevel.set(lv, adjust(pp, ctx, frozen.v2, lv, pos === "QB", role ?? "starter")); if (lv === top) break; }
      if(allocated!==undefined){
        for(const [level,a] of byLevel){
          const share=a.parts.share.attempts;
          if(!share||level==="C0")continue;
          // Convert the conditional target back to a full-game share before mixing exits.
          const retention=a.exit?1-a.exit.pi*(1-a.exit.mean):1;
          a.parts.share.attempts={...share,mean:Math.min(.999,allocated/retention)};
        }
      }
      if (frozen.v3 && everyone && strengths) {
        // A starter's running is read from his starts, so weeks on the bench do not hide it.
        const own = role === "starter" ? starts?.(s) : undefined;
        const input = inputFor(own ?? s, pos, ctx, everyone, strengths), before = byLevel.get("C6");
        for (const lv of ["C7", "C8"] as const) if (before && byLevel.has(lv)) byLevel.set(lv, applyV3(before, input, frozen.v3, lv, role ?? "starter"));
      }
      if (frozen.v32 && pos === "QB" && role === "starter") for (const [lv, a] of byLevel) if (lv !== "C0") a.pace = frozen.v32.pace;
      const dists = new Map<Level, Partial<Record<Counting, Pmf>>>();
      const need = (lv: Level) => dists.get(lv) ?? dists.set(lv, distributionsV2(byLevel.get(lv)!)).get(lv)!;
      const forecast: Dist[] = [];
      const modelFor: Partial<Record<Counting, string>> = {};
      const stats = (["passing", "rushing", "receiving"] as const).filter((f) => (pos === "QB" ? f !== "receiving" : f !== "passing" && (pos === "RB" || f === "receiving"))).flatMap((f) => FAMILY_STATS[f]!);
      for (const stat of stats) {
        const m = frozen.published[stat];
        let d: Pmf | undefined;
        if ((BASELINES as readonly string[]).includes(m)) d = baselinePmf(baselineMean(s, stat, m as BaselineName, frozen.baselines, frozen.positionLeague), frozen.baselines.size[`${stat}:${pos}`]?.[m as BaselineName] ?? 1);
        else d = need(m as Level)[stat];
        if (!d) continue;
        forecast.push(dist(stat, d));
        modelFor[stat] = m;
        freeze.push({ gameId: s.row.gameId, playerId: s.row.id, name: s.row.name, team: s.row.team, opponent: s.row.opponent, position: pos, kickoff: s.row.kickoff, stat, model: m, pmf: d });
      }
      const steps: BuildStep[] = [{ key: "role", means: round(partMeans({ parts: base, exit: null, factors: [] })) }];
      for (const lv of LEVELS) {
        const a = byLevel.get(lv);
        if (!a) break;
        const means = round(partMeans(a));
        if (JSON.stringify(means) !== JSON.stringify(steps.at(-1)!.means)) steps.push({ key: STEP_FOR[lv], means });
      }
      // Each displayed piece comes from the level its own statistic is published at.
      const at = (stat: Counting) => (byLevel.get(frozen.published[stat] as Level) ?? byLevel.get(top)!).parts;
      const show = { targets: at("targets"), carries: at("carries"), attempts: at("attempts") };
      const piece = (part: "volume" | "share", dp: number) => Object.fromEntries((["targets", "carries", "attempts"] as const).flatMap((k) => { const v = show[k][part][k]; return v ? [[k, r(v.mean, dp)]] : []; }));
      const catches = at("receptions").rates.catch, perCatch = at("receivingYards").yards.recYds, perCarry = at("rushingYards").yards.rushYds, recTd = at("receivingTds").rates.recTd, rushTd = at("rushingTds").rates.rushTd;
      const row = statusRow.get(s.row.id);
      const inj = injuryNow.get(s.row.id);
      players.set(s.row.id, {
        id: s.row.id, name: s.row.name, pos, team: s.row.team, opponent: s.row.opponent, home: s.row.home, kickoff: s.row.kickoff,
        yearsExp: s.row.yearsExp, draftNumber: s.row.draftNumber,
        status: { designated: injuryDesignated.has(s.row.id), roster: row?.rosterStatus ?? null, report: inj ? (inj.report as string | null) : null, practice: row?.practiceStatus ?? null, injury: inj ? (inj.injury as string | null) : null, reportWeek: inj ? W : null },
        // Shown as the next man up, so the page still says whom he replaces.
        qbRole: promoted.get(s.row.team) === s.row.id ? "next" : role, forecast, modelFor, steps,
        pieces: {
          volume: piece("volume", 1), share: piece("share", 4),
          catchRate: catches ? r(catches.mean, 3) : null, ydsPerCatch: perCatch ? r(perCatch.mean, 2) : null,
          ydsPerCarry: perCarry ? r(perCarry.mean, 2) : null, recTdRate: recTd ? r(recTd.mean, 4) : null, rushTdRate: rushTd ? r(rushTd.mean, 4) : null,
        },
        profile: { adot: null, airShare: null, targetShare: null, endZoneShare: null, goalLineShare: null, insideRunRate: null, explosiveRate: null, yacOverExpected: null, successRate: null, percentiles: {} },
        series: [], withWithout: [], passers: [], matchup: [], findings: [],
      });
    }

    const currentTeams = rosterTeams(rosters.filter(x=>Number(x.week)===W).map(x=>({id:String(x.gsis_id),team:String(x.team),status:x.status===null?null:String(x.status)})));
    // ---------------------------------------------------------------- season usage, relationships, profile
    const seasonRows = weeks.filter((x) => x.season === S && x.week < W && x.final);
    const byTeam = new Map<string, PlayerWeek[]>();
    for (const x of seasonRows) (byTeam.get(x.team) ?? byTeam.set(x.team, []).get(x.team)!).push(x);
    const prevRows = weeks.filter((x) => x.season === S - 1 && x.final);
    const groupOf = (p: string) => (p === "RB" ? "RB" : p === "WR" || p === "TE" ? "REC" : null);
    const share = (l: PlayerWeek[]) => { let a = 0, b = 0; for (const x of l) { const q = opportunity(x); if (q) { a += q.mine; b += q.team; } } return b > 0 ? a / b : null; };

    for (const p of players.values()) {
      const teamRows = byTeam.get(p.team) ?? [];
      const mine = teamRows.filter((x) => x.id === p.id);
      const g = groupOf(p.pos);
      const competitors = g ? [...new Map(teamRows.filter((x) => x.id !== p.id && groupOf(x.pos) === g && isTeammate(currentTeams,x.id,p.team)).map((x) => [x.id, x])).values()]
        .map((x) => { const played = teamRows.filter((y) => y.id === x.id && y.active); return { id: x.id, name: x.name, pos: x.pos, games: played.length, share: share(played) ?? 0 }; })
        .filter((c) => c.share >= 0.1 && c.games >= 3) : [];
      const weeksPlayed = [...new Set(teamRows.map((x) => x.week))].sort((a, b) => a - b);
      p.series = weeksPlayed.map((wk): WeekPoint => {
        const x = mine.find((y) => y.week === wk);
        const o = x && x.active ? opportunity(x) : null;
        const missing = competitors.filter((c) => teammateParticipation(teamRows,c.id,teamRows.find(y=>y.week===wk)!.gameId,p.team)==="without").map((c) => c.name);
        const any = teamRows.find((y) => y.week === wk)!;
        return {
          week: wk, opp: any.opponent, active: Boolean(x?.active), share: o && o.team > 0 ? r(o.mine / o.team, 4) : null,
          targets: x?.targets ?? 0, carries: x?.carries ?? 0, teamTargets: any.teamTargets, teamCarries: any.teamCarries,
          airShare: x && x.active && (x.teamAirYards ?? 0) > 0 ? r(x.airYards / x.teamAirYards!, 4) : null,
          endZone: x?.ezTargets ?? 0, inside5: x?.inside5 ?? 0, scrambles: x?.scrambles ?? null, garbageShare: null, missing, status: x?.rosterStatus ?? null,
        };
      });
      // With and without each competitor (this season and last, same team).
      const pool = [...teamRows, ...prevRows.filter((x) => x.team === p.team)];
      const ww: WithWithout[] = [];
      for (const c of competitors) {
        // With: the teammate played. Without: the teammate was on this roster that week and did not play.
        // Weeks when the teammate was not on the team are not evidence either way.
        const withG: PlayerWeek[] = [], without: PlayerWeek[] = [];
        for (const me of pool.filter((x) => x.id === p.id && x.active && (opportunity(x)?.team ?? 0)>0)) {
          const participation = teammateParticipation(pool,c.id,me.gameId,me.team);
          if (participation===null) continue;
          (participation==="with" ? withG : without).push(me);
        }
        const ws = share(withG), wo = share(without);
        const n = without.length;
        const basis: WithWithout["scenarioBasis"] = n >= 2 && ws !== null && wo !== null ? "history" : "insufficient";
        const scenario = basis === "history" ? ws! + (wo! - ws!) * (n / (n + 2)) : null;
        ww.push({ id: c.id, name: c.name, pos: c.pos, withShare: ws === null ? null : r(ws, 4), withGames: withG.length, withoutShare: wo === null ? null : r(wo, 4), withoutGames: n, scenario: scenario === null ? null : r(Math.min(scenario, 0.9), 4), scenarioBasis: basis });
      }
      p.withWithout = ww;
      p.teammateEvidenceVersion = 1;
      const ps = passers.filter((x) => String(x.receiver_id) === p.id);
      const tot = ps.reduce((a, x) => a + Number(x.targets), 0);
      p.passers = ps.filter((x) => x.passer_id).map((x) => ({ id: String(x.passer_id), name: String(x.name ?? x.passer_id), targets: Number(x.targets), share: r(Number(x.targets) / Math.max(1, tot), 3) })).sort((a, b) => b.targets - a.targets).slice(0, 4);
      const act = mine.filter((x) => x.active);
      const sum = (f: (x: PlayerWeek) => number) => act.reduce((a, x) => a + f(x), 0);
      const t = sum((x) => x.targets), rec = sum((x) => x.receptions), car = sum((x) => x.carries);
      p.profile = {
        adot: t ? r(sum((x) => x.airYards) / t, 1) : null,
        airShare: sum((x) => x.teamAirYards ?? 0) > 0 ? r(sum((x) => x.airYards) / sum((x) => x.teamAirYards ?? 0), 3) : null,
        targetShare: sum((x) => x.teamTargets ?? 0) > 0 ? r(t / sum((x) => x.teamTargets ?? 0), 3) : null,
        endZoneShare: sum((x) => x.teamEzTargets ?? 0) > 0 ? r(sum((x) => x.ezTargets) / sum((x) => x.teamEzTargets ?? 0), 3) : null,
        goalLineShare: sum((x) => x.teamInside5 ?? 0) > 0 ? r(sum((x) => x.inside5) / sum((x) => x.teamInside5 ?? 0), 3) : null,
        insideRunRate: car ? r(sum((x) => x.insideCarries) / car, 3) : null,
        explosiveRate: p.pos === "RB" ? (car ? r(sum((x) => x.explosiveRuns) / car, 3) : null) : rec ? r(sum((x) => x.explosiveRec) / rec, 3) : null,
        yacOverExpected: rec ? r((sum((x) => x.yac) - sum((x) => x.xyac)) / rec, 2) : null,
        successRate: car ? r(sum((x) => x.rushSuccess) / car, 3) : null,
        percentiles: {},
      };
    }
    // Percentiles within position (players with five or more active games).
    const metricKeys = ["adot", "airShare", "targetShare", "endZoneShare", "goalLineShare", "explosiveRate", "yacOverExpected", "successRate"] as const;
    const profiles: Record<string, Record<string, { id: string; name: string; team: string; v: number }[]>> = {};
    for (const pos of ["WR", "TE", "RB"]) {
      const group = [...players.values()].filter((p) => p.pos === pos && p.series.filter((x) => x.active).length >= 5);
      for (const k of metricKeys) {
        const vals = group.map((p) => p.profile[k]).filter((v): v is number => v !== null).sort((a, b) => a - b);
        if (vals.length < 10) continue;
        (profiles[pos] ??= {})[k] = group.filter((p) => p.profile[k] !== null).map((p) => ({ id: p.id, name: p.name, team: p.team, v: p.profile[k]! }));
        for (const p of group) {
          const v = p.profile[k];
          if (v === null) continue;
          p.profile.percentiles[k] = Math.round((100 * vals.filter((x) => x <= v).length) / vals.length);
        }
      }
    }

    // ---------------------------------------------------------------- watch, touchdowns
    const research_ = research.breakout.history2020to2025;
    const watch: WatchEntry[] = [];
    const signals: RoleSignal[] = [];
    for (const team of teamsPlaying.keys()) signals.push(...teamSignals(index, team, S, W));
    for (const sig of signals) {
      const cond = sig.kind === "conditional" ? (sig.displacers.every((d) => d.state === "ruled out" || d.state === "injured reserve") ? "conditionalStillOut" : "conditionalExpectedBack") : sig.kind;
      const ref = research_[cond];
      const pl = players.get(sig.id);
      // Breakout Watch looks forward: a player with no projection this week (injured reserve, ruled out, or not on the depth chart) is not a watch candidate.
      if (!pl) continue;
      const f = (stat: Counting) => pl?.forecast.find((d) => d.stat === stat)?.mean ?? null;
      watch.push({
        id: sig.id, name: sig.name, pos: sig.pos, team: sig.team, kind: sig.kind, recent: r(sig.recent, 4), earlier: r(sig.earlier, 4), rise: r(sig.rise, 4),
        series: sig.series.map((x) => ({ week: x.week, share: r(x.share, 4), missing: x.missing })),
        displacers: sig.displacers.map((d) => ({ name: d.name, share: r(d.share, 4), missed: d.missed, state: d.state })),
        kept: ref ? r(ref.kept, 3) : NaN, keptCi: ref ? [r(ref.keptCi[0]!, 3), r(ref.keptCi[1]!, 3)] : [NaN, NaN],
        forecastTargets: f("targets"), forecastCarries: f("carries"),
        context: contextFor(sig),
      });
      if (pl) {
        pl.findings.push({ id: `role-${cond}`, weight: 60 + Math.abs(sig.rise) * 100, values: { recent: r(sig.recent * 100, 1), earlier: r(sig.earlier * 100, 1), kept: ref ? Math.round(ref.kept * 100) : 0, teammate: sig.displacers[0]?.name ?? "", state: sig.displacers[0]?.state ?? "" } });
      }
    }
    const tds = tdCheck(index, tdRates(weeks.filter((x) => x.season < S)), S, W).filter((t) => Math.abs(t.diff) >= 1.5 && teamsPlaying.has(t.team))
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff)).slice(0, 24).map((t) => ({ ...t, expected: r(t.expected, 2), diff: r(t.diff, 2) }));
    for (const t of tds) players.get(t.id)?.findings.push({ id: t.diff > 0 ? "td-above" : "td-below", weight: 40 + Math.abs(t.diff) * 5, values: { tds: t.tds, expected: r(t.expected, 1), games: t.games } });

    // ---------------------------------------------------------------- teams
    const teamArtifacts: TeamIntel[] = [];
    for (const [team, game] of teamsPlaying) {
      const opp = game.opponent;
      const anyPlayer = [...players.values()].find((p) => p.team === team);
      const ctx = anyPlayer ? ctxs.get(`${game.gameId}|${anyPlayer.id}`) : undefined;
      const o = off.find((x) => String(x.team) === team);
      // Opponent's pass rushers: season pressures and the defense's pressure rate with and without each.
      const oppDefenders = defenders.filter((d) => String(d.team) === opp).sort((a, b) => Number(b.pressures) - Number(a.pressures)).slice(0, 3);
      const totalPressure = defenders.filter((d) => String(d.team) === opp).reduce((a, d) => a + Number(d.pressures), 0);
      const oppGames = defGames.filter((g2) => String(g2.defense) === opp);
      const dIntel: DefenderIntel[] = oppDefenders.map((d) => {
        const id = String(d.gsis_id);
        const withG = oppGames.filter((g2) => rosterStatus.get(`${id}|${g2.week}`) === "ACT");
        const withoutG = oppGames.filter((g2) => rosterStatus.get(`${id}|${g2.week}`) !== "ACT");
        const rate = (l: DefRow[]) => { const db_ = l.reduce((a, x) => a + Number(x.dropbacks), 0); return db_ ? r(l.reduce((a, x) => a + Number(x.pressures), 0) / db_, 3) : null; };
        const inj = injuryNow.get(id);
        return {
          id, name: String(d.name ?? id), pos: String(d.pos ?? ""), pressures: Number(d.pressures), share: r(Number(d.pressures) / Math.max(1, totalPressure), 3), games: Number(d.games),
          status: inj?.report ? String(inj.report) : rosterStatus.get(`${id}|${W}`) ?? null, withRate: rate(withG), withoutRate: withoutG.length ? rate(withoutG) : null, withoutGames: withoutG.length,
        };
      });
      const qbs = [...players.values()].filter((p) => p.team === team && p.pos === "QB").map((p) => {
        const mineQ = qbGames.filter((q) => String(q.gsis_id) === p.id && String(q.team) === team);
        const last = mineQ.sort((a, b) => Number(b.week) - Number(a.week))[0];
        return {
          id: p.id, name: p.name, role: p.qbRole ?? "backup", status: p.status.report ?? p.status.roster, lastShare: last ? r(Number(last.dropback_share), 3) : null,
          exits: mineQ.filter((q) => q.left_early && q.started).map((q) => ({ week: Number(q.week), kind: String(q.exit_kind), share: r(Number(q.dropback_share), 3) })).sort((a, b) => a.week - b.week),
        };
      });
      const events: TeamIntel["events"] = [];
      const teamRows = byTeam.get(team) ?? [];
      const lastWeek = Math.max(0, ...teamRows.map((x) => x.week));
      const ids = new Set(teamRows.map((x) => x.id));
      for (const id of ids) {
        const rowsP = teamRows.filter((x) => x.id === id);
        const last = rowsP.find((x) => x.week === lastWeek);
        const now = statusRow.get(id);
        const p0 = rowsP[0]!;
        const activeShare = share(rowsP.filter((x) => x.active));
        const relevant = p0.pos === "QB" ? qbGames.some((q) => String(q.gsis_id) === id && Number(q.dropback_share) >= 0.3) : (activeShare ?? 0) >= 0.08;
        if (!relevant) continue;
        const inj = injuryNow.get(id);
        const base = { id, name: p0.name, pos: p0.pos };
        const flagged = injuryDesignated.has(id);
        if (last && !last.active && now && now.team === team && now.rosterStatus === "ACT" && flagged && !inj?.report) events.push({ kind: "unresolved", ...base, detail: { missedWeek: lastWeek, injury: last.injury ?? "" } });
        else if (last && !last.active && now && now.team === team && now.rosterStatus === "ACT" && !flagged && !(inj?.report === "Out" || inj?.report === "Doubtful")) events.push({ kind: "returning", ...base, detail: { missedWeek: lastWeek, injury: last.injury ?? "" } });
        else if (now?.rosterStatus === "RES" && rowsP.some((x) => x.active && x.week >= lastWeek - 3)) events.push({ kind: "ir", ...base, detail: { lastActive: Math.max(...rowsP.filter((x) => x.active).map((x) => x.week)) } });
        else if (inj?.report === "Out" || inj?.report === "Doubtful") events.push({ kind: "out", ...base, detail: { injury: String(inj.injury ?? "") } });
        else if (inj?.report === "Questionable") events.push({ kind: "questionable", ...base, detail: { injury: String(inj.injury ?? "") } });
      }
      const starter = qbs.find((q) => q.role === "starter");
      const next = qbs.find((q) => q.role === "next");
      if (next) events.push({ kind: "qb-change", id: next.id, name: next.name, pos: "QB", detail: { replacing: starter?.name ?? "" } });
      teamArtifacts.push({
        team, opponent: opp, home: game.home, kickoff: game.kickoff, season: S, week: W,
        rating: r(ctx?.teamRating ?? 0, 1), oppRating: r(ctx?.oppRating ?? 0, 1), expMargin: r(ctx?.expMargin ?? 0, 1), proe: ctx?.proe === null || ctx?.proe === undefined ? null : r(ctx.proe, 1),
        offense: { neutralPassRate: o && Number(o.np) > 0 ? r(Number(o.nd) / Number(o.np), 3) : null, pressureAllowed: o && Number(o.db) > 0 ? r(Number(o.pr) / Number(o.db), 3) : null, plays: o ? r(Number(o.plays), 1) : null },
        defense: Object.keys(defMetrics).map((m) => rank(m, opp)),
        defenders: dIntel, quarterbacks: qbs, events,
        players: [],
      });
    }
    // Player matchups and findings that need the team view.
    for (const t of teamArtifacts) {
      const ev = new Map(t.events.map((e) => [e.id, e]));
      for (const p of players.values()) {
        if (p.team !== t.team) continue;
        const keys = p.pos === "RB" ? ["runEpaInside", "runEpaOutside", "explosiveRunRate", "rbTargetEpa"] : p.pos === "WR" ? ["wrEpa", "deepEpa", "shortEpa", "pressureRate"] : p.pos === "TE" ? ["teEpa", "shortEpa", "passEpa"] : ["pressureRate", "passEpa", "deepEpa"];
        p.matchup = t.defense.filter((d) => keys.includes(d.key));
        for (const w of p.withWithout) {
          const e = ev.get(w.id);
          if (e && (e.kind === "returning" || e.kind === "out" || e.kind === "ir") && w.withoutGames >= 1 && w.withShare !== null && w.withoutShare !== null) {
            p.findings.push({ id: `teammate-${e.kind}`, weight: 70 + Math.abs(w.withoutShare - w.withShare) * 200, values: { teammate: w.name, withShare: r(w.withShare * 100, 1), withGames: w.withGames, withoutShare: r(w.withoutShare * 100, 1), withoutGames: w.withoutGames } });
          }
        }
        for (const d of t.defenders) {
          if (d.share >= 0.2 && d.withRate !== null && (d.status === "ACT" || d.status === "Out" || d.status === "RES")) {
            if (p.pos === "QB") p.findings.push({ id: d.status === "ACT" ? "rusher-present" : "rusher-absent", weight: 35 + d.share * 50, values: { defender: d.name, share: Math.round(d.share * 100), withRate: r((d.withRate ?? 0) * 100, 1), withoutRate: d.withoutRate === null ? -1 : r(d.withoutRate * 100, 1), withoutGames: d.withoutGames, team: t.opponent } });
          }
        }
        if (p.pos === "QB") {
          const recent = p.series.length ? null : null;
          void recent;
          const q = t.quarterbacks.find((x) => x.id === p.id);
          const lastTwo = qbGames.filter((x) => String(x.gsis_id) === p.id).sort((a, b) => Number(b.week) - Number(a.week)).slice(0, 2);
          if (q?.role === "starter" && lastTwo.length === 2 && lastTwo.every((x) => x.exit_kind === "blowout" || Number(x.garbage_dropbacks) > 0 || Math.abs(Number(x.margin_at_last_play)) >= 14) && lastTwo.every((x) => Number(x.dropback_share) >= 0.85)) {
            p.findings.push({ id: "qb-script", weight: 90, values: { dropbacks: lastTwo.map((x) => Number(x.dropbacks)).join(" and "), share: Math.round(100 * Math.min(...lastTwo.map((x) => Number(x.dropback_share)))), margin: Math.round(Math.max(...lastTwo.map((x) => Math.abs(Number(x.margin_at_last_play))))) } });
          }
          if (q?.role === "next") p.findings.push({ id: "qb-next", weight: 95, values: { replacing: String(t.events.find((e) => e.kind === "qb-change")?.detail.replacing ?? "") } });
        }
        const rb = p.matchup.find((m) => m.key === "runEpaInside");
        if (p.pos === "RB" && rb && p.profile.insideRunRate !== null && p.profile.insideRunRate >= 0.55) p.findings.push({ id: "run-inside", weight: 30 + Math.abs(16 - rb.leagueRank), values: { inside: Math.round(p.profile.insideRunRate * 100), rank: rb.leagueRank, teams: rb.teams, team: t.opponent } });
        p.findings.sort((a, b) => b.weight - a.weight);
        t.players.push(p);
      }
      t.players.sort((a, b) => (b.forecast[0]?.mean ?? 0) - (a.forecast[0]?.mean ?? 0));
    }

    const throughWeek = Math.max(...h.teams.filter((t) => t.season === S && t.final).map((t) => t.week));
    const validation = Object.entries(research.validation.decisions).map(([stat, d]) => {
      const t = d.tests.find((x) => x.candidate === d.published) ?? d.tests[0]!;
      return { stat: stat as Counting, published: d.published, baseline: d.bestBaseline, against: t?.against ?? d.bestBaseline, gain: d.published === d.bestBaseline ? 0 : t?.logScoreDiff ?? 0, ci: t?.ci95 ?? [0, 0], pitMax: t?.pitMaxDeviation ?? 0 };
    });
    // Discover: personnel changes league-wide, and the players whose projection the context moved most from a recent-role baseline.
    const keyStat = (pos: string): Counting => (pos === "QB" ? "passingYards" : pos === "RB" ? "rushingYards" : "receivingYards");
    const movers = [...players.values()].flatMap((p) => {
      if (!["QB", "RB", "WR", "TE"].includes(p.pos) || p.qbRole === "backup" || p.status.roster === "RES" || p.status.report === "Out") return [];
      const stat = keyStat(p.pos), d = p.forecast.find((x) => x.stat === stat), base = p.steps[0]?.means[stat];
      const top = supported(p).sort((a, b) => b.weight - a.weight)[0] ?? null;
      // Only players a reader would start or follow: a real role, and a finding that explains the move.
      if (!d || !base || !top || d.mean < (p.pos === "QB" ? 150 : 35)) return [];
      return [{ id: p.id, name: p.name, pos: p.pos, team: p.team, opponent: p.opponent, home: p.home, kickoff: p.kickoff, stat, mean: r(d.mean, 1), q10: d.q10, q90: d.q90, lo80: d.lo80, hi80: d.hi80, base: r(base, 1), finding: top, weight: top.weight }];
    }).sort((a, b) => b.weight - a.weight).slice(0, 10).map((m) => ({ ...m, weight: undefined })).map(({ weight, ...m }) => (void weight, m));
    const events = teamArtifacts.flatMap((t) => t.events.filter((e) => e.kind !== "questionable").map((e) => ({ team: t.team, kind: e.kind, id: e.id, name: e.name, pos: e.pos, detail: e.detail, opponent: t.opponent, kickoff: t.kickoff })));
    const week: IntelWeek = {
      headlines: { events, movers },
      season: S, week: W, generatedAt: (o.now ?? new Date()).toISOString(), dataThroughWeek: throughWeek, model: frozen.model, protocol: frozen.protocol,
      injuryReport: { week: reportTeams.length ? W : null, teams: reportTeams }, attribution: "Data: nflverse (nflfastR play-by-play, NFL injury reports and rosters), CC-BY-4.0",
      teams: teamArtifacts.map((t) => ({ team: t.team, opponent: t.opponent, home: t.home, kickoff: t.kickoff, expMargin: t.expMargin })).sort((a, b) => a.kickoff - b.kickoff || a.team.localeCompare(b.team)),
      watch: watch.sort((a, b) => Math.abs(b.rise) - Math.abs(a.rise)),
      league: {
        defense: Object.fromEntries(Object.keys(defMetrics).map((k) => [k, Object.fromEntries(def.map((d) => [String(d.defense), r(k === "pressureRate" ? -defMetrics[k]!(d) : defMetrics[k]!(d), 4)]))])),
        profiles,
      },
      touchdowns: tds,
      research: {
        persistence: Object.fromEntries(Object.entries(research_).map(([k, v]) => [k, { n: v.n, kept: r(v.kept, 3), keptCi: v.keptCi.map((x) => r(x, 3)), residual: r(v.residual, 4), residualCi: v.residualCi.map((x) => r(x, 4)) }])),
        tdLater: { above: research.breakout.touchdownRegression.aboveByTwoOrMore.laterTdsAboveExpectedPerGame, below: research.breakout.touchdownRegression.belowByTwoOrMore.laterTdsAboveExpectedPerGame, nAbove: research.breakout.touchdownRegression.aboveByTwoOrMore.n, nBelow: research.breakout.touchdownRegression.belowByTwoOrMore.n },
        validation,
        holdout: (["holdoutA", "holdoutB"] as const).flatMap((period) => Object.entries((research.holdout[period] ?? {}) as Record<string, Research["validation"]["decisions"][string] & { summary?: Record<string, { n: number; logScore: number; mae: number; c80: number }> }>).map(([stat, d]) => {
          const pub = frozen.published[stat as Counting];
          const t = d.tests.find((x) => x.candidate === pub);
          const actual = d.summary?.[pub], baseline = d.summary?.[d.bestBaseline];
          const valid = actual && baseline && [actual.n,actual.mae,baseline.mae,actual.logScore,baseline.logScore,actual.c80].every(Number.isFinite) && actual.n === baseline.n && actual.n > 0;
          return { stat: stat as Counting, period: period === "holdoutA" ? "2025" : `${S} weeks 1-14`, pitMax: t?.pitMaxDeviation ?? 0, gain: t?.logScoreDiff ?? 0, ...(t ? { comparator:t.against } : {}), ...(valid ? { sample:actual.n, mae:actual.mae, baselineMae:baseline.mae, coverage80:actual.c80, baselineLogGain:r(actual.logScore-baseline.logScore,4) } : {}) };
        })),
      },
    };
    return { week, teams: teamArtifacts, freeze, promoted };
  } finally {
    db.closeSync();
  }
}

function round(m: Partial<Record<Counting, number>>) {
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r(v!, 2)])) as Partial<Record<Counting, number>>;
}

export type { Finding };
