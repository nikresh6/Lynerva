export function outcome(
  value: number | undefined,
  status: string | undefined,
  complete: boolean,
) {
  if (!complete) return null;
  const inactive = ["INA", "RES", "SUS", "PUP", "CUT", "DEV", "RET"].includes(
    status ?? "",
  );
  if (value !== undefined && Number.isFinite(value) && value !== 0)
    return inactive ? null : value;
  if (inactive) return "inactive" as const;
  return status === "ACT" ? 0 : null;
}
export function allocate(
  weights: number[],
  allowed: boolean[],
  volume: number,
) {
  if (
    weights.length !== allowed.length ||
    !(volume >= 0) ||
    weights.some((w) => !Number.isFinite(w) || w < 0)
  )
    throw Error("Invalid weights");
  const clean = weights.map((w, i) => (allowed[i] ? w : 0));
  const total = clean.reduce((s, v) => s + v, 0);
  return clean.map((w) => (total ? (volume * w) / total : 0));
}
export type Evaluation = {
  model: string;
  stat: string;
  actual: number | "inactive";
  mean: number;
  bounds?: number[];
  positive?: number;
};
export function measure(rows: Evaluation[]) {
  const groups = new Map<string, Evaluation[]>();
  for (const r of rows) {
    if (r.actual === "inactive") continue;
    const key = r.model + "|" + r.stat;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  return [...groups.values()].map((group) => {
    const { model, stat } = group[0]!,
      n = group.length;
    const avg = (fn: (r: Evaluation, y: number) => number) =>
      group.reduce((s, r) => s + fn(r, Number(r.actual)), 0) / n;
    return {
      model,
      stat,
      n,
      mae: avg((r, y) => Math.abs(r.mean - y)),
      bias: avg((r, y) => r.mean - y),
      coverage: group.every((r) => r.bounds?.length === 2)
        ? avg((r, y) => +(r.bounds![0]! <= y && r.bounds![1]! >= y))
        : null,
      brierPositive: group.every((r) => r.positive !== undefined)
        ? avg((r, y) => (r.positive! - Number(y > 0)) ** 2)
        : null,
    };
  });
}
export type Usage = {
  id: string;
  name: string;
  pos: string;
  allowed: boolean;
  history: {
    attempts: number;
    carries: number;
    targets: number;
    passingYards: number;
    rushingYards: number;
    receivingYards: number;
  }[];
};
export const volumeKeys = ["attempts", "carries", "targets"] as const;
type Volume = (typeof volumeKeys)[number];
type Totals = Record<Volume, number>;
const yards = {
  attempts: "passingYards",
  carries: "rushingYards",
  targets: "receivingYards",
} as const;
// Shrink opportunity rates toward league rates. Reweight each role using
// completed team games, keeping absences as zero rather than dropping games.
export function workload(
  players: Usage[],
  history: Totals[],
  opponent: Totals[],
  prior: Totals,
  rates: Totals,
  soleQuarterback = false,
  aligned?: Usage[],
) {
  const budget = {} as Totals;
  const picks = players.map((p) => ({
    id: p.id,
    name: p.name,
    pos: p.pos,
    stats: {} as Record<string, number>,
  }));
  for (const k of volumeKeys) {
    const team = history.slice(-5),
      def = opponent.slice(-5);
    const base =
      (team.reduce((s, g) => s + g[k], 0) + 3 * prior[k]) / (team.length + 3);
    const env =
      (def.reduce((s, g) => s + g[k], 0) + 8 * prior[k]) / (def.length + 8);
    budget[k] = Math.max(0, base + (env - prior[k]) * 0.5);
    if (k === "targets") budget[k] = Math.min(budget[k], budget.attempts);
    const weights = players.map((p) =>
      p.history
        .slice(-5)
        .reverse()
        .reduce(
          (s, g, i) => s + g[k] * Math.pow(k === "attempts" ? 0.38 : 0.78, i),
          0,
        ),
    );
    // Test persistent changes in share on the same team dates, avoiding
    // runaway boosts from a single high-volume game or a missing date.
    if(aligned && k==="carries" && history.length>=5){
      for(const [i,p] of players.entries()){
        const dates=aligned.find(r=>r.id===p.id)?.history;
        if(!dates||dates.length!==history.length||p.history.length<3)continue;
        const shares=dates.slice(-5).map((g,j)=>g[k]/Math.max(1,history[history.length-5+j]![k]));
        const priorShare=(shares[0]!+shares[1]!+shares[2]!)/3;
        const change=Math.min(shares[3]!,shares[4]!)-priorShare;
        if(change>=.10){
          weights[i]=weights[i]!*(1+Math.min(.30,change));
        }
      }
    }
    if (k === "attempts") {
      const qbs = players
        .map((p, i) => ({ p, i }))
        .filter(({ p }) => p.allowed && p.pos === "QB")
        .sort((a, b) => weights[b.i]! - weights[a.i]!);
      const lead = qbs[0];
      // A single eligible passer with no recent attempts otherwise receives zero.
      if(soleQuarterback&&lead&&qbs.length===1&&weights[lead.i]===0){
        weights.fill(0);
        weights[lead.i]=1;
      }
      if (
        lead &&
        weights[lead.i]! > 0 &&
        (lead.p.history.at(-1)?.attempts??0) >= 0.8 * history.at(-1)!.attempts
      ) {
        const others = weights.reduce(
          (s, v, i) => s + (players[i]!.allowed && i !== lead.i ? v : 0),
          0,
        );
        weights[lead.i] = Math.max(weights[lead.i]!, (others * 0.937) / 0.063);
      }
    }
    const shares = allocate(
      weights,
      players.map((p) => p.allowed),
      budget[k],
    );
    players.forEach((p, i) => {
      if (!p.allowed || !weights[i]) return;
      const stat = yards[k],
        exposure = p.history.reduce((s, g) => s + g[k], 0);
      const shrink = k === "attempts" ? 100 : 30;
      const rate =
        (p.history.reduce((s, g) => s + g[stat], 0) + shrink * rates[k]) /
        (exposure + shrink);
      picks[i]!.stats[k] = shares[i]!;
      picks[i]!.stats[stat] = shares[i]! * rate;
    });
  }
  return { budget, picks: picks.filter((p) => Object.keys(p.stats).length) };
}

// Fit a separate yield correction using observations available at lock time.
// Shrink toward no change with 150 pseudo-observations and cap extrapolation.
// Never change the hierarchical workload budget or the incumbent forecast.
export function learnYield(
  rows: (Evaluation & { game: string; observed: number })[],
  cutoff: number,
) {
  const result: Record<string, { factor: number; n: number; games: number }> =
    {};
  for (const stat of ["passingYards", "rushingYards", "receivingYards"]) {
    const a = rows.filter(
      (r) =>
        r.model === "workload-v1" &&
        r.observed < cutoff &&
        r.stat === stat &&
        r.actual !== "inactive",
    );
    const games = new Set(a.map((r) => r.game)).size;
    if (games < 8 || a.length < 30) continue;
    const predicted = a.reduce((s, r) => s + r.mean, 0);
    if (predicted <= 0) continue;
    const ratio = a.reduce((s, r) => s + Number(r.actual), 0) / predicted;
    result[stat] = {
      factor: Math.max(
        0.9,
        Math.min(1.1, 1 + ((ratio - 1) * a.length) / (a.length + 150)),
      ),
      n: a.length,
      games,
    };
  }
  return result;
}
