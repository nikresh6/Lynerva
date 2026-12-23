/** Exact interval of the quarantined collection run, shared by SQL and pure research. */
export const QUARANTINE = { from: "2026-12-15T20:14:00-06:00", to: "2026-12-15T20:16:00-06:00" } as const;
const start = Date.parse(QUARANTINE.from), end = Date.parse(QUARANTINE.to);
export const isQuarantinedAt = (writtenAt: number) => writtenAt >= start && writtenAt < end;
