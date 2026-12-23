import type { MarketsPayload } from "@/lib/markets/service";
import type { MarketOpportunity } from "@/lib/markets/types";
import { normalCdf } from "@/lib/model/prop-distribution";

export const specimens = [
  { name: "Josh Allen", matchup: "BUF-KC", family: "passing_yards", label: "Passing yards", line: 245.5, price: 47, probability: 59, grade: 88, values: [270, 218, 283, 310, 247] },
  { name: "Puka Nacua", matchup: "LAR-SEA", family: "receiving_yards", label: "Receiving yards", line: 74.5, price: 51, probability: 63, grade: 84, values: [92, 66, 118, 83, 101] },
  { name: "Ja'Marr Chase", matchup: "CIN-BAL", family: "receptions", label: "Receptions", line: 5.5, price: 49, probability: 58, grade: 81, values: [6, 9, 4, 7, 8] },
  { name: "Saquon Barkley", matchup: "PHI-DAL", family: "rushing_yards", label: "Rushing yards", line: 89.5, price: 54, probability: 62, grade: 78, values: [105, 77, 121, 99, 86] },
  { name: "Lamar Jackson", matchup: "BAL-CIN", family: "rushing_yards", label: "Rushing yards", line: 39.5, price: 46, probability: 53, grade: 74, values: [44, 35, 63, 42, 51] },
  { name: "Justin Jefferson", matchup: "MIN-DET", family: "receiving_yards", label: "Receiving yards", line: 79.5, price: 53, probability: 58, grade: 68, values: [88, 61, 115, 76, 96] },
  { name: "Trey McBride", matchup: "ARI-SF", family: "receptions", label: "Receptions", line: 5.5, price: 49, probability: 56, grade: 72, values: [8, 7, 5, 4, 6] },
] as const;

type Spec = { name: string; matchup: string; family: string; line: number; price: number; probability: number; grade: number; values: readonly number[]; id: string };

const SD: Record<string, number> = { passing_yards: 50, rushing_yards: 28, receiving_yards: 26, receptions: 1.9 };
const SOURCES = ["fantasypros", "sleeper", "espn", "cbs", "numberfire", "rotoballer"];
const WEIGHTS = [0.22, 0.2, 0.17, 0.16, 0.15, 0.1];
const OPPONENTS = ["CHI", "NYG", "MIA", "DEN", "NYJ"];

// Inverse normal by bisection, so the sample curve agrees with the sample probability.
const cdf = (z: number) => normalCdf(z, 0, 1);
function inv(p: number) { let a = -5, b = 5; for (let i = 0; i < 60; i++) { const c = (a + b) / 2; if (cdf(c) < p) a = c; else b = c; } return (a + b) / 2; }

function build(s: Spec, gamesBack = 5): MarketOpportunity {
  const [home, away] = s.matchup.split("-") as [string, string];
  const sd = SD[s.family]!;
  const mean = curveCenter(s.line, s.probability, sd);
  const hits = s.values.filter((value) => value >= s.line).length;
  const games = s.values.slice(0, gamesBack).map((value, j) => ({
    season: 2026, week: 14 - j, value, team: home, opponent: j === 0 || j === 3 ? away : OPPONENTS[j],
    ...(s.family === "passing_yards" ? { passingAttempts: [38, 35, 37, 29, 31][j] } : s.family === "rushing_yards" ? { rushingAttempts: [21, 19, 22, 15, 16][j] } : { targets: [10, 9, 11, 7, 8][j], ...(s.family === "receptions" ? { receptions: value } : {}) }),
  }));
  // Sample teammate effect, sized to the statistic so a catch count is not moved like a yardage total.
  const shift = Math.round(sd * 0.15 * 10) / 10;
  const points = SOURCES.map((source, i) => ({ source, value: Math.round((mean - shift + (i - 2.5) * sd * 0.04) * 10) / 10, fetchedAt: "2026-12-01T11:00:00Z", weight: WEIGHTS[i]! }));
  const consensus = Math.round(points.reduce((sum, p, i) => sum + p.value * WEIGHTS[i]!, 0) * 10) / 10;
  // Same relationship as the engine: the curve is centered on the adjusted projection,
  // and the published number then weighs past games at 30%.
  const center = Math.round((consensus + shift) * 10) / 10;
  const curve = 1 - cdf((s.line - center) / sd);
  const past = curve + (s.probability / 100 - curve) / 0.3;
  return {
    platform: "kalshi", platformMarketId: s.id, platformOutcomeId: s.id,
    eventTitle: s.matchup, marketTitle: s.name + " " + s.line + " " + s.family.replace("_", " "),
    outcomeLabel: "Over", resolutionRules: null, status: "open", isLive: false,
    yesBidBps: null, yesAskBps: s.price * 100, noBidBps: null, noAskBps: (100 - s.price + 2) * 100,
    lastPriceBps: null, liquidityCents: null, volumeCents: null,
    closesAt: null, updatedAt: "2026-12-01T12:00:00Z", sourceUrl: "#", kickoffAt: "2026-12-07T18:00:00Z",
    canonical: { key: s.id, family: s.family as NonNullable<MarketOpportunity["canonical"]>["family"], statistic: s.family, direction: "over",
      threshold: s.line, subject: s.name, matchup: s.matchup, settlementDate: null, regulationOnly: null, parseConfidence: "high" },
    model: { probabilityBps: s.probability * 100, reliabilityBps: 0, version: "hm-sample-data",
      evidence: { last5Hits: hits, last10Hits: hits, seasonHits: hits, seasonGames: games.length, sampleSize: games.length, recentValues: games.map((g) => g.value), recentGames: games },
      components: {
        consensusProjection: center, rawConsensusProjection: consensus, teammateContextAdjustment: shift,
        teammateContextNotes: ["Sample note: a teammate is listed out."], projectionStdDev: sd,
        consensusProbabilityBps: Math.round(curve * 10_000), statisticalProbabilityBps: Math.round(Math.min(1, Math.max(0, past)) * 10_000), contextAdjustmentBps: 0,
        projectionSourceCount: points.length, projectionSources: points, historicalBlendWeightBps: 3000, modelProjection: center,
        distributionFamily: "normal", distributionMean: center, distributionStdDev: sd, distributionBoundary: s.line, learnedCalibrationSample: 0, learnedCalibrationActive: false,
      },
      factors: ["Illustrative data only"] },
    recommendedSide: "yes", recommendedProbabilityBps: s.probability * 100,
    executablePriceBps: s.price * 100, edgeBps: (s.probability - s.price) * 100,
    expectedRoi: null, riskReturn: (100 - s.price) / s.price,
    spreadBps: null, opportunityScore: null, lynervaScore: s.grade,
    scoreBreakdown: null, freshness: "fresh", discrepancyBps: null,
    equivalentPlatform: null, arbitrage: null,
  };
}

// The sample curve sits three points under the published chance, the share added by past games.
function curveCenter(line: number, probability: number, sd: number) {
  return line + inv(Math.max(1, probability - 3) / 100) * sd;
}

// Neighbouring lines for the same player, priced from the same sample curve.
function ladderFor(s: Spec, index: number): MarketOpportunity[] {
  const sd = SD[s.family]!, step = Math.max(0.5, Math.round(sd * 0.4 * 2) / 2);
  const mean = curveCenter(s.line, s.probability, sd);
  return [-1, 1].map((k) => {
    const line = s.line + k * step;
    const probability = Math.min(97, Math.round((1 - cdf((line - mean) / sd)) * 100) + 3);
    const price = Math.max(3, Math.min(97, probability - 8 + (k > 0 ? 2 : 0)));
    return build({ ...s, line, probability, price, grade: Math.max(40, s.grade - 6), id: `hm-sample-data-${index}-${k > 0 ? "hi" : "lo"}` });
  });
}

// Fictional filler so the list can be tested at a few hundred rows. Never real players.
const FILLER = ["ARI", "ATL", "BAL", "BUF", "CAR", "CHI", "CIN", "CLE", "DAL", "DEN", "DET", "GB", "HOU", "IND", "JAX", "KC"];
function filler(): MarketOpportunity[] {
  const out: MarketOpportunity[] = [];
  const stats = [["passing_yards", 230], ["rushing_yards", 62], ["receiving_yards", 58], ["receptions", 4.5]] as const;
  for (let i = 0; i < 90; i++) {
    const [family, base] = stats[i % 4]!;
    const a = FILLER[i % FILLER.length]!, b = FILLER[(i + 5) % FILLER.length]!;
    const line = Math.round(base * (0.8 + ((i * 7) % 9) / 20) * 2) / 2 + 0.5 - (Number.isInteger(Math.round(base * 2) / 2) ? 0 : 0);
    const price = 40 + ((i * 3) % 17);
    const probability = Math.min(80, price + 2 + ((i * 5) % 12));
    out.push(build({ name: `Fixture ${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[i % 26]}${"abcdefghij"[Math.floor(i / 26)]}`, matchup: `${a}-${b}`, family, line: Math.floor(line) + 0.5, price, probability, grade: 50 + ((i * 11) % 30), values: [1, 2, 3, 4, 5].map((n) => Math.round(line * (0.7 + ((i + n) % 6) / 10))), id: `hm-sample-data-f${i}` }));
  }
  return out;
}

const hero = specimens.map((s, i) => build({ ...s, values: s.values, id: "hm-sample-data-" + i }));
const ladders = specimens.flatMap((s, i) => ladderFor({ ...s, values: s.values, id: "hm-sample-data-" + i }, i));
const markets: MarketOpportunity[] = [...hero, ...ladders, ...filler()];

export const sampleBoard: MarketsPayload = {
  opportunities: markets,
  providers: [],
  fetchedAt: "2026-12-01T12:00:00Z",
};
