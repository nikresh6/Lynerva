/** Research only. Cohort is conditional on a box score, never proof of availability. */
import { legacyRidge as fitRidge, ridgePrediction } from "./regression";
import { summarizePlayerDraws } from "./joint-player";

export const stats = {
  attempts: "attempts",
  completions: "attempts",
  passing_yards: "attempts",
  passing_tds: "attempts",
  passing_interceptions: "attempts",
  carries: "carries",
  rushing_yards: "carries",
  rushing_tds: "carries",
  targets: "targets",
  receptions: "targets",
  receiving_yards: "targets",
  receiving_tds: "targets",
} as const;
type Stat = keyof typeof stats;
export type Box = Record<Stat, number> & {
  game: string;
  season: number;
  week: number;
  team: string;
  opponent: string;
  player: string;
  pos: string;
  fumbles_lost_total: number;
  special_teams_tds: number;
};
type TeamGame = { players: Map<string, Box>; totals: Record<Stat, number>; week: number; game: string };
const keys = Object.keys(stats) as Stat[];
const avg = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
const share = (b: Box, t: TeamGame) =>
  (b.carries + b.targets) / Math.max(1, t.totals.carries + t.totals.targets);

function indexBoxes(boxes: Box[]) {
  const teams = new Map<string, Map<string, TeamGame>>();
  const defense = new Map<string, TeamGame[]>();
  for (const b of boxes) {
    const id = b.season + ":" + b.team;
    if (!teams.has(id)) teams.set(id, new Map());
    const games = teams.get(id)!;
    if (!games.has(b.game)) {
      const game: TeamGame = {
        game: b.game,
        week: b.week,
        players: new Map(),
        totals: Object.fromEntries(keys.map((k) => [k, 0])) as Record<Stat, number>,
      };
      games.set(b.game, game);
      const opp = b.season + ":" + b.opponent;
      if (!defense.has(opp)) defense.set(opp, []);
      defense.get(opp)!.push(game);
    }
    const g = games.get(b.game)!;
    if (g.players.has(b.player)) throw new Error("Duplicate player game");
    g.players.set(b.player, b);
    for (const k of keys) {
      if (!Number.isFinite(b[k])) throw new Error("Incomplete statistic: " + k);
      g.totals[k] += b[k];
    }
  }
  return { teams, defense };
}
export function buildWeeks(boxes: Box[]) {
  const { teams, defense } = indexBoxes(boxes);
  return [...teams.values()].flatMap((map) => {
    const games = [...map.values()].sort((a, b) => a.week - b.week);
    if (new Set(games.map((g) => g.week)).size !== games.length) throw new Error("Ambiguous team week");
    return games.slice(3).flatMap((g, i) => {
      const prior = games.slice(i, i + 3);
      const next = games.slice(i + 3, i + 6);
      return [...g.players.values()].flatMap((actual) => {
        const { player, season, week, opponent } = actual;
        const past = prior.flatMap((t) => t.players.get(player) ?? []);
        if (past.length !== 3) return [];
        const allowed = (defense.get(season + ":" + opponent) ?? [])
          .filter((t) => t.week < week)
          .sort((a, b) => a.week - b.week)
          .slice(-3);
        const shares = past.map((b, j) => share(b, prior[j]!));
        const future = next.flatMap((t) => (t.players.has(player) ? [share(t.players.get(player)!, t)] : []));
        return [{ season, week, player, actual, past, prior, allowed, shares, future }];
      });
    });
  });
}
type Week = ReturnType<typeof buildWeeks>[number];
export function roleGrowth(r: Week) {
  return r.future.length === 3 ? avg(r.future) - avg(r.shares) >= 0.1 - 1e-12 : null;
}
function reliability(rows: { p: number; y: number }[]) {
  if (!rows.length) return null;
  return {
    n: rows.length,
    actual: avg(rows.map((r) => r.y)),
    predicted: avg(rows.map((r) => r.p)),
    brier: avg(rows.map((r) => (r.p - r.y) ** 2)),
    logLoss: avg(rows.map((r) => -Math.log(Math.max(1e-9, r.y ? r.p : 1 - r.p)))),
    bins: Array.from({ length: 10 }, (_, i) => {
      const a = rows.filter((r) => Math.min(9, Math.floor(r.p * 10)) === i);
      return a.length ? { n: a.length, p: avg(a.map((r) => r.p)), actual: avg(a.map((r) => r.y)) } : null;
    }),
  };
}
function radar(weeks: Week[]) {
  const pool = weeks.filter((r) => ["RB", "WR", "TE"].includes(r.past[2]!.pos) && avg(r.shares) > 0);
  const complete = pool.filter((r) => roleGrowth(r) !== null);
  const x = (r: Week) => roleFeatures(r.shares, r.past[2]!.pos);
  const train = complete.filter((r) => r.season <= 2023);
  const fit = fitRidge(
    train.map((r) => ({ x: x(r), y: Number(roleGrowth(r)) })),
    6,
    100,
    100,
  );
  if (!fit) return null;
  const calibration = complete.filter((r) => r.season === 2024);
  const baseRate = avg(train.map((r) => Number(roleGrowth(r))));
  const group = (r: Week) => roleBin(ridgePrediction(fit, x(r)));
  const growing = (r: Week) => r.shares[2]! > r.shares[0]!;
  const rate = (a: Week[]) => (a.filter(roleGrowth).length + 20 * baseRate) / (a.length + 20);
  const bins = Array.from({ length: 10 }, (_, i) => rate(calibration.filter((r) => group(r) === i)));
  const growthRates = [false, true].map((v) => rate(calibration.filter((r) => growing(r) === v)));
  return {
    target: "mean carry + target share over next three team games rises >=10 percentage points vs prior three",
    fit,
    bins,
    growthRates,
    baseRate,
    tests: [2025, 2026].map((season) => {
      const sample = complete.filter((r) => r.season === season);
      const score = (predict: (r: Week) => number) =>
        reliability(sample.map((r) => ({ p: predict(r), y: Number(roleGrowth(r)) })));
      return {
        season,
        eligibleWithCurrentBox: pool.filter((r) => r.season === season).length,
        complete: sample.length,
        constant: score(() => baseRate),
        simpleGrowth: score((r) => growthRates[Number(growing(r))]!),
        radar: score((r) => bins[group(r)]!),
      };
    }),
  };
}

const draw = (b: Box) => ({
  passingYards: b.passing_yards,
  rushingYards: b.rushing_yards,
  receivingYards: b.receiving_yards,
  receptions: b.receptions,
  passingTds: b.passing_tds,
  rushingTds: b.rushing_tds,
  receivingTds: b.receiving_tds,
  returnTds: b.special_teams_tds,
  interceptions: b.passing_interceptions,
  fumblesLost: b.fumbles_lost_total,
  weight: 1,
});
const rules = { reception: 1, passingTd: 4, interception: -2, fumbleLost: -2, returnTd: 6 };

export function weeklyStudy(boxes: Box[]) {
  const weeks = buildWeeks(boxes);
  const byStat = keys.map((stat) => {
    const volume = stats[stat];
    const data = weeks.flatMap((r) => {
      if (r.allowed.length !== 3) return [];
      const usage = avg(r.past.map((b) => b[volume]));
      if (!usage) return [];
      const efficiency = avg(r.past.map((b) => b[stat])) / usage;
      const baseline = usage * efficiency;
      const team = avg(r.prior.map((g) => g.totals[volume]));
      const opponent = avg(r.allowed.map((g) => g.totals[volume]));
      const role = usage / team;
      return [
        {
          season: r.season,
          actual: r.actual[stat],
          baseline,
          x: [
            usage,
            efficiency,
            r.past[2]![volume] - usage,
            role,
            team - usage,
            opponent,
            role * (opponent - team) * efficiency,
          ],
        },
      ];
    });
    const train = data.filter((r) => r.season <= 2023);
    const models = [3, 5, 7].map((n) =>
      fitRidge(
        train.map((r) => ({ x: r.x.slice(0, n), y: r.actual - r.baseline })),
        n,
        100,
        100,
      ),
    );
    const tests = [2024, 2025, 2026].map((season) => {
      const sample = data.filter((r) => r.season === season);
      const scores = [null, ...models].map((m, j) => {
        if (!sample.length || (!m && j > 0)) return null;
        const errors = sample.map(
          (r) => r.baseline + (m ? ridgePrediction(m, r.x.slice(0, m.center.length)) : 0) - r.actual,
        );
        return {
          mae: avg(errors.map(Math.abs)),
          bias: avg(errors),
          rmse: Math.sqrt(avg(errors.map((e) => e * e))),
        };
      });
      return { season, boxes: boxes.filter((b) => b.season === season).length, matched: sample.length, scores };
    });
    return { stat, volume, models, tests };
  });
  const joint = [2025, 2026].map((season) => {
    const sample = weeks
      .filter((r) => r.season === season && r.past.some((b) => b.carries + b.targets + b.attempts > 0))
      .map((r) => {
        // Enumerate the empirical resampling distribution, preserving the entire stat line per draw.
        const pred = summarizePlayerDraws(r.past.map(draw), rules);
        const actual = summarizePlayerDraws([draw(r.actual)], rules);
        return {
          p: pred.anytimeTd,
          y: actual.anytimeTd,
          error: Math.abs(pred.fantasy.mean - actual.fantasy.mean),
          covered: Number(
            actual.fantasy.mean >= pred.fantasy.floor && actual.fantasy.mean <= pred.fantasy.ceiling,
          ),
        };
      });
    return {
      season,
      anytime: reliability(sample),
      pprMae: sample.length ? avg(sample.map((r) => r.error)) : null,
      intervalCoverage: sample.length ? avg(sample.map((r) => r.covered)) : null,
    };
  });
  return {
    version: "weekly-shadow-v1",
    order: ["three-game mean", "volume and efficiency", "add team share", "add opponent"],
    byStat,
    radar: radar(weeks),
    joint,
    rules,
  };
}

function roleFeatures(shares: number[], pos: string) {
  return [...shares, avg(shares) ** 2, Number(pos === "RB"), Number(pos === "TE")];
}
const roleBin = (p: number) => Math.max(0, Math.min(9, Math.floor(p * 50)));
type Scheduled = { game: string; team: string; season: number; week: number; dayStart: number };
type FrozenModel = Pick<NonNullable<ReturnType<typeof radar>>, "fit" | "bins" | "growthRates">;

/** Lock only before the first scheduled day. No claim of availability or team continuity. */
export function freezeRadar(boxes: Box[], games: Scheduled[], model: FrozenModel, issuedAt: number) {
  if (!Number.isFinite(issuedAt)) throw new Error("Invalid issue time");
  const { teams } = indexBoxes(boxes);
  return [...teams.values()].flatMap((map) => {
    const past = [...map.values()].sort((a, b) => a.week - b.week).slice(-3);
    if (past.length !== 3) return [];
    const last = past[2]!;
    const { team, season } = last.players.values().next().value!;
    const next = games.filter((g) => g.team === team && g.season === season).sort((a, b) => a.week - b.week);
    if (next.length !== 3) return [];
    if (
      next.some((g, i) => g.week !== next[0]!.week + i || g.week <= last.week) ||
      new Set(next.map((g) => g.game)).size !== 3
    )
      throw new Error("Overlapping or ambiguous forecast window");
    if (next.some((g) => !Number.isFinite(g.dayStart) || g.dayStart <= issuedAt)) return [];
    return [...last.players.values()].flatMap(({ player, pos }) => {
      if (!["RB", "WR", "TE"].includes(pos)) return [];
      const shares = past.flatMap((g) => (g.players.has(player) ? [share(g.players.get(player)!, g)] : []));
      if (shares.length !== 3 || !avg(shares)) return [];
      const bin = roleBin(ridgePrediction(model.fit, roleFeatures(shares, pos)));
      return [
        {
          season,
          team,
          player,
          pos,
          issuedAt,
          shares,
          next,
          radar: model.bins[bin]!,
          growth: model.growthRates[Number(shares[2]! > shares[0]!)]!,
        },
      ];
    });
  });
}
export function gradeRadar(predictions: ReturnType<typeof freezeRadar>, boxes: Box[]) {
  const { teams } = indexBoxes(boxes);
  const scored = predictions.flatMap((r) => {
    const team = teams.get(r.season + ":" + r.team);
    const future = r.next.flatMap((n) => {
      const g = team?.get(n.game);
      const b = g?.players.get(r.player);
      return g && b && b.week === n.week ? [share(b, g)] : [];
    });
    if (future.length !== 3) return [];
    return [{ ...r, y: Number(avg(future) - avg(r.shares) >= 0.1 - 1e-12) }];
  });
  return {
    issued: predictions.length,
    scored: scored.length,
    radar: reliability(scored.map((r) => ({ p: r.radar, y: r.y }))),
    growth: reliability(scored.map((r) => ({ p: r.growth, y: r.y }))),
  };
}
