import type { GamePrediction } from "@/lib/game/types";
import { COUNTING, type StatLine } from "@/lib/independent/types";
import {
  positionFeatures,
  savedScore,
  type Side,
} from "@/lib/research/position";
import {
  makeTrial,
  trialModels,
  components,
  trialGrades,
  type Trial,
} from "@/lib/research/position-ledger";
import { radarGame, radarHistory } from "@/lib/research/radar-history";
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
  renameSync,
  linkSync,
  unlinkSync,
} from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { forecastBlocked } from "@/lib/independent/personnel";
import { duck, rows, lit } from "@/lib/history/duck";
import { loadGameInputs } from "@/lib/game/load";
import { historyDir } from "@/lib/history/acquire";
import { eligible } from "@/lib/game/discrete";
import {
  learnYield,
  workload,
  measure,
  outcome,
  volumeKeys,
  type Evaluation,
} from "@/lib/research/pulse";
import {
  stats,
  gradeRadar,
  freezeRadar,
  type Box,
} from "@/lib/research/phase2/weekly";
import {
  buildPersonnel,
  unavailable,
  type PersonnelFact,
} from "@/lib/independent/personnel";

import {
  usageFeatures,
  type Extras,
  type RolePick,
} from "@/lib/research/usage";
import usage from "@/lib/research/usage-v1.json";
import { passingFeatures, type PassTeam } from "@/lib/research/passing";
import {
  qbStats,
  qbFeatures,
  predictQb,
  readQbLine,
  blendVersion,
  blendQb,
  pairedQbGrades,
  type QbPick,
} from "@/lib/research/qb-context";
import qbModel from "@/lib/research/qb-context-v1.json";
import passing from "@/lib/research/passing-v2.json";
import { ridgePrediction } from "@/lib/research/phase2/regression";
const root = ".huddlemark-local/players/";
const read = <T>(f: string): T =>
  JSON.parse(
    gunzipSync(readFileSync(root + f), {
      maxOutputLength: 8 * 1024 ** 2,
    }).toString(),
  );
const hash = (f: string) =>
  createHash("sha256").update(readFileSync(f)).digest("hex");
// An explicit first lock on hash-verified recent sources. Do not advance the personnel clock.
const contextOnly = process.argv[2] === "lock-qb";
const positionOnly = process.argv[2] === "lock-position";
const renderOnly = positionOnly || contextOnly || process.argv[2] === "render";
const now = Date.now(),
  at = renderOnly
    ? read<{ at: string }>("report.gz").at
    : new Date(now).toISOString();
function write(f: string, data: unknown, replace = false) {
  const bytes = gzipSync(JSON.stringify(data));
  if (
    bytes.length > 1024 ** 2 ||
    readdirSync(root).reduce((s, p) => s + statSync(root + p).size, 0) +
      bytes.length >
      24 * 1024 ** 2
  )
    throw Error("Player storage limit");
  const tmp = root + "writing.tmp";
  writeFileSync(tmp, bytes, { mode: 0o600 });
  if (replace) renameSync(tmp, root + f);
  else {
    linkSync(tmp, root + f);
    unlinkSync(tmp);
  }
}
type Lock = Omit<Evaluation, "actual"> & {
  game: string;
  player: string;
  team: string;
  kick: number;
  issued: number;
  id: string;
  name: string;
};
type Graded = Lock & { actual: number | "inactive" };
type Team = Box & Partial<Extras> & { name: string };
type Radar = Parameters<typeof gradeRadar>[0];
const raw = (k: string) =>
  k === "interceptions"
    ? "passing_interceptions"
    : k.replace(/[A-Z]/g, (m) => "_" + m.toLowerCase());
const value = (b: Box, k: string) => b[raw(k) as keyof typeof stats];
const key = (g: string, t: string) => g + "|" + t;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const skill = (b: Box) => ["QB", "RB", "TE", "FB", "WR"].includes(b.pos);
async function main() {
  const path = ".huddlemark-local/score-v1/schedule.parquet";
  const files = ["stats_team", "stats_player", "injuries", "weekly_rosters"];
  const sources = [path, ...files.map((x) => root + x + ".parquet")];
  if (
    !renderOnly &&
    sources.some((f) => Math.abs(now - statSync(f).mtimeMs) > 600000)
  )
    throw Error("Stale input");
  const hashes = sources.map(hash);
  if (
    renderOnly &&
    JSON.stringify(hashes) !==
      JSON.stringify(read<{ hashes: string[] }>("report.gz").hashes)
  )
    throw Error("Cannot render changed sources");
  if (
    hash(root + "radar.json") !==
    "84eb205aa0b62dbaac3d0a61dfe05f02aa3d872264ead9c22bdd37620e243465"
  )
    throw Error("Radar lock mismatch");
  // Offline first issue only from the verified same-day collector inputs.
  if (
    (positionOnly || contextOnly) &&
    !(now >= Date.parse(at) && now - Date.parse(at) < 12 * 3600000)
  )
    throw Error("Player lock needs a recent collection");
  const { games } = await loadGameInputs(historyDir(), path);
  const season = games.filter((g) => g.season === 2026);
  const db = await duck();
  const table = (f: string) =>
    "read_parquet(" + lit(root + f + ".parquet") + ")";
  const cols =
    "game_id game,season::int as season,week::int as week,team,opponent_team opponent," +
    Object.keys(stats).join(",");
  const teams = await rows<Team & PassTeam>(
    db,
    `select ${cols},sacks_suffered,passing_epa,passing_air_yards,passing_first_downs from ${table("stats_team")} where season_type in ('REG','POST') and season=2026 order by week`,
  );
  const boxes = await rows<Team>(
    db,
    `select ${cols},receiving_air_yards,receiving_yards_after_catch,receiving_epa,receiving_first_downs,rushing_epa,rushing_first_downs,player_id as player,player_display_name as name,position pos from ${table("stats_player")} where season_type in ('REG','POST') and season=2026 and player_id is not null order by week,team,player_id`,
  );
  const roster = await rows<PersonnelFact>(
    db,
    `select r.week::int as week,r.team,r.gsis_id as id,r.full_name as name,r.position,r.status roster,i.report_status as report,i.practice_status as practice,i.report_primary_injury as injury from ${table("weekly_rosters")} r left join ${table("injuries")} i using(season,week,team,gsis_id) where r.season=2026 and r.game_type<>'PRE' and r.position in ('QB','RB','WR','TE','FB') and r.gsis_id is not null`,
  );
  // A club can declare only defenders or linemen inactive. Don't lose
  // the whole offensive history when that happens.
  const rosterFinal = new Set(
    (
      await rows<{ week: number; team: string }>(
        db,
        `select distinct week::int as week,team from ${table("weekly_rosters")} where season=2026 and game_type<>'PRE' and status='INA'`,
      )
    ).map((r) => key(String(r.week), r.team)),
  );
  db.closeSync();
  const by = new Map<string, Team[]>(),
    facts = new Map<string, PersonnelFact[]>();
  for (const b of boxes) {
    const k = key(b.game, b.team);
    if (!by.has(k)) by.set(k, []);
    by.get(k)!.push(b);
  }
  for (const r of roster) {
    const k = key(String(r.week), r.team);
    if (!facts.has(k)) facts.set(k, []);
    facts.get(k)!.push(r);
  }
  const side = (w: number, t: string) => facts.get(key(String(w), t)) ?? [];
  const players = (t: Team) => by.get(key(t.game, t.team)) ?? [];
  const done = new Set(
    season
      .filter(
        (g) =>
          g.homeScore !== null &&
          g.awayScore !== null &&
          g.kickoff + 8 * 3600000 < now,
      )
      .map((g) => g.gameId),
  );
  const complete = teams.filter(
    (t) =>
      done.has(t.game) &&
      players(t).length &&
      new Set(players(t).map((p) => p.player)).size === players(t).length &&
      volumeKeys.every(
        (k) =>
          Number.isFinite(t[k]) && t[k] === sum(players(t).map((b) => b[k])),
      ),
  );
  const valid = new Set(complete.map((t) => key(t.game, t.team)));
  const usable = boxes.filter(
    (b) => valid.has(key(b.game, b.team)) && skill(b),
  );
  const locks = read<Lock[]>("locks.gz");
  if (
    locks.length !== 7640 ||
    new Set(locks.map((l) => l.id)).size !== locks.length
  )
    throw Error("Invalid baseline");
  const prior = JSON.parse(readFileSync(root + "radar.json", "utf8")) as {
    predictions: Radar;
  } & Parameters<typeof freezeRadar>[2];
  const week =
    season
      .filter((g) => g.kickoff > now && g.homeScore === null)
      .sort((a, b) => a.kickoff - b.kickoff)[0]?.week ?? Math.max(...season.map((g) => g.week));
  const recent = roster
    .filter((r) => r.week === week)
    .map((r) => {
      const g = season.find(
        (g) => g.week === week && (g.home === r.team || g.away === r.team),
      );
      return {
        ...r,
        gameId: g?.gameId ?? "",
        final: !g || g.kickoff <= now,
        active: false,
      };
    });
  const personnel = buildPersonnel(recent, 2026, week, at, at);
  personnel.injuryTeams = [
    ...new Set(recent.filter((r) => r.report || r.practice).map((r) => r.team)),
  ];
  personnel.injuryRows = recent.filter((r) => r.report || r.practice).length;
  const membership = Object.values(personnel.current).map((p) => ({
    ...p,
    team: p.team === "LAR" ? "LA" : p.team,
  }));
  const radar = [prior.predictions];
  const second = "radar16.gz";
  if (
    !renderOnly &&
    week === 16 &&
    !existsSync(root + second) &&
    new Set(complete.filter((t) => t.week === 15).map((t) => t.team)).size ===
      32
  ) {
    const schedule = season
      .filter((g) => g.week >= 16)
      .flatMap((g) =>
        [g.away, g.home].map((team) => ({
          team,
          game: g.gameId,
          dayStart: Math.floor(g.kickoff / 86400000) * 86400000,
          season: g.season,
          week: g.week,
        })),
      );
    const next = freezeRadar(
      usable.filter((b) => b.week < 16),
      schedule,
      prior,
      now,
    );
    if (next.length) write(second, { at, hashes, next });
  }
  if (existsSync(root + second)) radar.push(read<{ next: Radar }>(second).next);
  const model = "workload-v1";
  const latest = new Map<string, { at: string; scores: Graded[] }>();
  for (const name of readdirSync(root).filter((n) =>
    n.endsWith(".grades.gz"),
  )) {
    const revision = read<{ at: string; scores: Graded[] }>(name);
    const id = revision.scores[0]!.game;
    if (!latest.has(id) || latest.get(id)!.at < revision.at)
      latest.set(id, revision);
  }
  const learned = learnYield(
    [...latest.values()].flatMap((r) =>
      r.scores.map((s) => ({ ...s, observed: Date.parse(r.at) })),
    ),
    now,
  );
  const board: import("@/lib/read/pulse").WeeklyPick[] = [];
  const alternatives: import("@/lib/read/pulse").WeeklyPick[] = [];
  const scenarios = new Map<string, { peer: string; gain: number }>();
  const alternate = "availability-v1";
  for (const g of season) {
    const f = g.gameId + ".pick.gz";
    const alternative = g.gameId + ".availability.gz";
    if (
      renderOnly ||
      g.week !== week ||
      g.homeScore !== null ||
      g.awayScore !== null ||
      !eligible(Date.now(), g.kickoff) ||
      existsSync(root + alternative)
    )
      continue;
    const pool = complete.filter((t) => t.week < week);
    const avg = (s: string) => sum(pool.map((t) => value(t, s))) / pool.length;
    const priorVolume = {
      attempts: avg("attempts"),
      carries: avg("carries"),
      targets: avg("targets"),
    };
    const rates = {
      attempts: avg("passingYards") / priorVolume.attempts,
      carries: avg("rushingYards") / priorVolume.carries,
      targets: avg("receivingYards") / priorVolume.targets,
    };
    const teams = [g.away, g.home].map((team) => {
      const past = pool.filter((t) => t.team === team),
        opp = team === g.away ? g.home : g.away;
      const need = season.filter(
        (t) =>
          t.week < week &&
          t.homeScore !== null &&
          [t.home, t.away].includes(team),
      );
      if (past.length < 5 || past.length !== need.length) return null;
      const roster = membership.filter((p) => p.team === team);
      const input = roster.map((r) => ({
        id: r.id,
        name: r.name,
        pos: r.position,
        allowed:
          r.roster === "ACT" &&
          !forecastBlocked(
            personnel,
            { playerId: r.id, name: r.name, team: r.team },
            2026,
            week,
          ),
        history: past.map((t) => {
          const b = players(t).find((p) => p.player === r.id);
          return {
            attempts: b?.attempts ?? 0,
            carries: b?.carries ?? 0,
            targets: b?.targets ?? 0,
            passingYards: b?.passing_yards ?? 0,
            rushingYards: b?.rushing_yards ?? 0,
            receivingYards: b?.receiving_yards ?? 0,
          };
        }),
      }));
      const result = workload(
        input,
        past,
        pool.filter((t) => t.opponent === opp),
        priorVolume,
        rates,
      );
      // Retain a returning player's recent active opportunities. An active zero counts.
      const active = input
        .map((r) => ({
          ...r,
          history: r.history.filter((_, i) => {
            const match = past[i]!;
            const member = side(match.week, team).find((b) => b.id === r.id);
            return (
              member?.roster === "ACT" ||
              players(match).some((b) => b.player === r.id)
            );
          }),
        }))
        .filter((r) => r.history.length || r.pos === "QB");
      const project = (group: typeof active) =>
        workload(
          group,
          past,
          pool.filter((t) => t.opponent === opp),
          priorVolume,
          rates,
          true,
        );
      const adjusted = project(active);
      if (
        !volumeKeys.every(
          (k) =>
            Math.abs(
              sum(adjusted.picks.map((p) => p.stats[k] ?? 0)) -
                adjusted.budget[k],
            ) < 1e-6,
        )
      )
        return null;
      const effects = [];
      for (const peer of active.filter(
        (r) =>
          !r.allowed &&
          unavailable(roster.find((m) => m.id === r.id)) &&
          r.history.slice(-3).some((b) => b.targets + b.carries >= 3) &&
          past.slice(-3).some((t) => players(t).some((b) => b.player === r.id)),
      )) {
        const restored = project(
          active.map((r) => (r === peer ? { ...r, allowed: true } : r)),
        );
        for (const pick of adjusted.picks) {
          const other = restored.picks.find((p) => p.id === pick.id);
          if (!other) continue;
          const gain =
            (pick.stats.targets ?? 0) +
            (pick.stats.carries ?? 0) -
            (other.stats.targets ?? 0) -
            (other.stats.carries ?? 0);
          if (gain >= 0.5) effects.push({ id: pick.id, peer: peer.name, gain });
        }
      }
      const shift = workload(
        active,
        past,
        pool.filter((t) => t.opponent === opp),
        priorVolume,
        rates,
        true,
        input,
      );
      if (
        Math.abs(
          sum(shift.picks.map((p) => p.stats.carries ?? 0)) -
            shift.budget.carries,
        ) >= 1e-6
      )
        return null;
      return { team, ...result, roster, adjusted, effects, shift };
    });
    if (teams.some((t) => !t)) continue;
    const picks = teams.flatMap((t) =>
      t!.picks.flatMap((p) =>
        Object.entries(p.stats).map(([stat, mean]) => ({
          id: [model, g.gameId, p.id, stat].join("/"),
          game: g.gameId,
          player: p.id,
          name: p.name,
          stat,
          team: t!.team,
          issued: now,
          kick: g.kickoff,
          mean,
          model,
        })),
      ),
    );
    const challenger = picks.flatMap((p) =>
      learned[p.stat]
        ? [
            {
              ...p,
              id: "yield/" + p.id,
              model: "yield-v1",
              mean: p.mean * learned[p.stat]!.factor,
            },
          ]
        : [],
    );
    const adjustedPicks = teams.flatMap((t) =>
      t!.adjusted.picks.flatMap((p) =>
        Object.entries(p.stats).map(([stat, mean]) => ({
          id: [alternate, g.gameId, p.id, stat].join("/"),
          game: g.gameId,
          player: p.id,
          name: p.name,
          stat,
          team: t!.team,
          issued: now,
          kick: g.kickoff,
          mean,
          model: alternate,
        })),
      ),
    );
    if (!eligible(Date.now(), g.kickoff)) continue;
    write(alternative, {
      at,
      hashes,
      model: alternate,
      picks: adjustedPicks,
      shift: teams.flatMap((t) =>
        t!.shift.picks.flatMap((p) =>
          Object.entries(p.stats)
            .filter(([stat]) => stat === "carries" || stat === "rushingYards")
            .map(([stat, mean]) => ({
              id: ["carry-shift-v1", g.gameId, p.id, stat].join("/"),
              game: g.gameId,
              player: p.id,
              name: p.name,
              team: t!.team,
              issued: now,
              kick: g.kickoff,
              stat,
              mean,
              model: "carry-shift-v1",
            })),
        ),
      ),
      effects: teams.flatMap((t) => t!.effects),
      inputs: teams.map((t) => t!.roster),
    });
    if (
      existsSync(root + f) ||
      teams.some((t) =>
        volumeKeys.some(
          (k) =>
            Math.abs(
              sum(t!.picks.map((p) => p.stats[k] ?? 0)) - t!.budget[k],
            ) >= 1e-6,
        ),
      )
    )
      continue;
    write(f, {
      at,
      model,
      hashes,
      teams,
      learned,
      picks: [...picks, ...challenger],
    });
  }
  // One independent, append-only forecast per clear returning lead. No fallback depth chart guesses.
  const passLocks: Lock[] = [];
  for (const game of season.filter((g) => g.week >= 15)) {
    const path = game.gameId + "." + passing.version + ".gz";
    if (
      !existsSync(root + path) &&
      !renderOnly &&
      game.week === week &&
      game.homeScore === null &&
      game.awayScore === null &&
      eligible(Date.now(), game.kickoff)
    ) {
      const inputs = [];
      const picks: Lock[] = [];
      for (const team of [game.away, game.home]) {
        const opponent = team === game.home ? game.away : game.home;
        const prior = complete.filter((t) => t.week < week);
        if (
          prior.filter((t) => t.team === team || t.team === opponent).length !==
          season
            .filter((g) => g.week < week && g.homeScore !== null)
            .reduce(
              (n, g) =>
                n +
                Number([team, opponent].includes(g.home)) +
                Number([team, opponent].includes(g.away)),
              0,
            )
        )
          continue;
        const f = passingFeatures(
          prior,
          usable,
          team,
          opponent,
          week,
          team === game.home,
        );
        if (!f) continue;
        const r = membership.find(
          (m) => m.team === team && m.id === f.lead.player,
        );
        if (
          !r ||
          r.roster !== "ACT" ||
          r.report === "Doubtful" ||
          forecastBlocked(
            personnel,
            { playerId: r.id, name: r.name, team },
            2026,
            week,
          )
        )
          continue;
        const mean = ridgePrediction(passing.model, f.x);
        if (!Number.isFinite(mean) || mean < 0) continue;
        inputs.push({
          team,
          player: r.id,
          x: f.x,
          report: r.report,
          practice: r.practice,
        });
        picks.push({
          id: [passing.version, game.gameId, r.id, "passingYards"].join("/"),
          team,
          game: game.gameId,
          player: r.id,
          name: r.name,
          model: passing.version,
          stat: "passingYards",
          kick: game.kickoff,
          issued: now,
          mean,
        });
      }
      if (picks.length && eligible(Date.now(), game.kickoff))
        write(path, {
          at: new Date(now).toISOString(),
          sourceAt: at,
          hashes,
          passing,
          inputs,
          picks,
        });
    }
    if (existsSync(root + path))
      passLocks.push(...read<{ picks: Lock[] }>(path).picks);
  }
  locks.push(...passLocks);
  // The skill-position challenger and its five-game evidence share one immutable lock.
  const roles: RolePick[] = [];
  const past = complete.filter((t) => t.week < week);
  for (const g of season.filter((g) => g.week >= 15)) {
    const file = g.gameId + "." + usage.version + ".gz";
    if (
      !existsSync(root + file) &&
      !renderOnly &&
      g.week === week &&
      g.homeScore === null &&
      g.awayScore === null &&
      eligible(Date.now(), g.kickoff)
    ) {
      const picks: RolePick[] = [],
        inputs = [];
      for (const team of [g.away, g.home]) {
        const opponent = team === g.home ? g.away : g.home;
        const own = past.filter((t) => t.team === team);
        const expected = season.filter(
          (t) => t.week < week && t.homeScore !== null && t.awayScore !== null,
        );
        if (
          [team, opponent].some(
            (code) =>
              past.filter((t) => t.team === code).length !==
              expected.filter((t) => [t.home, t.away].includes(code)).length,
          )
        )
          continue;
        for (const r of membership.filter(
          (m) => m.team === team && ["RB", "WR", "TE"].includes(m.position),
        )) {
          if (
            r.roster !== "ACT" ||
            r.report === "Doubtful" ||
            forecastBlocked(
              personnel,
              { playerId: r.id, name: r.name, team },
              2026,
              week,
            )
          )
            continue;
          const history = own.flatMap((t) => {
            const b = players(t).find((p) => p.player === r.id);
            if (
              !b &&
              !side(t.week, team).some(
                (p) => p.id === r.id && p.roster === "ACT",
              )
            )
              return [];
            return [
              {
                team,
                week: t.week,
                carries: b?.carries ?? 0,
                rushing_yards: b?.rushing_yards ?? 0,
                targets: b?.targets ?? 0,
                receptions: b?.receptions ?? 0,
                receiving_yards: b?.receiving_yards ?? 0,
                receiving_air_yards: b?.receiving_air_yards ?? 0,
                receiving_yards_after_catch:
                  b?.receiving_yards_after_catch ?? 0,
                receiving_epa: b?.receiving_epa ?? 0,
                receiving_first_downs: b?.receiving_first_downs ?? 0,
                rushing_epa: b?.rushing_epa ?? 0,
                rushing_first_downs: b?.rushing_first_downs ?? 0,
              },
            ];
          });
          const f = usageFeatures(
            past,
            history,
            team,
            opponent,
            week,
            r.position,
            g.home === team,
          );
          if (!f) continue;
          const stat = f.stat;
          const mean = Math.max(0, ridgePrediction(usage.models[stat], f.x));
          if (!Number.isFinite(mean)) continue;
          inputs.push({
            team,
            player: r.id,
            x: f.x,
            report: r.report,
            practice: r.practice,
          });
          picks.push({
            id: [usage.version, g.gameId, r.id, stat].join("/"),
            team,
            opponent,
            pos: r.position,
            game: g.gameId,
            player: r.id,
            name: r.name,
            model: usage.version,
            stat,
            kick: g.kickoff,
            issued: now,
            mean,
            history: f.history,
          });
        }
      }
      if (picks.length && eligible(Date.now(), g.kickoff))
        write(file, { at, hashes, usage, inputs, picks });
    }
    if (!existsSync(root + file)) continue;
    const frozen = read<{ picks: RolePick[] }>(file);
    for (const { history, pos, opponent, ...lock } of frozen.picks) {
      locks.push(lock);
      if (g.week !== week || g.kickoff !== lock.kick || lock.kick <= now)
        continue;
      const r = membership.find(
        (m) => m.team === lock.team && m.id === lock.player,
      );
      if (
        r &&
        r.roster === "ACT" &&
        r.report !== "Doubtful" &&
        !forecastBlocked(
          personnel,
          { playerId: r.id, name: r.name, team: r.team },
          2026,
          week,
        )
      )
        roles.push({ ...lock, history, pos, opponent, report: r.report });
    }
  }
  // One independent fantasy lock per game. Re-rendering cannot update a prior lock.
  const qbPicks: QbPick[] = [];
  for (const game of season.filter((g) => g.week >= 15)) {
    const file = game.gameId + "." + qbModel.version + ".gz";
    if (
      !existsSync(root + file) &&
      (!renderOnly || contextOnly) &&
      game.week === week &&
      game.homeScore === null &&
      game.awayScore === null &&
      eligible(Date.now(), game.kickoff)
    ) {
      const projections = [];
      for (const team of [game.away, game.home]) {
        const f = qbFeatures(game, team, season, complete, usable);
        if (!f) continue;
        const fact = membership.find(
          (m) => m.team === team && m.id === f.player,
        );
        if (
          !fact ||
          fact.position !== "QB" ||
          fact.roster !== "ACT" ||
          fact.report === "Doubtful" ||
          forecastBlocked(
            personnel,
            { playerId: fact.id, name: fact.name, team },
            2026,
            week,
          )
        )
          continue;
        const context = predictQb(qbModel.fit, f.x);
        if (
          !qbStats.every((k) => Number.isFinite(context[k])) ||
          context.attempts < 18
        )
          continue;
        const original = locks.filter(
          (l) =>
            l.model === "independent-v2.3" &&
            l.game === game.gameId &&
            l.kick === game.kickoff &&
            l.issued < now &&
            l.team === team &&
            l.player === f.player,
        );
        const base = readQbLine(original);
        if (original.length && (!base || base.attempts < 18)) continue;
        const pick: QbPick = {
          team,
          game: game.gameId,
          player: f.player,
          name: fact.name,
          opponent: team === game.home ? game.away : game.home,
          home: team === game.home,
          kick: game.kickoff,
          issued: now,
          starts: f.starts,
          model: base ? blendVersion : qbModel.version,
          stats: base ? blendQb(base, context) : context,
        };
        projections.push({
          pick,
          x: f.x,
          context,
          baselineIds: original.map((l) => l.id),
        });
      }
      if (projections.length && eligible(Date.now(), game.kickoff))
        write(file, {
          at: new Date(now).toISOString(),
          sourceAt: at,
          hashes,
          qbModel,
          projections,
        });
    }
    if (!existsSync(root + file)) continue;
    const saved = read<{ projections: { pick: QbPick }[] }>(file);
    for (const { pick } of saved.projections) {
      if (
        pick.game !== game.gameId ||
        pick.kick !== game.kickoff ||
        pick.issued >= pick.kick
      )
        continue;
      const { game: id, player, team, name, model, kick, issued } = pick;
      for (const stat of qbStats)
        locks.push({
          game: id,
          player,
          team,
          name,
          model,
          kick,
          issued,
          id: [model, id, player, stat].join("/"),
          stat,
          mean: pick.stats[stat],
        });
      const fact = membership.find((m) => m.team === team && m.id === player);
      if (
        game.week === week &&
        kick > now &&
        fact?.position === "QB" &&
        fact.roster === "ACT" &&
        fact.report !== "Doubtful" &&
        !forecastBlocked(
          personnel,
          { playerId: player, name, team },
          2026,
          week,
        )
      )
        qbPicks.push(pick);
    }
  }
  const trials: Trial[] = [];
  const trialHistory: Side[] = [];
  const toLine = (b: Team) =>
    Object.fromEntries(COUNTING.map((k) => [k, value(b, k)])) as StatLine;
  for (const t of complete) {
    const game = season.find((g) => g.gameId === t.game);
    if (!game || t.week >= week) continue;
    const list = players(t)
      .filter(skill)
      .map((b) => ({
        id: b.player,
        pos: b.pos,
        stats: { ...toLine(b), airYards: b.receiving_air_yards ?? 0 },
      }));
    const facts = side(t.week, t.team);
    if (!rosterFinal.has(key(String(t.week), t.team))) continue;
    for (const r of facts)
      if (
        r.roster === "ACT" &&
        !list.some((p) => p.id === r.id) &&
        facts.filter((p) => p.id === r.id).length === 1
      )
        list.push({
          id: r.id,
          pos: r.position,
          stats: {
            ...(Object.fromEntries(COUNTING.map((k) => [k, 0])) as StatLine),
            airYards: 0,
          },
        });
    trialHistory.push({
      season: t.season,
      week: t.week,
      team: t.team,
      opponent: t.opponent,
      kickoff: game.kickoff,
      gameId: t.game,
      stats: toLine(t),
      players: list,
    });
  }
  for (const game of season.filter((g) => g.week >= 15)) {
    const file = game.gameId + "." + trialModels.position.version + ".gz";
    const scoreFile = ".huddlemark-local/score-v1/" + game.gameId + ".gz";
    if (
      !existsSync(root + file) &&
      (!renderOnly || positionOnly) &&
      game.week === week &&
      game.homeScore === null &&
      game.awayScore === null &&
      eligible(Date.now(), game.kickoff) &&
      existsSync(scoreFile)
    ) {
      const bytes = readFileSync(scoreFile);
      const { g } = JSON.parse(
        gunzipSync(bytes, { maxOutputLength: 8 * 1024 ** 2 }).toString(),
      ) as { g: GamePrediction };
      const score = savedScore(game, g, now);
      if (!score) continue;
      const projections = [];
      for (const team of [game.home, game.away]) {
        const opp = game.home === team ? game.away : game.home;
        const covered = (club: string, defense: boolean) =>
          season
            .filter(
              (t) => t.week < week && (t.home === club || t.away === club),
            )
            .every((t) =>
              trialHistory.some(
                (h) =>
                  h.gameId === t.gameId &&
                  (defense ? h.opponent : h.team) === club,
              ),
            );
        if (!covered(team, false) || !covered(opp, true)) continue;
        for (const f of positionFeatures(game, team, score, trialHistory)) {
          const fact = membership.find(
            (m) => m.id === f.id && m.team === team && m.gameId === game.gameId,
          );
          if (
            !fact ||
            fact.roster !== "ACT" ||
            fact.position !== f.pos ||
            fact.report === "Doubtful" ||
            forecastBlocked(
              personnel,
              { playerId: f.id, name: fact.name, team },
              game.season,
              week,
            )
          )
            continue;
          const result = makeTrial(
            f,
            {
              game: game.gameId,
              team,
              name: fact.name,
              kick: game.kickoff,
              issued: now,
            },
            locks,
          );
          if (result) projections.push(result);
        }
      }
      if (projections.length && eligible(Date.now(), game.kickoff))
        write(file, {
          at: new Date(now).toISOString(),
          sourceAt: at,
          hashes,
          models: trialModels,
          score,
          scoreAt: g.finalPick!.generatedAt,
          scoreHash: createHash("sha256").update(bytes).digest("hex"),
          projections,
        });
    }
    if (!existsSync(root + file)) continue;
    const saved = read<{ projections: { pick: Trial }[] }>(file);
    for (const { pick } of saved.projections) {
      if (
        pick.game !== game.gameId ||
        pick.kick !== game.kickoff ||
        !eligible(pick.issued, pick.kick) ||
        ![game.home, game.away].includes(pick.team)
      )
        continue;
      locks.push(...components(pick));
      trials.push(pick);
    }
  }
  const graded: Graded[] = [];
  let pending = 0,
    changed = 0;
  for (const g of season.filter((g) => g.week >= 15)) {
    const alternative = g.gameId + ".availability.gz";
    if (existsSync(root + alternative)) {
      const snapshot = read<{
        picks: Lock[];
        shift?: Lock[];
        effects: { id: string; peer: string; gain: number }[];
      }>(alternative);
      locks.push(...snapshot.picks, ...(snapshot.shift ?? []));
      if (g.week === week && g.kickoff > now)
        for (const l of snapshot.picks) {
          if (l.kick !== g.kickoff) continue;
          const fact = membership.find(
            (r) => r.team === l.team && r.id === l.player,
          );
          if (!fact || unavailable(fact) || fact.roster !== "ACT") continue;
          let pick = alternatives.find((p) => p.id === l.player);
          if (!pick) {
            pick = {
              id: l.player,
              name: l.name,
              team: l.team,
              pos: fact.position,
              opponent: g.home === l.team ? g.away : g.home,
              home: g.home === l.team,
              stats: {},
              report: fact.report,
              practice: fact.practice,
              kick: l.kick,
              issued: l.issued,
            };
            alternatives.push(pick);
          }
          pick.stats[l.stat] = l.mean;
        }
      if (g.week === week && g.kickoff > now)
        for (const effect of snapshot.effects) {
          if (effect.gain > (scenarios.get(effect.id)?.gain ?? 0))
            scenarios.set(effect.id, effect);
        }
    }
    const pick = g.gameId + ".pick.gz";
    if (existsSync(root + pick)) {
      const frozen = read<{
        picks: Lock[];
        teams: {
          team: string;
          picks: {
            id: string;
            name: string;
            pos: string;
            stats: Record<string, number>;
          }[];
        }[];
      }>(pick);
      locks.push(...frozen.picks);
      if (
        g.week === week &&
        g.kickoff > now &&
        g.kickoff === frozen.picks[0]?.kick
      ) {
        for (const t of frozen.teams)
          for (const p of t.picks) {
            const fact = membership.find(
              (r) => r.id === p.id && r.team === t.team,
            );
            if (!fact || unavailable(fact) || fact.roster !== "ACT") continue;
            board.push({
              ...p,
              team: t.team,
              home: g.home === t.team,
              opponent: g.home === t.team ? g.away : g.home,
              kick: g.kickoff,
              issued: frozen.picks[0]!.issued,
              report: fact.report,
              practice: fact.practice,
            });
          }
      }
    }
    const current = locks.filter((l) => l.game === g.gameId);
    if (!current.length || !done.has(g.gameId)) continue;
    const scores: Graded[] = [];
    for (const l of current) {
      if (
        l.kick !== g.kickoff ||
        l.issued >= l.kick ||
        ![g.home, g.away].includes(l.team)
      ) {
        pending++;
        continue;
      }
      const team = side(g.week, l.team);
      const person = team.filter((p) => p.id === l.player);
      const record = by
        .get(key(l.game, l.team))
        ?.find((p) => p.player === l.player);
      const ready =
        valid.has(key(l.game, l.team)) &&
        person.length === 1 &&
        (team.some((p) => p.roster === "INA") ||
          ([trialModels.position.version, trialModels.scoring.version].includes(
            l.model,
          ) &&
            rosterFinal.has(key(String(g.week), l.team))));
      const stat = record ? value(record, l.stat) : undefined;
      if (record && !Number.isFinite(stat)) {
        pending++;
        continue;
      }
      const actual = outcome(stat, person[0]?.roster ?? undefined, ready);
      if (actual === null) {
        pending++;
        continue;
      }
      scores.push({ ...l, actual });
    }
    if (!scores.length) continue;
    const digest = createHash("sha256")
      .update(JSON.stringify(scores))
      .digest("hex");
    const file = g.gameId + "." + digest + ".grades.gz";
    if (!renderOnly && !existsSync(root + file)) {
      write(file, { at, hashes, scores });
      changed++;
    }
    graded.push(...scores);
  }
  const candidates = radar
    .at(-1)!
    .filter(
      (p) =>
        p.next[0]!.week === week &&
        membership.some(
          (m) =>
            m.id === p.player &&
            m.team === p.team &&
            !unavailable(m) &&
            m.roster === "ACT",
        ),
    )
    .sort((a, b) => b.radar - a.radar)
    .slice(0, 5)
    .map((p) => ({
      ...p,
      name: membership.find((m) => m.id === p.player)!.name,
    }));
  const summary = measure(graded);
  const matched = (reference: string, challenger: string) => {
    const index = new Map(
      graded
        .filter((l) => l.model === reference && l.actual !== "inactive")
        .map((l) => [[l.game, l.player, l.stat].join("/"), l]),
    );
    return measure(
      graded
        .filter((l) => l.model === challenger && l.actual !== "inactive")
        .flatMap((l) => {
          const other = index.get([l.game, l.player, l.stat].join("/"));
          return other && other.actual === l.actual ? [other, l] : [];
        }),
    );
  };
  const opportunities = alternatives
    .flatMap((p) => {
      if (!["WR", "TE", "RB"].includes(p.pos) || p.report === "Doubtful")
        return [];
      const past = complete
        .filter((t) => t.team === p.team && t.week < week)
        .slice(-5);
      const history = radarHistory(
        past.map((t) => {
          const roster = side(t.week, p.team);
          return radarGame(
            players(t).find((b) => b.player === p.id),
            roster.filter((r) => r.id === p.id).map((r) => r.roster),
            roster.some((r) => r.roster === "INA"),
            t.targets + t.carries,
          );
        }),
      );
      if (!history) return [];
      const { recent, sustained } = history;
      const base = sum(recent) / 3;
      const adjusted = locks.filter(
        (l) =>
          l.model === alternate &&
          l.player === p.id &&
          l.kick === p.kick &&
          ["targets", "carries"].includes(l.stat),
      );
      const forecast = adjusted.length
        ? sum(adjusted.map((l) => l.mean))
        : (p.stats.targets ?? 0) + (p.stats.carries ?? 0);
      const effect = scenarios.get(p.id);
      if (
        base < 1 ||
        base > (effect ? 10 : 6) ||
        forecast - base < 1 ||
        (!effect && recent[2]! <= recent[0]!)
      )
        return [];
      return [
        {
          id: p.id,
          name: p.name,
          team: p.team,
          pos: p.pos,
          opponent: p.opponent,
          effect,
          sustained,
          recent,
          forecast,
          base,
          kick: p.kick,
        },
      ];
    })
    .sort((a, b) => b.forecast - b.base - (a.forecast - a.base));
  const signals = [];
  for (const g of season.filter((g) => g.week >= 15)) {
    const file = g.gameId + ".signals.gz";
    if (
      !renderOnly &&
      g.week === week &&
      eligible(Date.now(), g.kickoff) &&
      !existsSync(root + file) &&
      existsSync(root + g.gameId + ".availability.gz")
    ) {
      const picks = opportunities.filter(
        (p) => [g.home, g.away].includes(p.team) && p.kick === g.kickoff,
      );
      write(file, { at, hashes, picks, rule: "opportunity-v3" });
    }
    if (!existsSync(root + file)) continue;
    const saved = read<{ at: string; picks: typeof opportunities }>(file);
    for (const p of saved.picks) {
      if (p.kick !== g.kickoff || Date.parse(saved.at) >= p.kick) continue;
      const status = side(g.week, p.team).filter((m) => m.id === p.id);
      const box = players({ game: g.gameId, team: p.team } as Team).find(
        (b) => b.player === p.id,
      );
      const ready =
        valid.has(key(g.gameId, p.team)) &&
        status.length === 1 &&
        side(g.week, p.team).some((m) => m.roster === "INA");
      const actual = outcome(
        box ? box.targets + box.carries : undefined,
        status[0]?.roster ?? undefined,
        ready,
      );
      signals.push({ ...p, actual, at: saved.at });
    }
  }
  const resolved = signals.filter((p) => typeof p.actual === "number");
  const radarSummary = {
    issued: signals.length,
    active: resolved.length,
    inactive: signals.filter((p) => p.actual === "inactive").length,
    hits: resolved.filter((p) => Number(p.actual) >= p.base + 2).length,
    absolute: sum(resolved.map((p) => Math.abs(p.forecast - Number(p.actual)))),
    baseline: sum(resolved.map((p) => Math.abs(p.base - Number(p.actual)))),
  };
  const groups = Object.fromEntries(
    ["QB", "RB", "WR", "TE"].map((pos) => [
      pos,
      measure(
        graded.filter((l) =>
          side(Number(l.game.split("_")[1]), l.team).some(
            (m) => m.id === l.player && m.position === pos,
          ),
        ),
      ),
    ]),
  );
  const report = {
    qbPicks,
    qbGrades: pairedQbGrades(graded),
    trialGrades: trialGrades(trials, graded),
    trialPicks: trials.filter(
      (t) =>
        t.kick > now &&
        membership.some(
          (m) =>
            m.id === t.player &&
            m.team === t.team &&
            m.position === t.pos &&
            m.gameId === t.game &&
            m.roster === "ACT" &&
            m.report !== "Doubtful" &&
            !forecastBlocked(
              personnel,
              { playerId: m.id, name: m.name, team: m.team },
              2026,
              week,
            ),
        ),
    ),
    at,
    week,
    hashes,
    learned,
    board,
    alternatives,
    groups,
    radarSummary,
    opportunities: signals.filter(
      (s) =>
        s.kick > now &&
        alternatives.some(
          (p) => p.id === s.id && p.kick === s.kick && p.report !== "Doubtful",
        ),
    ),
    personnel,
    summary,
    paired: matched("independent-v2.3", model),
    activePairs: matched(model, alternate),
    passing: passLocks
      .filter(
        (l) =>
          l.kick > now &&
          season.some(
            (g) =>
              g.gameId === l.game && g.kickoff === l.kick && g.week === week,
          ),
      )
      .map(({ player, mean, issued, game, kick }) => ({
        player,
        mean,
        issued,
        game,
        kick,
      })),
    roles,
    rolePairs: matched("independent-v2.3", usage.version),
    passingPairs: matched("independent-v2.3", passing.version),
    shiftPairs: matched(alternate, "carry-shift-v1"),
    pending,
    issued: locks.length,
    inactive: graded.filter((s) => s.actual === "inactive").length,
    graded: graded.length,
    games: new Set(graded.map((g) => g.game)).size,
    radar: radar.map((p) => gradeRadar(p, usable)),
    candidates,
  };
  write("report.gz", report, true);
  console.log({
    at,
    week,
    issued: locks.length,
    graded: graded.length,
    pending,
    changed,
    inactive: report.inactive,
    radar: report.radar.map((r) => r.issued),
    candidates: candidates.map((p) => p.name),
  });
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
