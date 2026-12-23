/**
 * The hosts sign-in trusts: only what this deployment's own configuration names. A trusted origin can
 * receive a password-reset redirect, so a host nobody here controls must never be on the list.
 * Extra hosts go in HUDDLEMARK_TRUSTED_ORIGINS (comma-separated, no wildcards).
 */
type Env = Record<string, string | undefined>;
export type AuthOrigins = {
  baseURL: string | { allowedHosts: string[]; protocol: "https"; fallback: string };
  trustedOrigins: string[];
};

const LOCAL = "http://localhost:3000";

export function normalizeOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.includes("*")) return null;
  try {
    const url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return /^[a-z0-9.-]+$|^\[[0-9a-f:]+\]$/i.test(url.hostname) ? url.origin : null;
  } catch {
    return null;
  }
}

export function authOrigins(env: Env): AuthOrigins {
  const own = [env.BETTER_AUTH_URL, env.RAILWAY_PUBLIC_DOMAIN, env.VERCEL_PROJECT_PRODUCTION_URL ?? env.VERCEL_URL, ...(env.HUDDLEMARK_TRUSTED_ORIGINS ?? "").split(",")];
  const trustedOrigins = [...new Set(own.map(normalizeOrigin).filter((origin): origin is string => Boolean(origin)))];
  const primary = trustedOrigins[0];
  if (!primary) return { baseURL: LOCAL, trustedOrigins };
  if (env.NODE_ENV !== "production") {
    // Development only: localhost and 127.0.0.1 on the same port are the same machine, and browsers use either.
    const twins = trustedOrigins.flatMap((origin) => {
      const url = new URL(origin);
      if (url.hostname === "localhost") return [`${url.protocol}//127.0.0.1${url.port ? `:${url.port}` : ""}`];
      if (url.hostname === "127.0.0.1") return [`${url.protocol}//localhost${url.port ? `:${url.port}` : ""}`];
      return [];
    });
    return { baseURL: primary, trustedOrigins: [...new Set([...trustedOrigins, ...twins])] };
  }
  return { baseURL: { allowedHosts: trustedOrigins.map((origin) => new URL(origin).host), protocol: "https", fallback: primary }, trustedOrigins };
}
