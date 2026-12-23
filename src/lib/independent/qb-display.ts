import { canonicalTeamCode } from "@/lib/nfl/teams";
/** Require a unique majority workload. Do not promote a reserve after a late scratch. */
export function leadPassers(
  rows: { team: string; id: string; attempts: number }[],
) {
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const code = canonicalTeamCode(row.team);
    groups.set(code, [...(groups.get(code) ?? []), row]);
  }
  const ids = new Set<string>();
  for (const group of groups.values()) {
    const lead = group.sort((a, b) => b.attempts - a.attempts)[0]!;
    const total = group.reduce((s, p) => s + p.attempts, 0);
    if (lead.attempts >= 18 && lead.attempts >= 0.65 * total) ids.add(lead.id);
  }
  return ids;
}
export function workloadLeads(
  rows: {
    team: string;
    id: string;
    pos: string;
    stats: Record<string, number>;
  }[],
) {
  const ids = leadPassers(
    rows
      .filter((p) => p.pos === "QB")
      .map((p) => ({ ...p, attempts: p.stats.attempts ?? 0 })),
  );
  return (p: (typeof rows)[number]) => p.pos !== "QB" || ids.has(p.id);
}
