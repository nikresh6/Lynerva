import "server-only";
import {sql} from "drizzle-orm";
import {gzipSync,gunzipSync} from "node:zlib";
import {getDb} from "@/db";
import {metricCount,metricMemory} from "@/lib/operations/metrics";
import {SNAPSHOT_RETENTION_MS,snapshotMetadata} from "./snapshot-policy";
import {BOARD_CACHE_ID,compactBoardPayload} from "./board-read-model";
import type {MarketsPayload} from "./service";
import {selectObservedRows} from "./archive-policy";
export let warmSnapshot: { payload: MarketsPayload; storedAt: number } | null = null;

// Cold Vercel workers read the same recent, non-empty PostgreSQL snapshot.
let lastSnapshotObservation: { asOf: string; storedAt: number } | null = null;
const SHARED_SNAPSHOT_READ_INTERVAL_MS = 120_000;
const SHARED_SNAPSHOT_MAX_DECODE_BYTES = 32 * 1024 * 1024;
const epoch=(value:unknown)=>value instanceof Date?value.getTime():Date.parse(String(value??""));

function summarizeMarketSnapshot(payload: MarketsPayload) {
  return {
    fetchedAt: payload.fetchedAt,
    ratedCount: payload.opportunities.length,
    providers: payload.providers.map(({ provider, fetchedAt, error }) => ({ provider, fetchedAt, error })),
  };
}

// PostgreSQL JSONB/TOAST compression is at rest only. Compress the actual
// database wire payload as well, preserving the complete market feed.
function encodeSharedMarketSnapshot(payload: MarketsPayload, kind: "full" | "board" = "full") {
  const json = JSON.stringify(payload);
  const compressed = gzipSync(json, { level: 6 });
  const envelope = JSON.stringify({ encoding: "gzip-base64-v1", data: compressed.toString("base64"), summary: summarizeMarketSnapshot(payload) });
  metricCount(kind === "board" ? "compactBoardRawBytes" : "snapshotRawBytes", Buffer.byteLength(json));
  metricCount(kind === "board" ? "compactBoardWireBytes" : "snapshotWireBytes", Buffer.byteLength(envelope));
  metricMemory();
  console.info("[markets-cache] snapshot bytes", JSON.stringify({ raw: Buffer.byteLength(json), wire: Buffer.byteLength(envelope) }));
  return envelope;
}

function decodeSharedMarketSnapshot(value: unknown): MarketsPayload | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.encoding === "gzip-base64-v1") {
    if (typeof record.data !== "string" || record.data.length > 8 * 1024 * 1024) return undefined;
    return JSON.parse(gunzipSync(Buffer.from(record.data, "base64"), { maxOutputLength: SHARED_SNAPSHOT_MAX_DECODE_BYTES }).toString("utf8")) as MarketsPayload;
  }
  // Read pre-deployment snapshots without dropping the current slate.
  return value as MarketsPayload;
}
let lastSharedSnapshotReadAt = 0;
let sharedSnapshotRead: Promise<void> | null = null;
let fullCheckOk=false;

export async function restoreSharedMarketSnapshot(force = false): Promise<void> {
  if (sharedSnapshotRead) return sharedSnapshotRead;
  if (!force && Date.now() - lastSharedSnapshotReadAt < SHARED_SNAPSHOT_READ_INTERVAL_MS) { metricCount("snapshotCacheHits"); return; }
  lastSharedSnapshotReadAt = Date.now();
  sharedSnapshotRead = (async () => {
    fullCheckOk=false;
    try {
      const rows = await getDb().execute(
        sql`SELECT CASE WHEN date_trunc('milliseconds',stored_at) > ${new Date(warmSnapshot?.storedAt??0).toISOString()}::timestamptz THEN payload ELSE NULL END AS payload,
          payload->'summary' AS summary, stored_at FROM market_feed_cache WHERE id = 'global'
          AND stored_at >= now() - make_interval(secs => ${SNAPSHOT_RETENTION_MS / 1000})`,
      );
      const record = rows[0] as Record<string, unknown> | undefined;
      if(!record){warmSnapshot=null;fullCheckOk=true;return;}
      const timestamp = record?.stored_at;
      const storedAt=epoch(timestamp);
      if(record.payload==null){fullCheckOk=!!warmSnapshot&&warmSnapshot.storedAt===storedAt;return;}
      metricCount("snapshotDbReads");
      const summary = record?.summary as { fetchedAt?: string } | undefined;
      if (typeof summary?.fetchedAt === "string" && Number.isFinite(storedAt)) lastSnapshotObservation = { asOf: summary.fetchedAt, storedAt };
      const payload = decodeSharedMarketSnapshot(record?.payload);
      if (!payload || !Array.isArray(payload.opportunities) || !payload.opportunities.length ||
          !Number.isFinite(storedAt) || storedAt > Date.now() + 60_000 ||
          Date.now() - storedAt > SNAPSHOT_RETENTION_MS) return;
      if (!warmSnapshot || storedAt > warmSnapshot.storedAt) warmSnapshot = { payload, storedAt };
      fullCheckOk=true;
      // Legacy and compressed snapshots are both readable. Reads never rewrite cache rows.
      lastSnapshotObservation = { asOf: payload.fetchedAt, storedAt };
    } catch (error) {
      fullCheckOk=false;
      console.warn("[markets-cache] read failed", error);
    }
  })().finally(() => { sharedSnapshotRead = null; });
  return sharedSnapshotRead;
}

export async function persistSharedMarketSnapshot(payload: MarketsPayload): Promise<number> {
  if (!payload.opportunities.length) throw Error("Empty snapshot");
  const compact = compactBoardPayload(payload);
  const board = encodeSharedMarketSnapshot(compact, "board");
  const inserted=await getDb().execute(sql`
    INSERT INTO market_feed_cache (id, payload, stored_at)
    VALUES ('global', ${encodeSharedMarketSnapshot(payload)}::jsonb, now()),
           (${BOARD_CACHE_ID}, ${board}::jsonb, now())
    ON CONFLICT (id) DO UPDATE SET payload = excluded.payload, stored_at = excluded.stored_at
    RETURNING id, stored_at
  `);
  const storedAt=epoch(inserted.find(r=>r.id==="global")?.stored_at);
  if(!Number.isFinite(storedAt))throw Error("Missing publication timestamp");
  warmSnapshot={payload,storedAt};fullCheckOk=true;lastSnapshotObservation={asOf:payload.fetchedAt,storedAt};
  compactSnapshot={payload:compact,storedAt};compactCheckedAt=Date.now();compactCheckOk=true;
  return storedAt;
}


function emptySnapshot(maxAgeMs = 10 * 60_000): MarketsPayload {
  const snapshot = snapshotMetadata(lastSnapshotObservation?.asOf ?? null, lastSnapshotObservation?.storedAt ?? 0, maxAgeMs);
  return { opportunities: [], providers: [], fetchedAt: snapshot.asOf ?? new Date().toISOString(), fixtureMode: false, stale: true, snapshot:{...snapshot,eligible:false,status:snapshot.status==="fresh"?"stale":snapshot.status} };
}
export function observedPayload(payload: MarketsPayload, storedAt: number, maxAgeMs: number, includeArchived = false): MarketsPayload {
  const snapshot = snapshotMetadata(payload.fetchedAt, storedAt, maxAgeMs, Date.now(), Boolean(payload.stale));
  const now = Date.now();
  const selection=snapshot.status==="unavailable"?{rows:[],archived:true}:selectObservedRows(payload.opportunities,snapshot.eligible,includeArchived,now);
  return {...payload,stale:!snapshot.eligible||selection.archived,snapshot:selection.archived?{...snapshot,eligible:false,status:snapshot.status==="fresh"?"stale":snapshot.status}:snapshot,opportunities:selection.rows};
}


export async function getMarketOpportunities(maxAgeMs = 10 * 60_000, includeArchived = false, forceRead = false): Promise<MarketsPayload> {
  // A timestamp predicate keeps unchanged compressed snapshots out of the worker.
  // Poll the lightweight index even while the previous snapshot is usable.
  const completed=await withinBudget(restoreSharedMarketSnapshot(forceRead),BOARD_READ_BUDGET_MS);
  if(!completed||!fullCheckOk)return emptySnapshot(maxAgeMs);
  if (warmSnapshot && Date.now() - warmSnapshot.storedAt <= SNAPSHOT_RETENTION_MS) {
    const observed = observedPayload(warmSnapshot.payload, warmSnapshot.storedAt, maxAgeMs, includeArchived);
    return { ...observed, opportunities: observed.opportunities.filter(market => market.canonical?.family !== "moneyline" && market.canonical?.family !== "passing_interceptions") };
  }
  // Never serve an expired slate or start expensive computation on a read.
  return emptySnapshot(maxAgeMs);
}


// No public board request imports model, provider, training or settlement code.
// Bounded response deadline; one pending database read per warm instance.
let compactSnapshot:{payload:MarketsPayload;storedAt:number}|null=null;
let compactRead:Promise<void>|null=null;
let compactCheckedAt=0;
let compactCheckOk=false;
export const BOARD_READ_BUDGET_MS=1800;
function withinBudget(pending:Promise<void>,ms:number){
 return new Promise<boolean>(resolve=>{
  const timer=setTimeout(()=>resolve(false),ms);
  void pending.then(()=>{clearTimeout(timer);resolve(true);},()=>{clearTimeout(timer);resolve(false);});
 });
}
export async function getBoardMarketOpportunities(maxAgeMs=10*60_000):Promise<MarketsPayload>{
 const now=Date.now();
 if(!compactRead&&(!compactCheckedAt||now-compactCheckedAt>=60_000)){
  compactCheckedAt=now;
  compactRead=(async()=>{
   compactCheckOk=false;
   try{
    // One index lookup. Legacy full-cache fallback is decoded only once per
    // changed revision, never retained as a second full object on board reads.
    const rows=await getDb().execute(sql`
     SELECT g.stored_at AS global_at,g.payload->'summary' AS summary,
       b.stored_at=g.stored_at AS compact,
       CASE WHEN date_trunc('milliseconds',g.stored_at)>${new Date(compactSnapshot?.storedAt??0).toISOString()}::timestamptz
       THEN CASE WHEN b.stored_at=g.stored_at THEN b.payload ELSE g.payload END ELSE NULL END AS payload
     FROM market_feed_cache g LEFT JOIN market_feed_cache b ON b.id=${BOARD_CACHE_ID}
     WHERE g.id='global' AND g.stored_at>=now()-make_interval(secs=>${SNAPSHOT_RETENTION_MS/1000})
    `);
    const row=rows[0];
    if(!row){compactSnapshot=null;compactCheckOk=true;return;}
    const storedAt=epoch(row.global_at);
    if(!Number.isFinite(storedAt)||storedAt>now+60_000)return;
    const summary=row.summary as {fetchedAt?:string}|null;
    if(typeof summary?.fetchedAt==="string")lastSnapshotObservation={asOf:summary.fetchedAt,storedAt};
    if(row.payload==null){compactCheckOk=!!compactSnapshot&&compactSnapshot.storedAt===storedAt;return;}
    const payload=decodeSharedMarketSnapshot(row.payload);
    if(!payload||!Array.isArray(payload.opportunities)||!Array.isArray(payload.providers))return;
    compactSnapshot={payload:row.compact===true?payload:compactBoardPayload(payload),storedAt};
    lastSnapshotObservation={asOf:payload.fetchedAt,storedAt};
    compactCheckOk=true;
   }catch{console.warn("[board-cache] read unavailable");}
  })().finally(()=>{compactRead=null;});
 }
 const completed=compactRead?await withinBudget(compactRead,BOARD_READ_BUDGET_MS):true;
 if(compactSnapshot&&now-compactSnapshot.storedAt<=SNAPSHOT_RETENTION_MS){
  const observed=observedPayload(compactSnapshot.payload,compactSnapshot.storedAt,maxAgeMs,true);
  const usable=completed&&compactCheckOk;
  return {...observed,stale:!usable||observed.stale,snapshot:!usable&&observed.snapshot?{...observed.snapshot,eligible:false,status:observed.snapshot.status==="fresh"?"stale":observed.snapshot.status}:observed.snapshot,
   opportunities:observed.opportunities.filter(m=>m.canonical?.family!=="moneyline"&&m.canonical?.family!=="passing_interceptions")};
 }
 const empty=emptySnapshot(maxAgeMs);
 return {...empty,snapshot:empty.snapshot?{...empty.snapshot,eligible:false,status:empty.snapshot.status==="fresh"?"stale":empty.snapshot.status}:undefined};
}
export async function getMarketSnapshotSummary(maxAgeMs = 10 * 60_000) {
  try {
    const rows = await getDb().execute(sql`
      SELECT payload->'summary' AS summary, stored_at
      FROM market_feed_cache WHERE id = 'global'
        AND stored_at >= now() - make_interval(secs => ${SNAPSHOT_RETENTION_MS / 1000})
    `);
    const row = rows[0] as Record<string, unknown> | undefined;
    if (!row) return { ...summarizeMarketSnapshot(emptySnapshot(maxAgeMs)), stale: true, snapshot: emptySnapshot(maxAgeMs).snapshot };
    const storedAt = row.stored_at instanceof Date ? row.stored_at.getTime() : Date.parse(String(row.stored_at ?? ''));
    const summary = row.summary as ReturnType<typeof summarizeMarketSnapshot> | undefined;
    if (summary && Number.isFinite(storedAt) && storedAt <= Date.now() + 60_000 &&
        typeof summary.fetchedAt === 'string' && typeof summary.ratedCount === 'number' && Array.isArray(summary.providers)) {
      const snapshot = snapshotMetadata(summary.fetchedAt, storedAt, maxAgeMs);
      return { ...summary, ratedCount: snapshot.status === "expired" || snapshot.status === "unavailable" ? 0 : summary.ratedCount, stale: !snapshot.eligible, snapshot };
    }
    // Compatibility with old snapshots; the normal restore path upgrades them.
    const payload = await getBoardMarketOpportunities(maxAgeMs);
    return { ...summarizeMarketSnapshot(payload), stale: Boolean(payload.stale), snapshot: payload.snapshot };
  } catch (error) {
    console.warn('[markets-cache] summary read failed', error);
    return { ...summarizeMarketSnapshot(emptySnapshot(maxAgeMs)), stale: true, snapshot: emptySnapshot(maxAgeMs).snapshot };
  }
}


