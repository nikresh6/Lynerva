import type { CanonicalMarket, MarketOpportunity, ModelEstimate } from "./types";
export type ModelObservation = {
  capturedAt: string;
  kickoffAt: string;
  prePriceProbabilityBps: number | null;
  prePriceFactorCount: number;
  revision: string;
  contextObservationId?: string | null;
};
export function recoverModelObservation(previous: MarketOpportunity | undefined, canonical: CanonicalMarket, kickoffAt: string, revision: string, now: number, maxAgeMs: number): { estimate: ModelEstimate; observation: ModelObservation } | null {
  const observation = previous?.modelObservation;
  if (!previous || !observation || previous.isLive || previous.canonical?.key !== canonical.key ||
      observation.kickoffAt !== kickoffAt || observation.revision !== revision) return null;
  const captured = Date.parse(observation.capturedAt), kickoff = Date.parse(kickoffAt);
  if (!Number.isFinite(captured) || !Number.isFinite(kickoff) || captured > now || now >= kickoff ||
      now - captured > maxAgeMs || captured >= kickoff ||
      !Number.isInteger(observation.prePriceFactorCount) || observation.prePriceFactorCount < 0 ||
      observation.prePriceFactorCount > previous.model.factors.length ||
      (observation.prePriceProbabilityBps !== null && (!Number.isFinite(observation.prePriceProbabilityBps) ||
      observation.prePriceProbabilityBps < 0 || observation.prePriceProbabilityBps > 10000))) return null;
  return { observation, estimate: {
    ...previous.model, probabilityBps: observation.prePriceProbabilityBps,
    factors: previous.model.factors.slice(0, observation.prePriceFactorCount),
    ...(previous.model.components ? { components: { ...previous.model.components, injuryDnpSettlementBps: null } } : {}),
  } };
}
