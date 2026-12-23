import { profitOnTenAfterFees } from "@/lib/markets/math";
import type { ScorecardPick, WeeklyScorecard } from "@/lib/model/scorecard";

// [player, prop, grade, entry %, day of the week, won]
const rows: Array<[string, string, number, number, number, boolean]> = [
  ["Josh Allen", "over 250.5 passing yards", 95, 55, 14, true],
  ["Puka Nacua", "over 72.5 receiving yards", 93, 51, 17, true],
  ["Ja'Marr Chase", "over 6.5 receptions", 92, 56, 19, false],
  ["Saquon Barkley", "over 85.5 rushing yards", 91, 53, 20, true],
  ["Lamar Jackson", "over 42.5 rushing yards", 88, 52, 14, false],
  ["Justin Jefferson", "over 78.5 receiving yards", 86, 49, 17, true],
  ["Josh Allen", "over 28.5 rushing yards", 84, 57, 19, false],
  ["Puka Nacua", "over 5.5 receptions", 81, 54, 20, true],
  ["Saquon Barkley", "over 2.5 receptions", 78, 48, 17, false],
  ["Lamar Jackson", "over 220.5 passing yards", 75, 52, 19, true],
  ["Ja'Marr Chase", "over 80.5 receiving yards", 73, 55, 20, false],
];

const picks: ScorecardPick[] = rows.map(([player, prop, score, entry, day, won], index) => ({
  id: `hm-sample-data-pick-${index}`,
  rank: index + 1,
  slot: "Sample",
  title: `${player} ${prop}`,
  context: "Sample game",
  side: "yes",
  probabilityBps: (entry + 8) * 100,
  executablePriceBps: entry * 100,
  edgeBps: 800,
  score,
  frozenAt: `2026-09-${day}T16:00:00.000Z`,
  settledAt: `2026-09-${day}T21:00:00.000Z`,
  result: won ? "hit" : "miss",
  profitOnTen: profitOnTenAfterFees(entry * 100, won)!.net,
  trackingStatus: "locked",
}));

export const sampleWeeks: WeeklyScorecard[] = [{
  key: "hm-sample-data-week", label: "Sample week", season: 2026, week: 2, picks,
  settled: picks.length, hits: 6, misses: 5, profitOnTen: 0, roi: 0,
}];
