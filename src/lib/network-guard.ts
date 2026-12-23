import { AsyncLocalStorage } from "node:async_hooks";
/**
 * Source-aware outbound policy. It fails closed.
 *
 * A request to another host leaves this process only if ALL of these hold:
 * 1. the mode is not offline (HUDDLEMARK_OFFLINE=1 or HUDDLEMARK_MODE=offline, or an unknown mode),
 * 2. the URL belongs to a source in the registry (src/lib/governance/sources.ts),
 * 3. the call runs inside a job that declared that source (a page view, API route or server action never can),
 * 4. the mode is `collection` (operator run) or `deployed` (scheduled job on the host),
 * 5. the source is active: collection permitted, a written owner authorization recorded, and listed in
 *    HUDDLEMARK_SOURCES.
 * A service (email) needs only 1, 2 and 5, because a person's own request triggers it.
 * Loopback is always allowed (the local database, the local app).
 *
 * This is an application-level control. For process-level isolation see scripts/isolated.sh.
 */
import { activationState, sourceForUrl } from "@/lib/governance/registry";
import "@/lib/governance/sources";
import { currentJob, type JobContext } from "@/lib/ops/job-context";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
const GUARD = Symbol.for("huddlemark.networkGuard");

type Env = Record<string, string | undefined>;
export type Mode = "offline" | "development" | "collection" | "deployed";
export type BlockReason = "offline" | "invalid-url" | "unregistered-host" | "request-triggered" | "undeclared-source" | "mode" | "inactive" | "request-cap";
export type Decision =
  | { allowed: true; reason: "loopback" | "service" | "job"; sourceId: string | null }
  | { allowed: false; reason: BlockReason; sourceId: string | null; host: string };

const MODES: ReadonlySet<string> = new Set(["offline", "development", "collection", "deployed"]);

export function resolveMode(env: Env): Mode {
  if (env.HUDDLEMARK_OFFLINE === "1") return "offline";
  const explicit = env.HUDDLEMARK_MODE;
  if (explicit) return MODES.has(explicit) ? (explicit as Mode) : "offline";
  return env.NODE_ENV === "production" ? "deployed" : "development";
}

export function outboundDecision(url: string, ctx: { env: Env; job: JobContext | null }): Decision {
  let parsed: URL;
  try {
    parsed = new URL(url, "http://localhost");
  } catch {
    return { allowed: false, reason: "invalid-url", sourceId: null, host: "(invalid)" };
  }
  const host = parsed.host;
  if (LOOPBACK.has(parsed.hostname)) return { allowed: true, reason: "loopback", sourceId: null };
  const block = (reason: BlockReason, sourceId: string | null = null): Decision => ({ allowed: false, reason, sourceId, host });

  const mode = resolveMode(ctx.env);
  if (mode === "offline") return block("offline");
  const source = sourceForUrl(parsed.href);
  if (!source) return block("unregistered-host");
  const active = activationState(source, ctx.env).active;
  if (source.kind === "service") return active ? { allowed: true, reason: "service", sourceId: source.id } : block("inactive", source.id);
  if (!ctx.job) return block("request-triggered", source.id);
  if (!ctx.job.sourceIds.includes(source.id)) return block("undeclared-source", source.id);
  if (mode !== "collection" && mode !== "deployed") return block("mode", source.id);
  if (!active) return block("inactive", source.id);
  if (ctx.job.requests && ctx.job.requests.used >= ctx.job.requests.max) return block("request-cap", source.id);
  return { allowed: true, reason: "job", sourceId: source.id };
}

// Next loads this module once per server bundle, so the count lives on globalThis to stay per process.
const BLOCKED = Symbol.for("huddlemark.blockedOutbound");
const counter = globalThis as unknown as Record<symbol, number>;
/** Blocked attempts since this process started (shown on the system status page). */
export function blockedOutboundCount() {
  return counter[BLOCKED] ?? 0;
}

// guardedFetch may hand the call to the wrapper below; the flag travels with it so it is counted once.
const counted = new AsyncLocalStorage<true>();

function check(input: RequestInfo | URL, env: Env) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (counted.getStore()) return;
  const job = currentJob();
  const decision = outboundDecision(url, { env, job });
  if (decision.allowed && decision.reason === "job" && job?.requests) job.requests.used += 1;
  if (!decision.allowed) {
    counter[BLOCKED] = (counter[BLOCKED] ?? 0) + 1;
    // Host and reason only: never the path or query, which can carry identifiers.
    const message = `Outbound policy: blocked outbound request to ${decision.host} (${decision.reason}${decision.sourceId ? `, source ${decision.sourceId}` : ""})`;
    console.warn(message);
    throw new Error(message);
  }
}

type Wrapped = { [GUARD]?: boolean; _nextOriginalFetch?: unknown };
const INSTALLED = Symbol.for("huddlemark.networkGuardInstalled");
const flags = globalThis as unknown as Record<symbol, boolean>;

/**
 * True when the guard is on the global fetch, or was installed in this process. Next wraps fetch after
 * instrumentation inside an opaque dedupe closure, so our wrapper still runs but cannot be seen from outside.
 */
export function networkGuardActive(): boolean {
  return guardVisibleOnFetch() || flags[INSTALLED] === true;
}

function guardVisibleOnFetch(): boolean {
  let current = globalThis.fetch as unknown as Wrapped | undefined;
  for (let depth = 0; current && depth < 8; depth += 1) {
    if (current[GUARD]) return true;
    current = current._nextOriginalFetch as Wrapped | undefined;
  }
  return false;
}

/**
 * Wraps globalThis.fetch so third-party SDKs (Resend) and stray calls meet the same policy.
 * Installed in every mode from src/instrumentation.ts. `next dev` can drop this wrapper on recompiles,
 * so guardedFetch below is the check that always holds for our own code.
 */
export function installNetworkGuard(env: Env = process.env): void {
  // Reinstall whenever the wrapper is not visibly on fetch (next dev can replace fetch on recompiles).
  if (guardVisibleOnFetch()) return;
  const inner = globalThis.fetch;
  const guarded = (async (input: RequestInfo | URL, init?: RequestInit) => {
    check(input, env);
    return inner(input, init);
  }) as typeof fetch;
  (guarded as unknown as Record<symbol, boolean>)[GUARD] = true;
  globalThis.fetch = guarded;
  flags[INSTALLED] = true;
}

/** The only way server code reaches another host. It checks the policy on every call. */
export const guardedFetch: typeof fetch = async (input, init) => {
  check(input, process.env);
  return counted.run(true, () => globalThis.fetch(input, init));
};
