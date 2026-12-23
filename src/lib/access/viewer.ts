import "server-only";
import { headers } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { cache } from "react";
import { getAuth } from "@/lib/auth";
import { displayGate, type Gate } from "@/lib/governance/display";
import { resolveViewer, type Viewer } from "./viewer-core";

export type { Viewer } from "./viewer-core";

/** Set by a private page after it has checked the account and password. Lives for that one request only. */
const request = cache((): { owner: Viewer | null } => ({ owner: null }));
export function viewAsOwner(audience: Viewer["audience"]) {
  request().owner = { owner: true, audience };
}

const configuredViewer: () => Promise<Viewer> = cache(() =>
  process.env.HUDDLEMARK_SITE !== "private" ? Promise.resolve({ owner: false, audience: "public" as const }) : resolveViewer(
    process.env,
    async (fresh) => getAuth().api.getSession({ headers: await headers(), ...(fresh ? { query: { disableCookieCache: true } } : {}) }),
    unstable_rethrow,
  ),
);

/** The viewer of the current request. Public unless a private page has verified the owner. */
export const currentViewer = async (): Promise<Viewer> => request().owner ?? configuredViewer();

/** The display gate for whoever is asking. Every loader and API route with restricted data uses this. */
export async function viewerGate(inputs: string[]): Promise<Gate> {
  return displayGate(inputs, process.env, (await currentViewer()).audience);
}
