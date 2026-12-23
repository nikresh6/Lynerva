/**
 * Who is asking. The owner is identified by server configuration only (HUDDLEMARK_OWNER_USER_ID) matched
 * against the signed-in user id. Never by email (sign-up does not verify it), a role column, a request
 * header or anything the client sends. Everyone else is a third party and gets public-eligible data,
 * including invited users. Every failure answers "not the owner".
 */
import { resolveAudience, type Audience } from "@/lib/governance/registry";

type Env = Record<string, string | undefined>;
export type ViewerSession = { user: { id: string } } | null;
export type Viewer = { owner: boolean; audience: Audience };

const PUBLIC: Viewer = { owner: false, audience: "public" };

export const ownerUserId = (env: Env) => env.HUDDLEMARK_OWNER_USER_ID?.trim() || null;

/**
 * `getSession(false)` may answer from the signed session cookie. A match is confirmed with
 * `getSession(true)`, which reads the database, so a signed-out or revoked session loses access at once.
 * `rethrow` lets framework control-flow errors escape the fail-closed catch.
 */
export async function resolveViewer(env: Env, getSession: (fresh: boolean) => Promise<ViewerSession>, rethrow: (error: unknown) => void = () => {}): Promise<Viewer> {
  if (resolveAudience(env) === "owner-local") return { owner: true, audience: "owner-local" };
  const owner = ownerUserId(env);
  if (!owner) return PUBLIC;
  try {
    if ((await getSession(false))?.user.id !== owner) return PUBLIC;
    return (await getSession(true))?.user.id === owner ? { owner: true, audience: "owner" } : PUBLIC;
  } catch (error) {
    rethrow(error);
    return PUBLIC;
  }
}
