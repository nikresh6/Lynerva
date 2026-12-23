import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  renameSync,
  statSync,
  readdirSync,
  mkdirSync,
} from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { gamePrediction, prepareWeek } from "@/lib/game/job";
import { fitPoints, predict } from "@/lib/game/model";
import { distribution, grade, eligible } from "@/lib/game/discrete";
import { loadGameInputs } from "@/lib/game/load";
import { historyDir } from "@/lib/history/acquire";
import type { GamePrediction } from "@/lib/game/types";

const dir = ".huddlemark-local/score-v1/";
const now = Date.now(),
  stamp = new Date(now).toISOString();
const version = "NFL joint v2 central";
const sha = (path: string) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
function save(file: string, value: unknown, replace = false) {
  const bytes = gzipSync(JSON.stringify(value));
  const used = readdirSync(dir).reduce((s, f) => s + statSync(dir + f).size, 0);
  if (used + bytes.length > 32 * 1024 * 1024 || bytes.length > 1024 * 1024)
    throw Error("Storage budget exhausted");
  if (!replace) writeFileSync(dir + file, bytes, { flag: "wx", mode: 0o600 });
  else {
    writeFileSync(dir + "next.tmp", bytes, { mode: 0o600 });
    renameSync(dir + "next.tmp", dir + file);
  }
}
function metrics(g: GamePrediction, h: number, a: number) {
  return {
    pick: grade(g.finalPick!, g.homeWin, h, a),
    expected: grade({ home: g.homeScore, away: g.awayScore }, g.homeWin, h, a),
    rounded: grade(
      { home: Math.round(g.homeScore), away: Math.round(g.awayScore) },
      g.homeWin,
      h,
      a,
    ),
    homeBase: grade({ home: 24, away: 21 }, 0.55, h, a),
  };
}
async function main() {
  const test = process.argv[2] === "study";
  const path = test ? undefined : dir + "schedule.parquet";
  if (path && Math.abs(now - statSync(path).mtimeMs) > 300000)
    throw Error("Stale schedule");
  const { games } = await loadGameInputs(historyDir(), path);
  const current = games.filter((g) => g.season === 2026);
  // 272 regular-season games, then up to 13 playoff games as they are scheduled.
  if (
    current.filter((g) => g.week <= 18).length !== 272 ||
    current.length > 285 ||
    new Set(current.map((g) => g.gameId)).size !== current.length
  )
    throw Error("Incomplete schedule");
  const week =
    current
      .filter((g) => g.kickoff > now && g.homeScore === null)
      .sort((a, b) => a.kickoff - b.kickoff)[0]?.week ?? Math.max(...current.map((g) => g.week));
  if (path) {
    const due = current.some((g) => {
      const locked = existsSync(dir + g.gameId + ".gz");
      return (
        (!locked &&
          g.week === week &&
          g.homeScore === null &&
          eligible(now, g.kickoff)) ||
        (locked &&
          g.homeScore !== null &&
          now > g.kickoff + 8 * 3600000 &&
          !existsSync(dir + g.gameId + ".result.gz"))
      );
    });
    if (!due && existsSync(dir + "week.gz")) {
      const previous = JSON.parse(
        gunzipSync(readFileSync(dir + "week.gz")).toString(),
      );
      if (
        previous.schedule === sha(path) &&
        previous.week === week &&
        previous.format === 3
      )
        return;
    }
  }
  const { data, features, params, manifest } = await prepareWeek(
    2026,
    week,
    new Date(now),
    path,
  );
  const pairs = games
    .filter(
      (g) => g.season <= 2024 && g.homeScore !== null && g.awayScore !== null,
    )
    .map((g) => [g.homeScore!, g.awayScore!]);
  const training = features.filter(
    (f) => f.game.season >= 2018 && f.game.season <= 2024,
  );
  const independent = fitPoints(training, ["eff", "form", "site", "rest"]);
  const blend = fitPoints(training, ["elo", "eff", "form", "site", "rest"]);
  if (test) {
    console.log(
      "prior",
      pairs.length,
      "5-11",
      pairs.filter(
        ([h, a]) => Math.max(h!, a!) === 11 && Math.min(h!, a!) === 5,
      ).length,
    );
    for (const season of [2025, 2026]) {
      const sample = features.filter(
        (f) =>
          f.game.season === season &&
          f.game.homeScore !== null &&
          f.game.awayScore !== null,
      );
      for (const variant of ["original", "central", "close", "efficiency", "combined"]) {
        const errors = sample.map((f) => {
          const p =
            variant === "combined"
              ? predict(blend, f)
              : variant === "efficiency"
                ? predict(independent, f)
                : gamePrediction(f, params);
          const d = distribution(
            pairs,
            p.total,
            p.margin,
            p.homeWin,
            variant === "original" ? 16 : variant==="close"?1:3,
          );
          return grade(d, p.homeWin, f.game.homeScore!, f.game.awayScore!);
        });
        console.log(
          season,
          variant,
          errors.length,
          Object.fromEntries(
            Object.keys(errors[0]!).map((key) => {
              const v = errors
                .map((e) => e[key as keyof typeof e])
                .filter((x) => x !== null);
              return [key, v.reduce((a, b) => a + b, 0) / v.length];
            }),
          ),
        );
      }
      const rows = features
        .filter(
          (f) =>
            f.game.season === season &&
            f.game.homeScore !== null &&
            f.game.awayScore !== null,
        )
        .map((f) => {
          const pred = gamePrediction(f, params);
          const d = distribution(pairs, pred.total, pred.margin, pred.homeWin);
          return metrics(
            {
              finalPick: d,
              homeWin: pred.homeWin,
              homeScore: pred.home,
              awayScore: pred.away,
            } as unknown as GamePrediction,
            f.game.homeScore!,
            f.game.awayScore!,
          );
        });
      console.log(season, rows.length);
      for (const k of Object.keys(
        rows[0]!,
      ) as (keyof (typeof rows)[number])[]) {
        const values = rows.map((x) => x[k]);
        console.log(
          k,
          ...(Object.keys(values[0]!) as (keyof (typeof values)[number])[]).map(
            (m) => {
              const ns = values.map((x) => x[m]).filter((x) => x !== null);
              return (
                m + "=" + (ns.reduce((a, b) => a + b, 0) / ns.length).toFixed(5)
              );
            },
          ),
        );
      }
    }
    return;
  }
  mkdirSync(dir, { recursive: true });
  const lineage = {
    schedule: sha(path!),
    manifest,
    parameters: data.parameterVersion,
    version,
    code: ["model", "discrete", "load", "job"].map((f) =>
      sha("src/lib/game/" + f + ".ts"),
    ),
    batch: sha("scripts/score-batch.ts"),
    context: sha(historyDir() + "/derived/intel/team_ctx.parquet"),
  };
  const settled = [];
  for (const row of current) {
    if (!/^2026_\d{2}_[A-Z]{2,3}_[A-Z]{2,3}$/.test(row.gameId))
      throw Error("Invalid game ID");
    const file = row.gameId + ".gz",
      result = row.gameId + ".result.gz";
    const g = data.games.find((x) => x.gameId === row.gameId);
    if (
      g &&
      eligible(Date.now(), row.kickoff) &&
      row.homeScore === null &&
      row.awayScore === null &&
      !existsSync(dir + file)
    ) {
      const f = features.find((x) => x.game.gameId === row.gameId)!;
      const p = gamePrediction(f, params);
      const { mass, ...pick } = distribution(
        pairs,
        p.total,
        p.margin,
        p.homeWin,
        3,
      );
      Object.assign(g, {
        homeWin: p.homeWin,
        homeScore: p.home,
        awayScore: p.away,
        total: p.total,
        margin: p.margin,
        finalPick: { ...pick, generatedAt: stamp, version },
      });
      for (const b of g.chanceBands) {
        b.home = mass.reduce(
          (s, [h, a, w]) => s + (h - a >= b.margin ? w : 0),
          0,
        );
        b.away = mass.reduce(
          (s, [h, a, w]) => s + (a - h >= b.margin ? w : 0),
          0,
        );
      }
      save(file, {
        lineage,
        g,
        features: { home: f.home, away: f.away },
        mass,
      });
      console.log("locked", g.gameId, g.away, pick.away, g.home, pick.home);
    }
    if (!existsSync(dir + file)) continue;
    const snapshot = JSON.parse(
      gunzipSync(readFileSync(dir + file)).toString(),
    ) as { g: GamePrediction; mass: [number, number, number][] };
    const locked = snapshot.g;
    const marginMass = Array<number>(49).fill(0);
    for (const [home, away, p] of snapshot.mass)
      marginMass[Math.max(0, Math.min(48, 24 + home - away))]! += p;
    if (
      locked.gameId !== row.gameId ||
      !locked.finalPick ||
      !eligible(Date.parse(locked.finalPick.generatedAt), locked.kickoff) ||
      locked.kickoff !== row.kickoff
    ) {
      console.warn("Schedule changed, excluded", row.gameId);
      continue;
    }
    const challenger = row.gameId + ".efficiency.gz";
    if (
      g &&
      eligible(Date.now(), row.kickoff) &&
      row.homeScore === null &&
      row.awayScore === null &&
      !existsSync(dir + challenger)
    ) {
      const f = features.find((x) => x.game.gameId === row.gameId)!;
      const projection = predict(independent, f);
      const { mass, ...score } = distribution(
        pairs,
        projection.total,
        projection.margin,
        projection.homeWin,
        3,
      );
      save(challenger, {
        lineage,
        model: "efficiency-v1",
        at: stamp,
        kick: row.kickoff,
        independent,
        projection,
        score,
        mass,
      });
    }
    const alt = existsSync(dir + challenger)
      ? JSON.parse(gunzipSync(readFileSync(dir + challenger)).toString())
      : null;
    if (g)
      Object.assign(g, locked, {
        marginMass,
        experiment: alt
          ? {
              ...alt.score,
              win: alt.projection.homeWin,
              at: alt.at,
              total: alt.projection.total,
              margin: alt.projection.margin,
            }
          : undefined,
      });
    if (
      row.homeScore !== null &&
      row.awayScore !== null &&
      now > row.kickoff + 8 * 3600000 &&
      !existsSync(dir + result)
    ) {
      save(result, {
        stamp,
        source: lineage.schedule,
        forecast: sha(dir + file),
        gameId: row.gameId,
        forecastScore: locked.finalPick,
        home: row.homeScore,
        away: row.awayScore,
        metrics: metrics(locked, row.homeScore, row.awayScore),
      });
    }
    if (existsSync(dir + result)) {
      const final = JSON.parse(
        gunzipSync(readFileSync(dir + result)).toString(),
      );
      if (alt && alt.kick === row.kickoff && Date.parse(alt.at) < row.kickoff) {
        final.experiment = grade(
          alt.score,
          alt.projection.homeWin,
          final.home,
          final.away,
        );
        if (!existsSync(dir + challenger + ".result.gz"))
          save(challenger + ".result.gz", {
            stamp,
            forecast: sha(dir + challenger),
            final: sha(dir + result),
            metrics: final.experiment,
          });
      }
      settled.push(final);
    }
  }
  data.games = data.games.filter((g) => g.finalPick);
  save(
    "week.gz",
    { ...data, format: 3, schedule: lineage.schedule, settled },
    true,
  );
  console.log(
    stamp,
    week,
    data.games.length,
    "frozen",
    settled.length,
    "graded",
  );
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
