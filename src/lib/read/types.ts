import { hosted } from "@/lib/hosting";

// What a screen receives. Nothing here names a market provider, so a new
// authorized provider needs an adapter in lib/markets, not a new screen.
export type Read<T> = { sample: boolean } & (
  | { state: "ready"; data: T }
  | { state: "empty"; message: string }
);

export const ready = <T>(data: T, sample = false): Read<T> => ({ sample, state: "ready", data });
export const empty = <T>(message: string): Read<T> => ({ sample: false, state: "empty", message });

/**
 * A read that fails shows its empty message; it never invents data. On a host the failure is passed on instead: pages
 * there are stored and reused, so the last good page stays up and an empty one is never kept.
 */
export async function guarded<T>(label: string, message: string, load: () => Promise<Read<T>>) {
  try {
    return await load();
  } catch (error) {
    console.error(`[read:${label}] failed:`, error instanceof Error ? error.message : "unknown");
    if (hosted()) throw error;
    return empty<T>(message);
  }
}
