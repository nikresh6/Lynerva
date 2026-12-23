import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Marks code as running inside a scheduled or operator-started job, and names the sources it may call.
 * Anything outside a job context is treated as request-triggered, and the outbound policy refuses it.
 */
export type JobContext = {
  jobId: string;
  sourceIds: string[];
  /** Outbound requests allowed for this run, retries included. */
  requests?: { used: number; max: number };
};

const storage = new AsyncLocalStorage<JobContext>();

export function runWithJobContext<T>(context: JobContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function currentJob(): JobContext | null {
  return storage.getStore() ?? null;
}
