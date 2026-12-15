import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseUrl } from "@tn/config";
import * as schema from "./schema";

export * from "./schema";
export { schema };
export type Db = PostgresJsDatabase<typeof schema>;
/** A database handle or an open transaction. */
export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { __tnDb?: { db: Db; client: postgres.Sql } };

/** One pooled connection per process (survives Next.js hot reloads in dev). */
export function getDb(): Db {
  if (!globalForDb.__tnDb) {
    const client = postgres(databaseUrl(), { max: 10, onnotice: () => {} });
    globalForDb.__tnDb = { db: drizzle(client, { schema }), client };
  }
  return globalForDb.__tnDb.db;
}

export function createDb(url: string, max = 5): { db: Db; client: postgres.Sql } {
  const client = postgres(url, { max, onnotice: () => {} });
  return { db: drizzle(client, { schema }), client };
}

export async function closeDb() {
  if (globalForDb.__tnDb) {
    await globalForDb.__tnDb.client.end({ timeout: 5 });
    globalForDb.__tnDb = undefined;
  }
}
