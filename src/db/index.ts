import "server-only";

import postgres, { type Sql } from "postgres";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import * as schema from "./schema";

let database: PostgresJsDatabase<typeof schema> | undefined;
let rawClient: Sql | undefined;

export function activeDatabaseUrl() {
  const url = process.env.DATABASE_URL ?? process.env.NEON_DATABASE_URL;
  if (!url || !/^postgres(?:ql)?:\/\//.test(url)) {
    throw new Error("Neon PostgreSQL DATABASE_URL is required for Huddlemark");
  }
  return url;
}

export function getDb(): PostgresJsDatabase<typeof schema> {
  if (!database) {
    const client = postgres(activeDatabaseUrl(), {
      max: 3,
      idle_timeout: 20,
      connect_timeout: 15,
      prepare: false,
    });
    database = drizzle(client, { schema });
  }
  return database;
}

/**
 * A separate small pool for code that uses postgres-js directly (job store, prospective store).
 * Not shared with Drizzle: its driver replaces the client's date and JSON serializers with
 * pass-through functions, which breaks Date and object parameters in raw queries.
 */
export function getSqlClient(): Sql {
  rawClient ??= postgres(activeDatabaseUrl(), { max: 2, idle_timeout: 20, connect_timeout: 15, prepare: false, onnotice: () => {} });
  return rawClient;
}

export type Database = ReturnType<typeof getDb>;
