// Fictional evaluation records and provider forecasts, built with the same pure functions as real data.
// Never shown unless fixtures are on. Ids carry the hm-sample-data marker the build check looks for.
import { buildPerformance, type EvalInput } from "@/lib/results/build";
import { buildResearch, type ProjectionRow, type ResearchInput, type WeightRow } from "@/lib/sources/research";

let seed = 11;
const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const normal = () => { let s = 0; for (let i = 0; i < 6; i += 1) s += rand(); return (s - 3) / 0.7071; };

const FAMILIES = [
  { family: "receiving_yards", mean: 58, sd: 24, lines: [40, 50, 60, 70] },
  { family: "rushing_yards", mean: 52, sd: 22, lines: [40, 50, 60] },
  { family: "receptions", mean: 4.5, sd: 2, lines: [3, 4, 5] },
  { family: "passing_yards", mean: 245, sd: 55, lines: [225, 250, 275] },
] as const;
const SOURCES = ["fantasypros", "numberfire", "espn", "cbs", "sleeper"] as const;
const NAMES = ["Aa", "Bb", "Cc", "Dd", "Ee", "Ff", "Gg", "Hh", "Ii", "Jj", "Kk", "Ll"].map((n) => `Fixture ${n}`);
const MATCHUPS = ["KC-BUF", "PHI-DAL", "SF-GB", "MIA-CIN"];

function build() {
  seed = 11;
  const WEEKS = 8;
  const games: EvalInput["games"] = [];
  const stats: EvalInput["stats"] = [];
  const predictions: EvalInput["predictions"] = [];
  const projections: ProjectionRow[] = [];
  const players: EvalInput["players"] = NAMES.map((name, i) => ({ id: `hm-sample-data-pl-${i}`, name }));
  const scorecard: string[] = [];
  const scorecardTiming: NonNullable<EvalInput["scorecardTiming"]> = [];
  for (let week = 1; week <= WEEKS; week += 1) {
    MATCHUPS.forEach((matchup, m) => {
      const [home, away] = matchup.split("-") as [string, string];
      const kickoff = Date.UTC(2026, 8, 6 + week * 7, 17 + m);
      const id = `hm-sample-data-g-${week}-${m}`;
      games.push({ id, season: 2026, week, kickoff, home, away });
      NAMES.slice(m * 3, m * 3 + 3).forEach((name, k) => {
        const pid = players[m * 3 + k]!.id;
        const values: Record<string, number | null> = {};
        FAMILIES.forEach((fam, f) => {
          const talent = 0.8 + ((m * 3 + k + f) % 5) * 0.12;
          const actual = Math.max(0, Math.round((fam.mean * talent + normal() * fam.sd) * (fam.family === "receptions" ? 1 : 1)));
          values[fam.family] = actual;
          const forecastMean = fam.mean * talent;
          const projectedBySource = SOURCES.map((src, s) => ({ src, value: Math.max(0, forecastMean + normal() * fam.sd * 0.3 + (s - 2) * fam.sd * 0.03) }));
          projectedBySource.forEach(({ src, value }) => projections.push({ week, playerKey: name.toLowerCase(), statistic: fam.family, source: src, value, capturedAt: kickoff - 36 * 3_600_000, actual, eligible: true }));
          const consensus = projectedBySource.reduce((a, b) => a + b.value, 0) / SOURCES.length;
          const line = fam.lines[(week + k + f) % fam.lines.length]!;
          const z = (line - 0.5 - consensus) / (fam.sd * 0.9);
          const modelYes = Math.min(0.97, Math.max(0.03, 1 - 1 / (1 + Math.exp(-1.7 * -z))));
          const marketYes = Math.min(0.97, Math.max(0.03, modelYes * 0.8 + 0.1 + normal() * 0.04));
          const side = modelYes >= marketYes ? "yes" : "no";
          const price = Math.round((side === "yes" ? marketYes : 1 - marketYes) * 10_000);
          const modelSide = side === "yes" ? modelYes : 1 - modelYes;
          const pid2 = `hm-sample-data-p-${week}-${m}-${k}-${f}`;
          const base = { week, m, k, f };
          void base;
          const common = { listingId: `hm-sample-data-l-${week}-${m}-${k}-${f}`, modelVersionId: "hm-sample-data-model", family: fam.family, threshold: line };
          const feat = (extra: Record<string, unknown>) => ({ projectionWeek: week, projectionSeason: 2026, matchup, subject: name, recommendedSide: side, modelYesProbabilityBps: Math.round(modelYes * 10_000), lynervaScore: Math.round(40 + Math.abs(modelYes - marketYes) * 220 + rand() * 12), modelProjection: forecastMean + normal() * fam.sd * 0.15, consensusProjection: consensus, projectionSourceCount: SOURCES.length, projectionStdDev: fam.sd, modelVersion: "sample-model-a", ...extra });
          predictions.push({ ...common, id: `${pid2}-early`, predictedAt: kickoff - 30 * 3_600_000, probabilityBps: Math.round(modelSide * 10_000) - 300, priceBps: price + 200, features: feat({}) });
          predictions.push({ ...common, id: pid2, predictedAt: kickoff - 2 * 3_600_000, probabilityBps: Math.round(modelSide * 10_000), priceBps: price, features: feat({}) });
          if (rand() < 0.08) { scorecard.push(pid2); scorecardTiming.push({ predictionId: pid2, lockedAt: kickoff - 300_000, writtenAt: kickoff - 270_000 }); }
        });
        stats.push({ playerId: pid, gameId: id, values });
      });
    });
  }
  const weights: WeightRow[] = [];
  for (let week = 3; week <= WEEKS; week += 1) for (const fam of FAMILIES) SOURCES.forEach((source, s) => weights.push({ week, statistic: fam.family, source, weight: 0.2 + (s - 2) * 0.01 * Math.min(week - 2, 4) * (s % 2 ? 1 : -1), sample: week * 8 + s * 3, mae: fam.sd * (0.34 + s * 0.015), recentMae: null }));
  const evalInput: EvalInput = { season: 2026, totalPredictions: predictions.length + 40, generatedAt: "2026-12-15T00:00:00Z", predictions, settlements: [], games, players, stats, scorecardPredictionIds: scorecard, scorecardTiming };
  const performance = buildPerformance(evalInput);
  const research: ResearchInput = { season: 2026, projections, weights, records: performance.records, minSamples: 20, generatedAt: "2026-12-15T00:00:00Z" };
  return { performance, research: buildResearch(research) };
}

const built = build();
export const samplePerformanceRecords = built.performance;
export const sampleResearch = built.research;
