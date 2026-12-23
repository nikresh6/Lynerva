/**
 * Sends public results from this Mac, or from the private cloud database, to the hosted site's database, then tells the site to rebuild its pages.
 * Never sends private data (src/lib/ops/site-publish.ts decides), never reads from the site, never runs a job there.
 *
 *   npm run site:publish                 send what changed since the last send
 *   npm run site:publish -- --dry-run    say what would be sent, connect to nothing outside this Mac
 *   npm run site:publish -- --init       set up the tables of a new, empty hosted database, then send everything
 *   npm run site:publish -- --all        send everything again
 *
 * Settings, in .env.local on this Mac only: HUDDLEMARK_PUBLISH_DATABASE_URL (the hosted database),
 * HUDDLEMARK_PUBLISH_SITE (https://...) and HUDDLEMARK_PUBLISH_SECRET (the same value on the host).
 * HUDDLEMARK_PUBLISH_CLOUD=1 is the cloud run (docs/CLOUD.md): private database to public database in the same project.
 * The collector's results, the site's address and the record of what was sent are then rows of the private database.
 * With nothing set it stops quietly. With nothing changed it does not contact the host, so its database can sleep.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import postgres, { type Sql } from "postgres";
import { SITE_KEYS } from "@/lib/hosting";
import { cloudTarget, planPublish, readByPages, rebuildRoom, REBUILDS_A_DAY, targetProblem, type SiteItem } from "@/lib/ops/site-publish";
import { gradesOnThisMac, pulseForSite, PULSE_LINEAGE, SCORE_LINEAGE, scoresOnThisMac } from "@/lib/independent/collector-files";

const flag = (name: string) => process.argv.includes(name);
type State = { sent: Record<string, string>; /** The site has not confirmed the last send. */ pending?: boolean; /** When it last rebuilt. */ told?: string; /** Full rebuilds in the last day. */ rebuilds?: string[] };
const DIR = ".huddlemark-local/publish", sha = (v: string) => createHash("sha256").update(v).digest("hex");

/** The collector's files, in the form a host reads. pulseForSite leaves out the owner-only parts. */
async function fromFiles() {
  const pulse = await pulseForSite(), week = await scoresOnThisMac(), out: (SiteItem & { payload: unknown; at: Date })[] = [];
  const add = (key: string, lineage: string[], at: string, value: unknown) => {
    const text = JSON.stringify(value), fingerprint = sha(text);
    out.push({ key, lineage, fingerprint, at: new Date(at), payload: { fingerprint, lineage, data: gzipSync(text).toString("base64") } });
  };
  if (pulse) { add(SITE_KEYS.players, PULSE_LINEAGE, pulse.at, pulse); add(SITE_KEYS.grades, PULSE_LINEAGE, pulse.at, await gradesOnThisMac(pulse)); }
  if (week) add(SITE_KEYS.scores, SCORE_LINEAGE, week.generatedAt, week);
  return out;
}

const CLOUD = process.env.HUDDLEMARK_PUBLISH_CLOUD === "1", STATE_ID = "publish:state", SITE_ROWS: string[] = [SITE_KEYS.players, SITE_KEYS.grades, SITE_KEYS.scores];

/** What was sent and when the site last answered: a file on the Mac, a row in the cloud. */
function memory(local: Sql, url: string | undefined) {
  if (CLOUD) return {
    load: async (): Promise<State> => (await local<{ payload: State }[]>`SELECT payload FROM market_feed_cache WHERE id = ${STATE_ID}`)[0]?.payload ?? { sent: {} },
    save: async (state: State) => { await local`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES (${STATE_ID}, ${local.json(state as never)}, now()) ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`; },
  };
  mkdirSync(DIR, { recursive: true });
  const file = `${DIR}/${sha(url ?? "none").slice(0, 12)}.json`;
  return {
    load: async () => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as State) : { sent: {} }),
    save: async (state: State) => { writeFileSync(`${file}.tmp`, JSON.stringify(state)); renameSync(`${file}.tmp`, file); },
  };
}

async function setUp(target: Sql) {
  const [row] = await target`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`;
  if (row!.n > 0) throw new Error(`The hosted database already has ${row!.n} tables. --init is only for an empty one.`);
  await target.begin(async (tx) => { await tx.unsafe(readFileSync("db/hosted-schema.sql", "utf8")); });
  console.log("Tables created.");
}

async function main() {
  const source = process.env.DATABASE_URL ?? "", url = CLOUD ? cloudTarget(source) : process.env.HUDDLEMARK_PUBLISH_DATABASE_URL;
  if (!url && !flag("--dry-run")) { console.log("No hosted database is set."); return; }
  const problem = url && !CLOUD ? targetProblem(url, source, process.env.HUDDLEMARK_PUBLISH_ALLOW_LOCAL === "1") : null;
  if (problem) throw new Error(problem);
  const local = postgres(source, { max: 1, connect_timeout: 15, prepare: !CLOUD, onnotice: () => {} });
  try {
    const kept = memory(local, url), saved = await kept.load(), byHand = flag("--all") || flag("--init");
    const before: State = byHand ? { sent: {}, rebuilds: saved.rebuilds } : saved, limit = rebuildRoom(saved.rebuilds ?? [], Date.now());
    const rows = await local<{ id: string; md5: string; lineage: string[] | null }[]>`
      SELECT id, md5(payload::text) AS md5, payload->'lineage' AS lineage FROM market_feed_cache WHERE id LIKE 'artifact:%'`;
    const files = CLOUD ? [] : await fromFiles();
    const stored = rows.map((r) => ({ key: r.id.slice("artifact:".length), fingerprint: r.md5, lineage: r.lineage ?? [] })).filter((r) => readByPages(r.key) || (CLOUD && SITE_ROWS.includes(r.key)));
    const plan = planPublish([...stored, ...files], before.sent);
    if (plan.refused.length) console.log(`Kept private: ${plan.refused.map((r) => r.key).join(", ")}`);
    if (!plan.allowed.length) throw new Error("Nothing public is stored.");
    if (flag("--dry-run")) { console.log(`Would send ${plan.send.length} of ${plan.allowed.length} results.`); return; }
    // Pages that list upcoming games are rebuilt once a game has started. No data is sent for that.
    const [started] = await local<{ at: Date | null }[]>`SELECT max(kickoff_at) AS at FROM nfl_games WHERE kickoff_at < now() - interval '1 minute' AND status <> 'cancelled'`;
    const kickoff = !!before.told && !!started?.at && started.at.getTime() > Date.parse(before.told);
    if (!plan.send.length && !before.pending && !kickoff) { console.log(`Nothing changed. ${plan.allowed.length} results are up to date.`); return; }
    if ((plan.send.length || before.pending) && !limit.room && !byHand) { console.log(`Waiting. The site was rebuilt ${limit.recent.length} times in the last day, the limit is ${REBUILDS_A_DAY}, 20 minutes apart.`); return; }

    const sent = { ...before.sent };
    const remember = (pending: boolean, told = before.told, rebuilds = limit.recent) => kept.save({ sent, pending, told, rebuilds });
    if (plan.send.length || flag("--init")) {
      const target = postgres(url!, { max: 1, connect_timeout: 15, idle_timeout: 5, prepare: false, onnotice: () => {} });
      let bytes = 0;
      try {
        if (flag("--init")) await setUp(target);
        await target.begin(async (tx) => {
          await tx`SET LOCAL statement_timeout = '60s'`;
          for (let i = 0; i < plan.send.length; i += 50) {
            const batch = plan.send.slice(i, i + 50), keys = batch.map((b) => `artifact:${b.key}`);
            const copies = await local<{ id: string; payload: unknown; stored_at: Date }[]>`SELECT id, payload, stored_at FROM market_feed_cache WHERE id = ANY(${keys})`;
            const made = files.filter((f) => batch.some((b) => b.key === f.key)).map((f) => ({ id: `artifact:${f.key}`, payload: f.payload, stored_at: f.at }));
            for (const row of [...copies, ...made]) {
              bytes += JSON.stringify(row.payload).length;
              await tx`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES (${row.id}, ${tx.json(row.payload as never)}, ${row.stored_at})
                ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`;
            }
          }
          const fingerprint = sha(JSON.stringify(plan.allowed.map((a) => [a.key, a.fingerprint]).sort()));
          await tx`INSERT INTO market_feed_cache (id, payload, stored_at) VALUES (${`artifact:${SITE_KEYS.revision}`}, ${tx.json({ fingerprint, lineage: ["nflverse-schedules"], data: "" })}, now())
            ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at`;
        });
      } finally { await target.end({ timeout: 5 }); }
      for (const item of plan.send) sent[item.key] = item.fingerprint;
      await remember(true);
      console.log(`Sent ${plan.send.length} of ${plan.allowed.length} results, ${Math.round(bytes / 1024)} kB.`);
    }

    // The site keeps what it read until it is told, so its database can sleep between publishes.
    const [set] = CLOUD ? await local<{ site: string | null; secret: string | null; also: string | null }[]>`SELECT payload->>'site' AS site, payload->>'secret' AS secret, payload->>'also' AS also FROM market_feed_cache WHERE id = 'config:publish'` : [];
    const site = CLOUD ? set?.site : process.env.HUDDLEMARK_PUBLISH_SITE, secret = CLOUD ? set?.secret : process.env.HUDDLEMARK_PUBLISH_SECRET;
    if (!site || !secret) { await remember(false); console.log("The site was not told, so its pages can stay a day behind. Set HUDDLEMARK_PUBLISH_SITE and HUDDLEMARK_PUBLISH_SECRET."); return; }
    const onlyKickoff = !plan.send.length && !before.pending, now = new Date().toISOString();
    const tell = (to: string) => fetch(new URL(`/api/revalidate${onlyKickoff ? "?after=kickoff" : ""}`, to), { method: "POST", headers: { Authorization: `Bearer ${secret}` }, redirect: "error", signal: AbortSignal.timeout(20_000) }).catch(() => null);
    // The owner's site reads the private database itself. It only needs to drop its kept pages, and a day later it would anyway.
    const [answer, second] = await Promise.all([tell(site), set?.also ? tell(set.also) : null]);
    if (set?.also && !second?.ok) console.log(`The private site did not answer (${second?.status ?? "no connection"}).`);
    // A site that did not answer is told again on the next run. The data is already there.
    await remember(answer?.ok ? false : !onlyKickoff, answer?.ok ? now : before.told, answer?.ok && !onlyKickoff ? [...limit.recent, now] : limit.recent);
    console.log(answer?.ok ? (onlyKickoff ? "A game started. The site is rebuilding its game lists." : "The site is rebuilding its pages.") : `The site did not answer (${answer?.status ?? "no connection"}). It will be told again next time.`);
  } finally { await local.end({ timeout: 2 }); }
}
// The address and its password are never printed.
main().then(() => process.exit(0), (error) => { console.error("Publish failed:", (error instanceof Error ? error.message : String(error)).replace(/postgres(ql)?:\/\/\S+/g, "[address]")); process.exit(1); });
