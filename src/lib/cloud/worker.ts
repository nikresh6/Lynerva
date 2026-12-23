/** The private cloud database, reached only as the limited worker (docs/CLOUD.md). Used by scripts/cloud-run.ts and its steps. */
export function privateAddress(raw: string | undefined): string {
  const problem = "Expected the project's Neon database, the limited worker login and an encrypted connection.";
  let u: URL;
  try { u = new URL(raw ?? ""); } catch { throw new Error(problem); }
  if (!/^postgres(ql)?:$/.test(u.protocol) || !u.hostname.endsWith(".neon.tech") || decodeURIComponent(u.username) !== "huddlemark_worker_job" || u.searchParams.get("sslmode") !== "require" || !["/huddlemark_worker", "/huddlemark_private"].includes(u.pathname)) throw new Error(problem);
  u.pathname = "/huddlemark_private";
  return u.toString();
}
