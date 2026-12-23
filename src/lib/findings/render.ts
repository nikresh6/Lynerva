// Stored finding records in, plain sentences out. No model writes this text.
// Every number printed is one stored in the record. Claims about what testing
// has shown come from docs/EVAL.md; update them when it changes.
import type { Finding, FindingsRecord, FindingType } from "./types";

export type Line = { type: FindingType; kind: Finding["kind"]; measured: string; variant: number; text: string; numbers: number[] };

export function confidenceWords(games: number) {
  if (games < 4) return "very little to go on";
  if (games < 8) return "an early read";
  if (games < 16) return "a fair amount of evidence";
  return "a long record";
}

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);

type Context = {
  name: string; stat: string; target: string; line: number | null; under: boolean;
  value: number; comparison: number; games: number; word: string; f: Finding;
};
type Phrase = (c: Context) => string;

const trend = (now: number, before: number) =>
  now > before * 1.1 ? "up" : now < before * 0.9 ? "down" : "steady";

const gameCount = (n: number) => `${n} ${plural(n, "game")}`;

const phrases: Record<Exclude<FindingType, "missing">, Phrase[]> = {
  outside_forecasts: [
    (c) => `The projection built from outside forecasts is ${c.value} ${c.stat}. On its own, that puts ${c.target} at about ${c.f.extra?.chance}%.`,
    (c) => `Outside forecasters, blended together, have ${c.name} near ${c.value} ${c.stat}. Taken alone, the chance of ${c.target} is about ${c.f.extra?.chance}%.`,
    (c) => `Start with the forecasters: their blend for ${c.name} is ${c.value} ${c.stat}. From that, ${c.target} looks about ${c.f.extra?.chance}% likely.`,
  ],
  history_pull: [
    (c) => `${c.name}'s own past games point to ${c.value}%, against ${c.comparison}% from the forecasts. Testing has not shown that mixing them helps.`,
    (c) => `Past results alone would say ${c.value}%, while the forecasts say ${c.comparison}%. The model mixes the two, though that mix is unproven.`,
    (c) => `There are two readings here: ${c.value}% from past games and ${c.comparison}% from forecasts. Blending them has not yet proven useful.`,
  ],
  teammate_change: [
    (c) => `Teammate availability moved the projection from ${c.comparison} to ${c.value} ${c.stat}. Huddlemark has not yet tested how accurate that step is.`,
    (c) => `With the teammate news included, the projection goes from ${c.comparison} to ${c.value} ${c.stat}. Treat that change as unproven.`,
    (c) => `Huddlemark changed ${c.comparison} ${c.stat} to ${c.value} for who is available around ${c.name}. That adjustment is still untested.`,
  ],
  injury: [
    (c) => `${c.name} is listed as ${c.f.value}. The model puts the chance of playing at ${c.comparison}%.`,
    (c) => `The injury report has ${c.name} as ${c.f.value}. Huddlemark estimates a ${c.comparison}% chance of playing, which is not a certainty.`,
    (c) => `Watch the injury report: ${c.name} is ${c.f.value}, with an estimated ${c.comparison}% chance to play.`,
  ],
  recent_form: [
    (c) => `${c.name} has averaged ${c.value} ${c.stat} over the last ${gameCount(c.games)}, ${c.line === null ? "" : `next to a line of ${c.line}. `}That is ${c.word}.`,
    (c) => `Over the last ${gameCount(c.games)}, ${c.name} has averaged ${c.value} ${c.stat}. It is ${c.word}, not a promise.`,
    (c) => `Lately ${c.name} has averaged ${c.value} ${c.stat}, counting ${gameCount(c.games)}. Read that as ${c.word}.`,
  ],
  line_record: [
    (c) => `${c.name} has had ${c.target} in ${c.value} of the last ${gameCount(c.games)}. That is ${c.word}.`,
    (c) => `In ${c.value} of ${gameCount(c.games)}, ${c.name} finished with ${c.target}. Past games show what happened, not what will.`,
    (c) => `The record against this mark is ${c.value} of ${c.games} for ${c.target}. Treat it as ${c.word}.`,
  ],
  workload: [
    (c) => trend(c.value, c.comparison) === "steady"
      ? `The workload has been steady: about ${c.value} ${c.f.measured} lately, against ${c.comparison} earlier.`
      : `The workload is ${trend(c.value, c.comparison)}: ${c.value} ${c.f.measured} a game lately, against ${c.comparison} earlier.`,
    (c) => `${c.name} has been getting ${c.value} ${c.f.measured} a game in recent weeks. Before that it was ${c.comparison}.`,
    (c) => `Recent games show ${c.value} ${c.f.measured} for ${c.name}, compared with ${c.comparison} before. More chances do not always mean more production.`,
  ],
  source_spread: [
    (c) => `The ${c.games} forecasts range from ${c.value} to ${c.comparison} ${c.stat}. They tend to miss together, so agreement adds little.`,
    (c) => `Forecasters run from ${c.value} at the low end to ${c.comparison} at the high end. They often share the same blind spots.`,
    (c) => `There are ${c.games} outside numbers, the lowest ${c.value} and the highest ${c.comparison}. Do not count them as separate proof.`,
  ],
  opponent_history: [
    (c) => `Against ${c.f.extra?.opponent}, ${c.name} has averaged ${c.value} ${c.stat} across ${gameCount(c.games)} on record. That is ${c.word}.`,
    (c) => `There ${c.games === 1 ? "is" : "are"} ${gameCount(c.games)} against ${c.f.extra?.opponent} on record, averaging ${c.value} ${c.stat}. It is history, not a matchup rating.`,
    (c) => `${c.name} averaged ${c.value} ${c.stat} in ${gameCount(c.games)} against ${c.f.extra?.opponent}. Too few meetings can easily mislead.`,
  ],
  range: [
    (c) => `The model treats ${c.value} to ${c.comparison} ${c.stat} as a usual range. Results outside it are quite possible.`,
    (c) => `A normal day could land anywhere from ${c.value} to ${c.comparison} ${c.stat}, by the model's estimate.`,
    (c) => `Expect a wide spread: somewhere around ${c.value} to ${c.comparison} ${c.stat}. A single game swings a lot.`,
  ],
  market_price: [
    (c) => `Huddlemark puts ${c.target} at ${c.value}%, and the market price implies about ${c.comparison}%. In testing, this model has not beaten the market price.`,
    (c) => `The model says ${c.value}% for ${c.target}. The price suggests ${c.comparison}%. So far the price has been at least as accurate.`,
    (c) => `For ${c.target}, the model reads ${c.value}% and the price reads ${c.comparison}%. A gap between them is not proof of value.`,
  ],
};

const gaps: Record<string, Phrase[]> = {
  outside_forecasts: [
    (c) => `No outside forecast for ${c.name} is saved here, so there is less to lean on.`,
    (c) => `Outside forecasts are missing for ${c.name}. That leaves the estimate on thinner ground.`,
    (c) => `We have no outside projection for ${c.name} this time.`,
  ],
  history: [
    (c) => `There are not enough games on record for ${c.name} to say much from history.`,
    (c) => `${c.name} has a very short game record, so past results tell us little.`,
    (c) => `History is thin for ${c.name}. Lean on it lightly.`,
  ],
  workload: [
    () => `No workload trend is attached to this prediction.`,
    () => `Changes in usage could not be measured from what is saved.`,
    () => `How much work the player has been getting is not recorded here.`,
  ],
  injury_report: [
    (c) => `No injury report is attached to this prediction. That does not prove ${c.name} is healthy.`,
    (c) => `We have no injury details saved for ${c.name} here. Check the latest news before kickoff.`,
    () => `Injury details are not recorded with this prediction, so late news could change things.`,
  ],
  opponent_defense: [
    () => `Huddlemark does not yet rate the opposing defense on its own.`,
    () => `There is no separate adjustment for this defense beyond what outside forecasts already include.`,
    () => `Defensive strength is not measured here, apart from whatever the forecasters built in.`,
  ],
  market_price: [
    () => `No market price is saved, so there is nothing to compare against.`,
    () => `A market price was not recorded for this prediction.`,
    () => `Without a saved price, we cannot say how the market sees it.`,
  ],
};

export const variantCount = Object.fromEntries(
  [...Object.entries(phrases), ...Object.entries(gaps).map(([k, v]) => [`missing:${k}`, v] as const)]
    .map(([type, list]) => [type, list.length]),
);

// FNV-1a: the same player and week always get the same wording.
function hash(text: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

export function render(record: FindingsRecord): Line[] {
  const stat = record.family.replaceAll("_", " ");
  const under = record.direction === "under";
  const line = record.line;
  const target = line === null ? stat
    : under ? `${Number.isInteger(line) ? "fewer than" : "under"} ${line} ${stat}`
    : Number.isInteger(line) ? `${line} or more ${stat}` : `more than ${line} ${stat}`;

  return record.findings.map((f) => {
    const list = f.type === "missing" ? gaps[f.measured]! : phrases[f.type];
    const variant = hash(`${record.player}|${record.season}|${record.week}|${f.type}|${f.measured}`) % list.length;
    const games = f.sampleSize ?? 0;
    const text = list[variant]!({
      name: record.player, stat, target, line, under, f, games, word: confidenceWords(games),
      value: Number(f.value), comparison: Number(f.comparison),
    });
    const numbers = [f.value, f.comparison, f.sampleSize, record.line, ...Object.values(f.extra ?? {})]
      .filter((n): n is number => typeof n === "number");
    return { type: f.type, kind: f.kind, measured: f.type === "missing" ? f.measured : "", variant, text, numbers };
  });
}
