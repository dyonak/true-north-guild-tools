import { fileURLToPath } from "node:url";
import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { databaseUrl, loadConfig, type AppConfig } from "@tn/config";
import { createDb, ensureAppRole, withGuild, type Db } from "./index";
import { guildsWithoutServer, listServedGuilds, syncLegacyConfig } from "./guild";
import { seedCatalog } from "./seed-data";

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle");

/** Migrations, app role grants, and each guild's seed catalog. Safe to run repeatedly. */
export async function prepareDatabase(db: Db, config?: AppConfig) {
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  await ensureAppRole(db);
  if (config && (await syncLegacyConfig(db, config))) {
    console.log(`Guild settings from config.yml applied to guild ${config.platform.homeGuildId}.`);
  }
  for (const g of await listServedGuilds(db)) {
    await withGuild(g.id, (tx) => seedCatalog(tx), db);
  }
  for (const g of await guildsWithoutServer(db)) {
    console.warn(`Guild ${g.id} (${g.name}) has no Discord server set yet.`);
  }
  // Fresh planner statistics. Without them Postgres can't tell how many rows
  // match "guild_id = current guild" (a new column after migration 0002) and
  // picks very slow nested-loop plans. Takes well under a second at guild sizes.
  await db.execute(sql`analyze`);
}

/** Applies pending migrations, then makes sure the seed catalog exists. Safe to run on every start. */
export async function runMigrations(url = databaseUrl()) {
  const { db, client } = createDb(url, 1);
  try {
    let config: AppConfig | undefined;
    try {
      config = loadConfig();
    } catch (err) {
      console.warn(`config.yml not loaded (${(err as Error).message.split("\n")[0]}); skipping guild settings sync.`);
    }
    await prepareDatabase(db, config);
  } finally {
    await client.end({ timeout: 5 });
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  runMigrations()
    .then(() => {
      console.log("Migrations applied and catalog seeded.");
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
