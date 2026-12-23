/** What must be true for the private worker to be trusted without anyone watching. Pure: scripts/worker-health.ts reads the facts. */
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

export type WorkerFacts = {
  now: number;
  /** Whether this machine keeps the records. */
  active: boolean;
  /** Kickoffs from two weeks back to two weeks ahead, with what is saved for each. */
  games: { id: string; kickoff: number; forecasts: number; outcomes: number }[];
  /** When the minute timer last wrote its log. */
  timerAt: number | null;
  prices: { okAt: number | null; lastStatus: string | null; lastError: string | null };
  /** Paper bets whose game started over three days ago and that still have no result. */
  openOldBets: number;
  collectorAt: number | null;
  /** Null when there is none yet, undefined when this machine makes no backups. */
  backupAt: number | null | undefined;
  diskFree: number;
  /** Set in the cloud (docs/CLOUD.md): prices are read every half hour, hourly at night, and again just before a kickoff. */
  cloud?: { /** Games started in the last two days with no price read in their final 15 minutes. */ noClosing: string[] };
};

const ago = (now: number, at: number | null) => (at === null ? "never" : now - at < 2 * HOUR ? `${Math.round((now - at) / MIN)} minutes ago` : now - at < 2 * DAY ? `${Math.round((now - at) / HOUR)} hours ago` : `${Math.round((now - at) / DAY)} days ago`);
const late = (now: number, at: number | null, limit: number) => at === null || now - at > limit;

/** Plain sentences, most urgent first. Empty means everything is running. */
export function workerProblems(f: WorkerFacts): string[] {
  if (!f.active) return ["This machine is standing by, so it keeps no records."];
  const { now } = f, out: string[] = [];
  const next = Math.min(...f.games.filter((g) => g.kickoff > now).map((g) => g.kickoff)), last = Math.max(...f.games.filter((g) => g.kickoff <= now).map((g) => g.kickoff));
  if (!f.cloud && late(now, f.timerAt, 15 * MIN)) out.push(`The minute timer last ran ${ago(now, f.timerAt)}.`);
  // Same rhythm as RULES["desk-collect"], with room for one missed run.
  const priceLimit = f.cloud ? (next - now <= 7 * DAY ? 2.5 * HOUR : Infinity) : next - now <= 3 * HOUR ? 15 * MIN : next - now <= 7 * DAY ? 90 * MIN : now - last <= 3 * DAY ? 13 * HOUR : Infinity;
  if (late(now, f.prices.okAt, priceLimit) && priceLimit !== Infinity) out.push(`Prices were last read ${ago(now, f.prices.okAt)}${f.prices.lastStatus && f.prices.lastStatus !== "succeeded" ? ` (${f.prices.lastStatus}${f.prices.lastError ? `: ${f.prices.lastError}` : ""})` : ""}.`);
  if (f.cloud?.noClosing.length) out.push(`No price was read just before kickoff for ${f.cloud.noClosing.join(", ")}.`);
  const names = (list: { id: string }[]) => list.slice(0, 4).map((g) => g.id).join(", ") + (list.length > 4 ? ` and ${list.length - 4} more` : "");
  const bare = f.games.filter((g) => g.kickoff > now && g.kickoff - now <= 2 * DAY && !g.forecasts);
  if (bare.length) out.push(`No saved forecast yet for ${names(bare)}.`);
  const missed = f.games.filter((g) => g.kickoff <= now && !g.forecasts && now - g.kickoff <= 8 * DAY);
  if (missed.length) out.push(`Started without a saved forecast: ${names(missed)}.`);
  const unsettled = f.games.filter((g) => now - g.kickoff > (f.cloud ? 2 : 8) * DAY && g.forecasts && !g.outcomes);
  if (unsettled.length) out.push(`Finished but not graded: ${names(unsettled)}.`);
  if (f.openOldBets) out.push(`${f.openOldBets} paper bets have waited over three days for a result.`);
  if (Number.isFinite(next) && next - now <= 7 * DAY && late(now, f.collectorAt, f.cloud ? 1.5 * DAY : 5 * DAY)) out.push(`The score and player collector last ran ${ago(now, f.collectorAt)}.`);
  if (f.backupAt !== undefined && late(now, f.backupAt, 36 * HOUR)) out.push(f.backupAt === null ? "No backup has been made yet." : `The last backup was ${ago(now, f.backupAt)}.`);
  if (f.diskFree < 0.15) out.push(`Only ${Math.round(f.diskFree * 100)}% of the ${f.cloud ? "free database space" : "disk"} is ${f.cloud ? "left" : "free"}.`);
  return out;
}
