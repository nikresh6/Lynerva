/**
 * Prospective forecast freezing (Phase 12). Pure: it builds the exact rows for prospective_forecasts
 * from a point-in-time snapshot. The database then refuses any later change (db/migrations/0001).
 *
 * Rules (frozen in docs/PROSPECTIVE_PROTOCOL.md):
 * - Only inputs observed before generation, not written by the quarantined run, and from a source the
 *   registry allows to be stored and researched are used. Every exclusion is recorded in data_quality.
 * - With no eligible projection, nothing is written and the reason is returned. No synthetic forecast.
 * - A market price is stored only when its source may be stored, with its source and observation time.
 *   Strategies may use a row only if it is genuinely prospective and has such a price.
 * - Every model version receives the same frozen inputs and the same input hash. The active version is
 *   "active"; any other is "shadow" and never reaches published grades.
 */
import { createHash } from "node:crypto";
import { derivedPermits } from "@/lib/governance/registry";
import "@/lib/governance/sources";
import { engineSettings, settingsForVersion } from "@/lib/learning/engine-settings";
import { historyBlendWeight } from "@/lib/model/history-blend";
import { propDistribution, propOverProbability } from "@/lib/model/prop-distribution";
import { isQuarantinedAt } from "./pit";

export const PROTOCOL_VERSION = "prospective-v1";
/** Parameter version: the registry decisions the versions above are read from. */
export const PARAMETER_VERSION = "registry-2026-12-16";

export type SnapshotKind = "live" | "simulation" | "reconstruction" | "experiment";
export type Category = "prospective" | "late" | "historical_simulation" | "reconstructed" | "experimental";

export type ProjectionInput = { sourceId: string; value: number; observedAt: Date; writtenAt: Date };
export type ForecastSnapshot = {
  kind: SnapshotKind;
  generatedAt: Date;
  cutoffAt: Date;
  marketKey: string;
  gameId: string;
  playerId: string | null;
  statistic: string;
  family: string;
  threshold: number;
  direction: "over" | "under";
  stdDev: number;
  projections: ProjectionInput[];
  history: { hitProbability: number; games: number; roleContinuity: number } | null;
  price: { sourceId: string; priceBps: number; observedAt: Date } | null;
  feeBps: number | null;
};

export function categorize(kind: SnapshotKind, generatedAt: Date, cutoffAt: Date): Category {
  if (kind === "simulation") return "historical_simulation";
  if (kind === "reconstruction") return "reconstructed";
  if (kind === "experiment") return "experimental";
  return generatedAt.getTime() < cutoffAt.getTime() ? "prospective" : "late";
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value instanceof Date) return value.toISOString();
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical((value as Record<string, unknown>)[key])]));
  }
  return value;
}
export const inputHash = (inputs: unknown) => createHash("sha256").update(JSON.stringify(canonical(inputs))).digest("hex");

// Paper research is the owner's. Every stored row keeps its source ids, and screens gate on them per viewer.
const RESEARCH_AUDIENCE = "owner" as const;

export type FrozenRow = {
  id: string;
  category: Category;
  model_role: "active" | "shadow";
  model_version: string;
  parameter_version: string;
  protocol_version: string;
  market_key: string;
  game_id: string;
  player_id: string | null;
  statistic: string;
  threshold: number;
  direction: "over" | "under";
  generated_at: Date;
  cutoff_at: Date;
  expected_value: number;
  distribution: Record<string, unknown>;
  probability_bps: number;
  published_probability_bps: number | null;
  market_price_bps: number | null;
  price_source_id: string | null;
  price_observed_at: Date | null;
  fee_bps: number | null;
  strategy_eligible: boolean;
  uncertainty: Record<string, unknown>;
  inputs: unknown[];
  input_hash: string;
  source_versions: Record<string, string>;
  data_quality: Record<string, unknown>;
  context: Record<string, unknown>;
};

export type FreezeResult = { rows: FrozenRow[]; unavailable: string | null; blockedSources: string[] };

export function freezeForecasts(snapshot: ForecastSnapshot, versions: string[]): FreezeResult {
  const excluded: { sourceId: string; reason: string }[] = [];
  const blocked = new Set<string>();
  const eligible = snapshot.projections.filter((p) => {
    if (!derivedPermits([p.sourceId], "store", RESEARCH_AUDIENCE).ok || !derivedPermits([p.sourceId], "research", RESEARCH_AUDIENCE).ok) {
      blocked.add(p.sourceId);
      return false;
    }
    if (isQuarantinedAt(p.writtenAt.getTime())) return void excluded.push({ sourceId: p.sourceId, reason: "quarantined" });
    if (p.observedAt.getTime() > snapshot.generatedAt.getTime()) return void excluded.push({ sourceId: p.sourceId, reason: "observed after generation" });
    return Number.isFinite(p.value);
  });
  const blockedSources = [...blocked].sort();
  if (!eligible.length) {
    return { rows: [], unavailable: `no eligible projection (${blockedSources.length} source(s) not permitted, ${excluded.length} excluded)`, blockedSources };
  }

  const category = categorize(snapshot.kind, snapshot.generatedAt, snapshot.cutoffAt);
  let priceNote: string | null = null;
  let price = snapshot.price;
  if (price && !(derivedPermits([price.sourceId], "store", RESEARCH_AUDIENCE).ok && derivedPermits([price.sourceId], "research", RESEARCH_AUDIENCE).ok)) {
    priceNote = `${price.sourceId} may not be stored`;
    price = null;
  } else if (price && price.observedAt.getTime() > snapshot.generatedAt.getTime()) {
    priceNote = "price observed after generation";
    price = null;
  }

  const mean = eligible.reduce((sum, p) => sum + p.value, 0) / eligible.length;
  const curve = propOverProbability({ family: snapshot.family, threshold: snapshot.threshold, mean, stdDev: snapshot.stdDev });
  const inputs = eligible
    .map((p) => ({ sourceId: p.sourceId, value: p.value, observedAt: p.observedAt.toISOString() }))
    .sort((a, b) => a.sourceId.localeCompare(b.sourceId));
  const hashed = inputHash({ inputs, history: snapshot.history, stdDev: snapshot.stdDev, threshold: snapshot.threshold, family: snapshot.family, price });
  const active = engineSettings().modelVersion;

  const rows = versions.map((version): FrozenRow => {
    const settings = settingsForVersion(version);
    const weight =
      historyBlendWeight({
        historyBlend: settings.historyBlend,
        hasCurve: true,
        hasHistory: snapshot.history !== null,
        games: snapshot.history?.games ?? 0,
        roleContinuity: snapshot.history?.roleContinuity ?? 1,
      }) ?? 0;
    const over = snapshot.history ? curve * (1 - weight) + snapshot.history.hitProbability * weight : curve;
    const probability = snapshot.direction === "over" ? over : 1 - over;
    const role = version === active ? "active" : "shadow";
    return {
      id: `pf_${inputHash({ version, key: snapshot.marketKey, hashed, kind: snapshot.kind }).slice(0, 32)}`,
      category,
      model_role: role,
      model_version: version,
      parameter_version: PARAMETER_VERSION,
      protocol_version: PROTOCOL_VERSION,
      market_key: snapshot.marketKey,
      game_id: snapshot.gameId,
      player_id: snapshot.playerId,
      statistic: snapshot.statistic,
      threshold: snapshot.threshold,
      direction: snapshot.direction,
      generated_at: snapshot.generatedAt,
      cutoff_at: snapshot.cutoffAt,
      expected_value: mean,
      distribution: { ...propDistribution(snapshot.family, snapshot.threshold), mean, stdDev: snapshot.stdDev, historyBlendWeight: weight },
      probability_bps: Math.round(probability * 10_000),
      published_probability_bps: role === "active" && category === "prospective" ? Math.round(probability * 10_000) : null,
      market_price_bps: price?.priceBps ?? null,
      price_source_id: price?.sourceId ?? null,
      price_observed_at: price?.observedAt ?? null,
      fee_bps: price ? snapshot.feeBps : null,
      strategy_eligible: category === "prospective" && price !== null && role === "active",
      uncertainty: { sourceSpread: Math.max(...eligible.map((p) => p.value)) - Math.min(...eligible.map((p) => p.value)), sources: eligible.length },
      inputs,
      input_hash: hashed,
      source_versions: Object.fromEntries(eligible.map((p) => [p.sourceId, p.observedAt.toISOString()])),
      data_quality: { eligibleSources: eligible.length, excluded, blockedSources, ...(priceNote ? { price: priceNote } : {}) },
      context: {},
    };
  });
  return { rows, unavailable: null, blockedSources };
}
