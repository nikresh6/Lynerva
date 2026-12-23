/** What a cloud run should do now. Pure: scripts/cloud-run.ts reads the facts. Same weekly rhythm as scripts/week-refresh.mjs. */
const HOUR = 3_600_000;

export type RunFacts = {
  now: Date;
  /** Every game of the season: week, kickoff, and whether the final score is stored. */
  games: { week: number; kickoff: Date; final: boolean }[];
  /** The week now on the pages, and whether every part of it was published. */
  published: { week: number; complete: boolean } | null;
  /** Finished games that have forecasts and no result yet. */
  ungraded: number;
  lastReissue: Date | null;
};
export type RunPlan = { job: "independent-forecasts" | "intel-reissue" | "settle" | null; reason: string };

const chicago = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(at);
const weekday = (at: Date) => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", weekday: "short" }).format(at);

/**
 * A new week is forecast once the last one has been over for 14 hours, so its official statistics and the first injury
 * notes are in. It is tried again on every run until all parts are published. Thursday, Friday and Saturday it is issued
 * again, once each day, with that morning's injury report.
 */
export function planRun(f: RunFacts): RunPlan {
  const next = [...f.games].filter((g) => !g.final && g.kickoff > f.now).sort((a, b) => a.kickoff.getTime() - b.kickoff.getTime())[0];
  const settle: RunPlan = f.ungraded ? { job: "settle", reason: "finished games to grade" } : { job: null, reason: "nothing due" };
  if (!next) return settle;
  if (!f.published || next.week > f.published.week || !f.published.complete) {
    const before = Math.max(0, ...f.games.filter((g) => g.week < next.week).map((g) => g.kickoff.getTime()));
    return f.now.getTime() - before >= 14 * HOUR ? { job: "independent-forecasts", reason: "a new week to forecast" } : settle;
  }
  // The morning's injury files are in from 8 AM Chicago.
  const early = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "2-digit", hourCycle: "h23" }).format(f.now)) < 8;
  if (["Thu", "Fri", "Sat"].includes(weekday(f.now)) && !early && (!f.lastReissue || chicago(f.lastReissue) !== chicago(f.now))) return { job: "intel-reissue", reason: "the day's injury report" };
  return settle;
}

/**
 * Whether the score and player collector has work. It reads all its saved files back each time, which counts against the
 * free database transfer. Around games it runs every time: 14 hours before a kickoff for last changes to a pick, and
 * 3 to 20 hours after one for grades. Otherwise every eight hours is enough, since a pick can lock up to a week ahead.
 */
export function collectorDue(now: Date, kickoffs: readonly Date[], last: Date | null) {
  if (!last || now.getTime() - last.getTime() >= 7.5 * HOUR) return true;
  return kickoffs.some((k) => { const left = (k.getTime() - now.getTime()) / HOUR; return (left > 0 && left <= 14) || (left <= -3 && left >= -20); });
}
