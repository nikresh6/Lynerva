/**
 * Downloads the license-verified nflverse files (fields.ts) into the local analytical store, incrementally.
 * Runs only inside the `nflverse-history` catalog job, so every request passes the source-aware network
 * policy: collection mode, a declared and authorized source, and the job's request cap.
 *
 * Writes files under the history directory and a manifest with provenance, retrieval time and hashes.
 * Never writes to a database.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { guardedFetch } from "@/lib/network-guard";
import { sourceById } from "@/lib/governance/sources";
import { DATASETS, type Dataset } from "./fields";
import { planDownloads, seasonsFor, type Asset, type ManifestEntry } from "./plan";
import { filterToStore, sha256Bytes, sha256File } from "./store";
import { duck } from "./duck";

export const historyDir = (env: Record<string, string | undefined> = process.env) =>
  path.resolve(env.HUDDLEMARK_HISTORY_DIR ?? path.join(process.cwd(), ".huddlemark-local", "nflverse"));

const API = "https://api.github.com/repos/nflverse/nflverse-data/releases/tags/";
// A release download on github.com answers with a redirect to GitHub's file host. The request that was
// checked is the github.com one; the hop is accepted only to these hosts, otherwise the bytes are discarded.
const ASSET_HOSTS = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github.com"]);
const HEADERS = { "User-Agent": "huddlemark-research", Accept: "application/vnd.github+json" };

export type Manifest = { schema: 1; generatedAt: string; files: ManifestEntry[] };

export function readManifest(dir: string): Manifest {
  const file = path.join(dir, "manifest.json");
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Manifest) : { schema: 1, generatedAt: "", files: [] };
}

function writeManifest(dir: string, manifest: Manifest) {
  const sorted = [...manifest.files].sort((a, b) => `${a.dataset}/${a.file}`.localeCompare(`${b.dataset}/${b.file}`));
  writeFileSync(path.join(dir, "manifest.json"), `${JSON.stringify({ ...manifest, files: sorted }, null, 1)}\n`);
}

async function releaseAssets(release: string): Promise<Asset[]> {
  // A shared cloud machine can run out of GitHub's anonymous allowance, so a run there names itself.
  const token = process.env.RELEASE_TOKEN;
  const response = await guardedFetch(`${API}${release}`, { headers: token ? { ...HEADERS, Authorization: `Bearer ${token}` } : HEADERS, signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GitHub release index returned ${response.status} for ${release}`);
  const body = (await response.json()) as { assets?: { name: string; size: number; updated_at: string; browser_download_url: string }[] };
  return (body.assets ?? []).map((a) => ({ name: a.name, size: a.size, updatedAt: a.updated_at, url: a.browser_download_url }));
}

async function download(url: string): Promise<Uint8Array> {
  const response = await guardedFetch(url, { headers: { "User-Agent": HEADERS["User-Agent"] }, signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`Download returned ${response.status} for ${url}`);
  const host = new URL(response.url || url).hostname;
  if (!ASSET_HOSTS.has(host)) throw new Error(`Download for ${url} was redirected to an unexpected host`);
  return new Uint8Array(await response.arrayBuffer());
}

export type AcquireSummary = { planned: number; downloaded: number; skipped: number; unavailable: string[]; bytesDownloaded: number; bytesStored: number; files: number };

export async function acquireNflverse(o: { currentSeason: number; dir?: string; datasets?: readonly Dataset[]; now?: () => Date; log?: (line: string) => void }): Promise<AcquireSummary> {
  const dir = o.dir ?? historyDir();
  const now = o.now ?? (() => new Date());
  const log = o.log ?? (() => {});
  const datasets = o.datasets ?? DATASETS;
  mkdirSync(path.join(dir, "tmp"), { recursive: true });
  const manifest = readManifest(dir);
  const assets: Record<string, Asset[]> = {};
  for (const release of [...new Set(datasets.map((d) => d.release))]) {
    const list = await releaseAssets(release);
    for (const d of datasets.filter((x) => x.release === release)) assets[d.id] = list;
  }
  const intact = (entry: ManifestEntry) => {
    const file = path.join(dir, "files", entry.storedPath);
    return existsSync(file) && sha256File(file) === entry.storedSha256;
  };
  const plan = planDownloads(datasets, seasonsFor(o.currentSeason), assets, manifest.files, intact);
  const db = await duck();
  let downloaded = 0;
  let bytesDownloaded = 0;
  try {
    for (const item of plan.filter((p) => p.action === "download")) {
      const asset = item.asset!;
      log(`download ${item.dataset.id} ${item.file} (${item.reason})`);
      const bytes = await download(asset.url);
      bytesDownloaded += bytes.byteLength;
      const raw = path.join(dir, "tmp", item.file);
      writeFileSync(raw, bytes);
      const storedPath = path.join(item.dataset.release, item.file);
      const stored = await filterToStore(db, item.dataset, raw, path.join(dir, "files", storedPath));
      rmSync(raw, { force: true });
      const source = sourceById(item.dataset.sourceId);
      const entry: ManifestEntry = {
        dataset: item.dataset.id, sourceId: item.dataset.sourceId, release: item.dataset.release, file: item.file, season: item.season,
        url: asset.url, upstreamUpdatedAt: asset.updatedAt, upstreamSize: asset.size, retrievedAt: now().toISOString(),
        downloadSha256: sha256Bytes(bytes), storedPath, ...stored,
        license: "CC-BY-4.0", attribution: source?.obligations.attribution ?? "Data: nflverse, CC-BY-4.0",
        ...(item.dataset.columnsVersion ? { columnsVersion: item.dataset.columnsVersion } : {}),
      };
      manifest.files = [...manifest.files.filter((f) => !(f.dataset === entry.dataset && f.file === entry.file)), entry];
      manifest.generatedAt = now().toISOString();
      writeManifest(dir, manifest);
      downloaded += 1;
    }
  } finally {
    db.closeSync();
  }
  if (!downloaded) writeManifest(dir, manifest);
  const files = manifest.files.length;
  return {
    planned: plan.length, downloaded, skipped: plan.filter((p) => p.action === "skip").length,
    unavailable: plan.filter((p) => p.action === "unavailable").map((p) => `${p.dataset.id}/${p.file}`),
    bytesDownloaded, bytesStored: manifest.files.reduce((s, f) => s + f.storedBytes, 0), files,
  };
}
