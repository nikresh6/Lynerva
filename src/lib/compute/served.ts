/**
 * How pages read a computed result: the stored artifact, held briefly in memory and fetched once for
 * concurrent readers. A job calls `publish`, which rebuilds only when the input version has changed.
 * If nothing has been published yet, a reader works the result out in memory and writes nothing.
 *
 * Readers must ask the display gate first: the stored copy is read with the owner's permissions.
 */
import { publishArtifact, readArtifact, type ArtifactStore } from "./artifacts";

export function servedArtifact<T>(options: {
  key: string;
  lineage: string[];
  store: () => ArtifactStore;
  /** A cheap summary of the inputs that differs whenever they do. */
  version: () => Promise<unknown>;
  build: () => Promise<T>;
  ttlMs: number;
  now?: () => number;
}) {
  const { key, lineage, store, version, build, ttlMs, now = Date.now } = options;
  let memo: { at: number; value: Promise<T> } | null = null;
  return {
    read(): Promise<T> {
      if (memo && now() - memo.at < ttlMs) return memo.value;
      const value = readArtifact<T>(store(), key, "owner").then((stored) => (stored ? stored.value : build()));
      const entry = { at: now(), value };
      memo = entry;
      value.catch(() => { if (memo === entry) memo = null; });
      return value;
    },
    async publish() {
      const result = await publishArtifact(store(), { key, lineage, inputs: await version(), build });
      if (result === "published") memo = null;
      return result;
    },
  };
}
