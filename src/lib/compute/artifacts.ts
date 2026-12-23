/**
 * Computed results, published once and read many times. A job builds an artifact when its input
 * fingerprint changes; page views read the stored row. Each artifact carries its lineage, and a reader
 * gets it only when every input may be shown to them.
 *
 * State-based, not queue-based: a failed or interrupted build leaves the previous artifact and the old
 * fingerprint, so the next run sees a difference and redoes the work.
 */
import { gunzipSync, gzipSync } from "node:zlib";
import { derivedPermits, type Audience } from "@/lib/governance/registry";
import "@/lib/governance/sources";
import { fingerprint } from "./fingerprint";

export type ArtifactMeta = { fingerprint: string; lineage: string[]; computedAt: Date };
export type StoredArtifact = ArtifactMeta & { data: string };
export interface ArtifactStore {
  /** Reads the small fields only, never the payload. */
  meta(key: string): Promise<ArtifactMeta | null>;
  get(key: string): Promise<StoredArtifact | null>;
  put(key: string, artifact: StoredArtifact): Promise<void>;
}

export function memoryArtifactStore() {
  const rows = new Map<string, StoredArtifact>();
  return {
    writes: 0,
    async meta(key: string) { return rows.get(key) ?? null; },
    async get(key: string) { return rows.get(key) ?? null; },
    async put(key: string, artifact: StoredArtifact) { this.writes += 1; rows.set(key, artifact); },
  } satisfies ArtifactStore & { writes: number };
}

const encode = (value: unknown) => gzipSync(JSON.stringify(value)).toString("base64");
const decode = (data: string) => JSON.parse(gunzipSync(Buffer.from(data, "base64"), { maxOutputLength: 64 * 1024 * 1024 }).toString("utf8")) as unknown;

const inFlight = new WeakMap<ArtifactStore, Map<string, Promise<"published" | "unchanged">>>();

export function publishArtifact(store: ArtifactStore, options: { key: string; inputs: unknown; lineage: string[]; build: () => Promise<unknown>; now?: Date }): Promise<"published" | "unchanged"> {
  const { key, inputs, lineage, build } = options;
  if (!lineage.length) return Promise.reject(new Error(`Artifact ${key} has no lineage.`));
  const running = inFlight.get(store) ?? new Map<string, Promise<"published" | "unchanged">>();
  inFlight.set(store, running);
  const existing = running.get(key);
  if (existing) return existing;
  const work = (async () => {
    const next = fingerprint({ inputs, lineage });
    if ((await store.meta(key))?.fingerprint === next) return "unchanged" as const;
    const value = await build();
    await store.put(key, { fingerprint: next, lineage, computedAt: options.now ?? new Date(), data: encode(value) });
    return "published" as const;
  })().finally(() => running.delete(key));
  running.set(key, work);
  return work;
}

export async function readArtifact<T>(store: ArtifactStore, key: string, audience: Audience): Promise<(ArtifactMeta & { value: T }) | null> {
  const stored = await store.get(key);
  if (!stored) return null;
  const purpose = audience === "public" ? "displayPublic" : "displayPrivate";
  if (!derivedPermits(stored.lineage, purpose, audience).ok) return null;
  const { data, ...meta } = stored;
  return { ...meta, value: decode(data) as T };
}
