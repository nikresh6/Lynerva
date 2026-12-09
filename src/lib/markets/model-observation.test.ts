import { describe, it, expect } from "vitest";
import { recoverModelObservation } from "./model-observation";
import type { CanonicalMarket, MarketOpportunity } from "./types";
const now = Date.parse("2026-12-13T17:00:00Z"), kickoffAt = "2026-12-13T18:00:00.000Z";
const canonical = { key: "same-contract" } as CanonicalMarket;
const row = { canonical, isLive: false, model: { probabilityBps: 6400, factors: ["football estimate", "old price adjustment"], components: { injuryDnpSettlementBps: 4200 } }, modelObservation: { capturedAt: new Date(now - 600_000).toISOString(), kickoffAt, prePriceProbabilityBps: 7000, prePriceFactorCount: 1, revision: "v1" } } as unknown as MarketOpportunity;
describe("independent forecast observations", () => {
  it("reuses the pre-price estimate without compounding a previous price adjustment", () => {
    const reused = recoverModelObservation(row, canonical, kickoffAt, "v1", now, 900_000);
    expect(reused?.estimate.probabilityBps).toBe(7000);
    expect(reused?.estimate.factors).toEqual(["football estimate"]);
    expect(reused?.estimate.components?.injuryDnpSettlementBps).toBeNull();
    expect(reused?.observation.capturedAt).toBe(row.modelObservation?.capturedAt);
  });
  it("rejects obsolete, unrelated, rescheduled or started markets", () => {
    expect(recoverModelObservation(row, canonical, kickoffAt, "v2", now, 900_000)).toBeNull();
    expect(recoverModelObservation(row, canonical, kickoffAt, "v1", now, 1000)).toBeNull();
    expect(recoverModelObservation(row, { ...canonical, key: "other" }, kickoffAt, "v1", now, 900_000)).toBeNull();
    expect(recoverModelObservation(row, canonical, "2026-12-13T19:00:00.000Z", "v1", now, 900_000)).toBeNull();
    expect(recoverModelObservation(row, canonical, kickoffAt, "v1", Date.parse(kickoffAt), 100_000_000)).toBeNull();
  });
});
