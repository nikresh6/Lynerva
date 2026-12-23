import "server-only";

import { betterAuth } from "better-auth/minimal";
import { getDb } from "@/db";
import { authOptions } from "@/lib/auth/options";
import { authOrigins } from "@/lib/auth/origins";
import { resetMailer } from "@/lib/mail";

function createAuth() {
  const { baseURL, trustedOrigins } = authOrigins(process.env);
  const secret =
    process.env.BETTER_AUTH_SECRET ?? process.env.AUTH_SECRET;

  if (process.env.NODE_ENV === "production" && !secret) {
    throw new Error(
      "BETTER_AUTH_SECRET is required for Huddlemark account authentication.",
    );
  }

  return betterAuth(
    authOptions({
      db: getDb(),
      baseURL,
      trustedOrigins,
      secret,
      mailer: resetMailer(process.env),
      production: process.env.NODE_ENV === "production",
    }),
  );
}

type LynervaAuth = ReturnType<typeof createAuth>;

let cachedAuth: LynervaAuth | null = null;

export function getAuth(): LynervaAuth {
  if (!cachedAuth) cachedAuth = createAuth();
  return cachedAuth;
}

export type Session = LynervaAuth["$Infer"]["Session"];
