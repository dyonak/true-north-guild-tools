import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { databaseUrl } from "@tn/config";
import * as schema from "./schema";

export * from "./schema";
export * from "./guild";
export * from "./secrets";
export * from "./tickets";
export { schema };
export type Db = PostgresJsDatabase<typeof schema>;
/** A database handle or an open transaction. */
export type Tx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Role the app switches to for guild work. Row-level security applies to it. */
export const APP_ROLE = "tn_app";

const globalForDb = globalThis as unknown as { __tnDb?: { db: Db; client: postgres.Sql } };

/**
 * The platform connection: sees every guild's rows. Use it only for
 * platform work (finding a guild, the bot's cross-guild audit feed, backups).
 * Guild work goes through withGuild().
 */
export function platformDb(): Db {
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
  for (const pool of globalForGuilds.__tnGuildPools?.values() ?? []) await pool.client.end({ timeout: 5 });
  globalForGuilds.__tnGuildPools?.clear();
}

const globalForGuilds = globalThis as unknown as { __tnGuildPools?: Map<number, { db: Db; client: postgres.Sql }> };

/**
 * A small connection pool for one guild. Its connections log in already as
 * the app role with the guild set (startup options), so queries need no
 * per-request transaction or setup and can run in parallel.
 */
function guildPool(guildId: number): Db {
  const pools = (globalForGuilds.__tnGuildPools ??= new Map());
  let pool = pools.get(guildId);
  if (!pool) {
    const client = postgres(databaseUrl(), {
      max: 4,
      idle_timeout: 60,
      onnotice: () => {},
      connection: { options: `-c app.guild_id=${guildId} -c role=${APP_ROLE}` },
    });
    pool = { db: drizzle(client, { schema }), client };
    pools.set(guildId, pool);
  }
  return pool.db;
}

/**
 * Runs fn as one guild: inserts are stamped with that guild and row-level
 * security hides every other guild's rows. Writes that must be atomic open
 * their own transaction, as core functions do.
 *
 * With an explicit db (migrations, tests) it runs in a transaction on that
 * connection instead, setting the guild and role for the transaction.
 */
export async function withGuild<T>(guildId: number, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  if (!Number.isInteger(guildId) || guildId <= 0) throw new Error(`Invalid guild id ${guildId}`);
  if (!db) return fn(guildPool(guildId));
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.guild_id', ${String(guildId)}, true), set_config('role', ${APP_ROLE}, true)`);
    return fn(tx);
  });
}

/**
 * Gives the app role what it needs. Grants are not part of backups
 * (pg_dump --no-privileges), so this runs after every migration and restore.
 */
export async function ensureAppRole(db: Tx) {
  await db.execute(sql.raw(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${APP_ROLE}') THEN
        CREATE ROLE ${APP_ROLE} NOLOGIN;
      END IF;
    END
    $$;
  `));
  await db.execute(sql.raw(`GRANT ${APP_ROLE} TO CURRENT_USER`));
  const tables = [...schema.GUILD_TABLES, "items", "zones", "item_icons"].map((t) => `"${t}"`).join(", ");
  await db.execute(sql.raw(`GRANT USAGE ON SCHEMA public TO ${APP_ROLE}`));
  await db.execute(sql.raw(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables} TO ${APP_ROLE}`));
  await db.execute(sql.raw(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${APP_ROLE}`));
  await db.execute(sql.raw(`GRANT EXECUTE ON FUNCTION current_guild_id() TO ${APP_ROLE}`));
}
