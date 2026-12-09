// Pure scheduling policy. The existing free scheduler wakes every 15 minutes.
// Market data and forecast evaluation have independent attempt clocks.
export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const HEARTBEAT_MINUTES = 15;
export type CollectionMode = "standby" | "game-day" | "pregame" | "postgame" | "offseason" | "schedule-unavailable";
export type CollectionState = {
  lastMarketAttemptAt: number | null;
  lastProjectionAttemptAt: number | null;
  lastMarketSuccessAt: number | null;
  lastProjectionSuccessAt: number | null;
  lastGradeAttemptAt: number | null;
};
export const EMPTY_COLLECTION_STATE: CollectionState = {
  lastMarketAttemptAt: null, lastProjectionAttemptAt: null,
  lastMarketSuccessAt: null, lastProjectionSuccessAt: null, lastGradeAttemptAt: null,
};
export function localGameDate(epoch: number) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(epoch));
  const part = (type: string) => parts.find(p => p.type === type)?.value;
  return [part("year"), part("month"), part("day")].join("-");
}
export function parseCollectionState(value: unknown, now: number): CollectionState {
  const state = { ...EMPTY_COLLECTION_STATE };
  if (!value || typeof value !== "object") return state;
  for (const key of Object.keys(state) as Array<keyof CollectionState>) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === "number" && Number.isFinite(v) && v > 0 && v <= now + MINUTE) state[key] = v;
  }
  return state;
}
const due = (last: number | null, interval: number, now: number) => last === null || now - last >= interval;
export function planCollection(now: number, kickoffs: number[], scheduleAvailable: boolean, state: CollectionState) {
  const times = [...new Set(kickoffs.filter(Number.isFinite))].sort((a,b)=>a-b);
  const today = localGameDate(now);
  const todays = times.filter(t => localGameDate(t) === today);
  const future = times.filter(t => t > now && t <= now + 10 * DAY);
  const next = future[0] ?? null;
  const todayNext = todays.find(t => t > now) ?? null;
  const recentFinalWindow = times.some(t => t <= now - 150 * MINUTE && t >= now - 12 * 60 * MINUTE);
  let mode: CollectionMode = "standby", marketMinutes = 1440, projectionMinutes = 1440;
  if (!scheduleAvailable) mode = "schedule-unavailable";
  else if (todayNext !== null) {
    const remaining = (todayNext - now) / MINUTE;
    mode = remaining <= 180 ? "pregame" : "game-day";
    if (remaining > 360) { marketMinutes = 60; projectionMinutes = 120; }
    else if (remaining > 180) { marketMinutes = 30; projectionMinutes = 60; }
    else if (remaining > 60) { marketMinutes = 15; projectionMinutes = 30; }
    else { marketMinutes = HEARTBEAT_MINUTES; projectionMinutes = 15; }
  } else if (todays.length || recentFinalWindow) mode = "postgame";
  else if (next === null) mode = "offseason";
  const collects = mode === "standby" || mode === "game-day" || mode === "pregame";
  const marketDue = collects && due(state.lastMarketAttemptAt, marketMinutes * MINUTE, now);
  // A model retry is never triggered on each quote tick after a failed run.
  const projectionDue = marketDue && due(state.lastProjectionAttemptAt, projectionMinutes * MINUTE, now);
  const gradeDue = scheduleAvailable && recentFinalWindow && due(state.lastGradeAttemptAt, 30 * MINUTE, now);
  return {
    mode, marketMinutes, projectionMinutes, marketDue, projectionDue, gradeDue,
    nextKickoffAt: next === null ? null : new Date(next).toISOString(),
    nextMarketDueAt: collects ? new Date(Math.max(now, (state.lastMarketAttemptAt ?? 0) + marketMinutes * MINUTE)).toISOString() : null,
  };
}
