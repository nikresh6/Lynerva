import { nextCookies } from "better-auth/next-js";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "@/db/schema";
import type { Mailer } from "@/lib/mail";

type Deps = {
  db: PostgresJsDatabase<typeof schema>;
  baseURL: string | { allowedHosts: string[]; protocol: "https"; fallback: string };
  trustedOrigins: string[];
  secret: string | undefined;
  mailer: Mailer;
  production: boolean;
};

/**
 * Better Auth settings, separate from the server-only singleton so tests can run the real library
 * against a local test database.
 * Recovery: reset tokens are stored hashed (storeIdentifier), expire in one hour, are consumed on use,
 * and revoke every session. Unknown addresses get the same answer and no mail. Rate limits live in
 * the database so they hold across server instances.
 */
export function authOptions({ db, baseURL, trustedOrigins, secret, mailer, production }: Deps) {
  return {
    appName: "Huddlemark",
    baseURL,
    trustedOrigins: [...new Set(trustedOrigins)],
    secret,
    database: drizzleAdapter(db, { provider: "pg", schema }),
    verification: { storeIdentifier: "hashed" as const },
    emailAndPassword: {
      // The owner's locked host has one account and takes no new ones.
      disableSignUp: process.env.HUDDLEMARK_LOCKED === "1",
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3_600,
      sendResetPassword: async ({ user, url, token }: { user: { email: string }; url: string; token: string }) => {
        await mailer.sendReset({ to: user.email, url, token });
      },
    },
    user: {
      // Account deletion asks for the password. Sessions, accounts and tracked positions cascade on the user row.
      deleteUser: { enabled: true },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },
    advanced: {
      // Better Auth's Drizzle join mode requires explicit Drizzle relations; use the multi-query path.
      database: { joins: false },
      cookiePrefix: "lynerva",
      useSecureCookies: production,
      trustedProxyHeaders: production,
    },
    rateLimit: {
      enabled: true,
      storage: "database" as const,
      modelName: "rateLimit",
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": { window: 60, max: 10 },
        "/sign-up/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 300, max: 3 },
        "/reset-password": { window: 300, max: 10 },
      },
    },
    plugins: [nextCookies()],
  };
}
