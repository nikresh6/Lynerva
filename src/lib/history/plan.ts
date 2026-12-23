/**
 * Incremental acquisition: a file is downloaded only when it is new, changed upstream, or missing locally.
 * Unchanged historical seasons are never fetched again. Pure; the IO lives in acquire.ts.
 */
import { FIRST_SEASON, fileFor, type Dataset } from "./fields";

export type Asset = { name: string; size: number; updatedAt: string; url: string };

export type ManifestEntry = {
  dataset: string;
  sourceId: string;
  release: string;
  file: string;
  season: number | null;
  url: string;
  upstreamUpdatedAt: string;
  upstreamSize: number;
  retrievedAt: string;
  /** SHA-256 of the file as downloaded (before columns were dropped). */
  downloadSha256: string;
  /** Path under the data directory, and the hash and size of what was written there. */
  storedPath: string;
  storedSha256: string;
  storedBytes: number;
  rows: number;
  keptColumns: string[];
  excludedColumns: string[];
  license: string;
  attribution: string;
  /** The dataset's columns version when stored (absent means 1). */
  columnsVersion?: number;
};

export type PlanItem = {
  dataset: Dataset;
  season: number | null;
  file: string;
  asset: Asset | null;
  action: "download" | "skip" | "unavailable";
  reason: "new" | "upstream-changed" | "columns-changed" | "local-missing" | "unchanged" | "not-published";
};

export const seasonsFor = (current: number) => Array.from({ length: current - FIRST_SEASON + 1 }, (_, i) => FIRST_SEASON + i);

export function planDownloads(
  datasets: readonly Dataset[],
  seasons: readonly number[],
  assets: Record<string, Asset[]>,
  manifest: readonly ManifestEntry[],
  storedIntact: (entry: ManifestEntry) => boolean,
): PlanItem[] {
  const plan: PlanItem[] = [];
  for (const dataset of datasets) {
    for (const season of dataset.perSeason ? seasons : [null]) {
      const file = fileFor(dataset, season);
      const asset = (assets[dataset.id] ?? []).find((a) => a.name === file) ?? null;
      const base = { dataset, season, file, asset };
      if (!asset) { plan.push({ ...base, action: "unavailable", reason: "not-published" }); continue; }
      const stored = manifest.find((m) => m.dataset === dataset.id && m.file === file);
      if (!stored) plan.push({ ...base, action: "download", reason: "new" });
      else if (stored.upstreamUpdatedAt !== asset.updatedAt || stored.upstreamSize !== asset.size) plan.push({ ...base, action: "download", reason: "upstream-changed" });
      else if ((stored.columnsVersion ?? 1) !== (dataset.columnsVersion ?? 1)) plan.push({ ...base, action: "download", reason: "columns-changed" });
      else if (!storedIntact(stored)) plan.push({ ...base, action: "download", reason: "local-missing" });
      else plan.push({ ...base, action: "skip", reason: "unchanged" });
    }
  }
  return plan;
}
