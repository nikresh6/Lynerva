import "server-only";
import { acquireJobLease } from "./job-lease";
import { readCollectionSchedule, readCollectionState, writeCollectionState } from "./collection-state";
import { planCollection, MINUTE } from "./collection-policy";
import { getFreshMarketOpportunities, type MarketsPayload } from "@/lib/markets/service";
import { persistMarkets } from "@/lib/markets/persist";
import { captureContextResearch } from "@/lib/model/context-research";
import { withJobTelemetry } from "@/lib/operations/job-telemetry";
import { metricOutcome, metricCount } from "@/lib/operations/metrics";

async function persistPregameSnapshot(snapshot: MarketsPayload) {
  const pregame = snapshot.opportunities.filter(m => !m.isLive && m.canonical &&
    m.model.probabilityBps !== null && m.executablePriceBps !== null &&
    !!m.scheduledKickoffAt && Date.parse(m.scheduledKickoffAt) > Date.now());
  const counts = new Map<string, number>();
  const keep = pregame.toSorted((a,b) => (b.lynervaScore ?? -1) - (a.lynervaScore ?? -1)).filter(m => {
    const key = m.canonical?.matchup ?? "";
    const count = counts.get(key) ?? 0;
    if (count >= 10) return false;
    counts.set(key, count + 1);
    return true;
  }).slice(0, 160);
  if (keep.length) await persistMarkets({ ...snapshot, opportunities: keep }, {
    snapshotOnly: true, captureSourceProjections: snapshot.collectionKind !== "quotes",
  });
}
export async function runCollectionTick() {
  // Fixed lease length, independent of adaptive cadence. A worker crash cannot
  // overlap another invocation; the attempt clock is written before upstream calls.
  const lease = await acquireJobLease("collection-tick:v2", 600);
  if (!lease) return { skipped: true, reason: "lease-active" };
  try {
    const now = Date.now();
    const schedule = await readCollectionSchedule(now);
    const state = await readCollectionState(now);
    const plan = planCollection(now, schedule.games.map(g => Date.parse(g.kickoffAt)), schedule.available, state);
    // Idle heartbeats do not generate a telemetry database row or a provider request.
    if (!plan.marketDue) return { skipped: true, ...plan };
    return await withJobTelemetry("collection-tick", async () => {
      state.lastMarketAttemptAt = now;
      if (plan.projectionDue) state.lastProjectionAttemptAt = now;
      await writeCollectionState(state);
      const payload = await getFreshMarketOpportunities({
        pregameSchedule: schedule.games,
        quoteOnly: !plan.projectionDue,
        modelMaxAgeMs: plan.projectionMinutes * MINUTE,
      });
      if (payload.stale || !payload.opportunities.length) {
        metricOutcome("skipped", "no-new-verified-snapshot");
        return { skipped: true, reason: "no-new-verified-snapshot", ...plan };
      }
      await persistPregameSnapshot(payload);
      if(payload.collectionKind==="full"&&!payload.fixtureMode){
        try{await captureContextResearch(payload.opportunities);}catch{metricCount("contextResearchCaptureFailures");}
      }
      state.lastMarketSuccessAt = Date.now();
      if (plan.projectionDue) state.lastProjectionSuccessAt = Date.now();
      await writeCollectionState(state);
      metricCount("publishedRows", payload.opportunities.length);
      return { skipped: false, ...plan, collectionKind: payload.collectionKind, fetchedAt: payload.fetchedAt };
    });
  } finally {
    await lease.retryAfter(1).catch(() => undefined);
  }
}
