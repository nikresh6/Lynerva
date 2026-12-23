import { sql, type AnyColumn, type SQL } from "drizzle-orm";

/**
 * Rows written by the unauthorized collection run of 2026-12-15, 20:14 CST.
 * They stay on disk (owner decision) but are never shown, scored or learned from.
 * Deletion plan: docs/QUARANTINE.md. Do not delete without the owner's approval.
 */
import { QUARANTINE } from "./quarantine-window";
export { QUARANTINE };

/** SQL condition that is true for rows written outside the quarantined run. */
export function notQuarantined(writtenAt: AnyColumn | SQL): SQL {
  return sql`(${writtenAt} < ${QUARANTINE.from}::timestamptz OR ${writtenAt} >= ${QUARANTINE.to}::timestamptz)`;
}
