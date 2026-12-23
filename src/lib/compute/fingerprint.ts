/**
 * A stable hash of a computation's inputs. Equal inputs give equal hashes whatever the key order, so a
 * job can tell that nothing changed and skip the work and the write. Values that cannot be represented
 * faithfully throw, because a silent collision would serve a stale result as current.
 */
import { createHash } from "node:crypto";

function canonical(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (value instanceof Date && !Number.isNaN(value.getTime())) return `date:${value.toISOString()}`;
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  throw new TypeError(`Cannot fingerprint a ${typeof value} value.`);
}

export const fingerprint = (inputs: unknown): string => createHash("sha256").update(canonical(inputs)).digest("hex");
