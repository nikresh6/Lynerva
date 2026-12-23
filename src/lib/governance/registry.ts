/**
 * Data permissions registry: the enforceable form of docs/DATA_PERMISSIONS.md.
 *
 * Every source states, purpose by purpose, what its terms allow. Enforcement reads only this file and
 * `sources.ts`. An integration being enabled, reachable or already stored never counts as permission.
 *
 * Status meanings (conservative by design):
 * - confirmed: the documented terms allow it.
 * - conditional: the terms allow it only while the listed obligations (attribution, share-alike) are met.
 * - owner_authorized: the owner granted it in writing for a stated scope (recorded in the note).
 * - interpretation: a reasonable reading (for example a "personal, noncommercial" license applied to the
 *   owner's own research). It counts only for the owner: on their own machine, or signed in as the
 *   configured owner. It never counts for invited users or the public.
 * - unresolved: not documented or not read. Treated as denied.
 * - denied: the terms forbid it.
 */

export const PURPOSES = [
  "collect",
  "store",
  "research",
  "train",
  "derive",
  "displayPrivate",
  "displayPublic",
  "commercial",
  "redistribute",
  "api",
  /** Informing the owner's own orders and personal record. Owner audiences only, whatever the status. */
  "ownTrading",
] as const;
export type Purpose = (typeof PURPOSES)[number];

export type PermissionStatus = "confirmed" | "conditional" | "owner_authorized" | "interpretation" | "unresolved" | "denied";
export type Permission = { status: PermissionStatus; note: string };

/**
 * Who will see the result.
 * - owner-local: the owner on this machine (development, or an explicit local production run).
 * - owner: the verified owner signed in on a deployment (src/lib/access). Never a deployment setting.
 * - private: a deployment that signed-in invited people can reach.
 * - public: anyone. The default for any production build without an explicit setting.
 */
export type Audience = "owner-local" | "owner" | "private" | "public";

export type Endpoint = { host: string; pathPrefix?: string };

export type SourceEntry = {
  id: string;
  provider: string;
  dataset: string;
  kind: "market" | "projection" | "nfl-data" | "context" | "service";
  endpoints: Endpoint[];
  terms: { name: string; urls: string[]; reviewed: string | null };
  permissions: Record<Purpose, Permission>;
  obligations: {
    attribution: string | null;
    shareAlike: boolean;
    retention: string | null;
    collectionLimits: string | null;
  };
  activation: {
    /** Written owner authorization for collection. Null means collection stays off whatever the switch says. */
    ownerAuthorization: { date: string; scope: string; by: string } | null;
    /** The owner's written yes for collecting on a rented server. A yes for the Mac does not cover one. Needed for prices and outside projections. */
    cloudAuthorization?: { date: string; scope: string; by: string } | null;
    /** The id the owner lists in HUDDLEMARK_SOURCES to turn the source on at runtime. */
    envFlag: string;
  };
  /** Open legal or factual questions. */
  questions: string[];
  /** Code that implements the integration (kept even while it is off). */
  implementation?: string[];
};

type Env = Record<string, string | undefined>;

const ALLOWING: ReadonlySet<PermissionStatus> = new Set(["confirmed", "conditional", "owner_authorized"]);

export function permits(entry: SourceEntry, purpose: Purpose, audience: Audience): boolean {
  const permission = entry.permissions[purpose];
  if (!permission) return false;
  const isOwner = audience === "owner-local" || audience === "owner";
  if (purpose === "ownTrading" && !isOwner) return false;
  if (ALLOWING.has(permission.status)) return true;
  return permission.status === "interpretation" && isOwner;
}

let registry: SourceEntry[] | null = null;
/** Set by sources.ts so this module stays free of data imports (and testable with injected entries). */
export function registerSources(entries: SourceEntry[]) {
  registry = entries;
}
/** The registered entry for an id (the committed registry unless a test replaced it). */
export function lookupSource(id: string): SourceEntry | undefined {
  return registry?.find((entry) => entry.id === id);
}
const lookup = lookupSource;

export type DerivedDecision = { ok: boolean; blocked: string[] };

/**
 * A derived artifact (prediction, grade, summary, export) is allowed for a purpose only if every input is.
 * Unknown inputs and empty provenance are denied.
 */
export function derivedPermits(inputs: string[], purpose: Purpose, audience: Audience): DerivedDecision {
  if (inputs.length === 0) return { ok: false, blocked: ["(no provenance)"] };
  const blocked = [...new Set(inputs)].filter((id) => {
    const entry = lookup(id);
    return !entry || !permits(entry, purpose, audience);
  });
  return { ok: blocked.length === 0, blocked };
}

export type Activation = { active: boolean; reason: "active" | "not-authorized" | "cloud-not-authorized" | "switch-off" | "collect-not-permitted" };

/** Anything that is not the owner's Mac counts as a rented server, so a missing setting fails closed. */
const onRentedServer = (env: Env) => (env.HUDDLEMARK_WORKER ? env.HUDDLEMARK_WORKER !== "mac" : process.platform !== "darwin");

/** Collection runs only with all three: collection permitted, a written owner authorization, and the runtime switch. */
export function activationState(entry: SourceEntry, env: Env): Activation {
  // A service (email) is not a data source: it needs the authorization and the switch, not a collection license.
  // Collection is judged for the owner: a source usable only for the owner's own purposes may be
  // authorized, and whatever it yields stays owner-only through display gates and lineage.
  if (entry.kind !== "service" && !permits(entry, "collect", "owner")) return { active: false, reason: "collect-not-permitted" };
  if (!entry.activation.ownerAuthorization) return { active: false, reason: "not-authorized" };
  if ((entry.kind === "market" || entry.kind === "projection") && !entry.activation.cloudAuthorization && onRentedServer(env)) return { active: false, reason: "cloud-not-authorized" };
  const listed = (env.HUDDLEMARK_SOURCES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!listed.includes(entry.activation.envFlag)) return { active: false, reason: "switch-off" };
  return { active: true, reason: "active" };
}

export function resolveAudience(env: Env): Audience {
  const explicit = env.HUDDLEMARK_AUDIENCE;
  const hosted = Boolean(env.VERCEL || env.RAILWAY_PUBLIC_DOMAIN || env.RENDER);
  if (explicit === undefined || explicit === "") return env.NODE_ENV === "production" ? "public" : "owner-local";
  if (explicit === "owner-local") return hosted ? "public" : "owner-local";
  if (explicit === "private" || explicit === "public") return explicit;
  return "public";
}

export function sourceForUrl(url: string, entries: SourceEntry[] = registry ?? []): SourceEntry | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  for (const entry of entries) {
    for (const endpoint of entry.endpoints) {
      if (parsed.hostname !== endpoint.host) continue;
      if (endpoint.pathPrefix && !parsed.pathname.startsWith(endpoint.pathPrefix)) continue;
      return entry;
    }
  }
  return null;
}

/** Problems that would make the registry unsafe to enforce. Empty means valid. */
export function validateRegistry(entries: SourceEntry[]): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    if (ids.has(entry.id)) problems.push(`duplicate id ${entry.id}`);
    ids.add(entry.id);
    for (const purpose of PURPOSES) {
      const permission = entry.permissions[purpose];
      if (!permission) problems.push(`${entry.id}: missing ${purpose}`);
      else if (!permission.note.trim()) problems.push(`${entry.id}: ${purpose} has no note`);
      if (permission?.status === "owner_authorized" && !/\d{4}-\d{2}-\d{2}/.test(permission.note)) {
        problems.push(`${entry.id}: ${purpose} owner authorization has no date`);
      }
    }
    if (entry.permissions.displayPublic && permits(entry, "displayPublic", "public") && !permits(entry, "displayPrivate", "private")) {
      problems.push(`${entry.id}: public display allowed but private display is not`);
    }
    if (entry.obligations.shareAlike && entry.permissions.commercial?.status === "confirmed") {
      problems.push(`${entry.id}: share-alike source cannot be plainly confirmed for commercial use`);
    }
    if (entry.kind !== "service" && !entry.terms.urls.length) problems.push(`${entry.id}: no terms URL`);
  }
  return problems;
}
