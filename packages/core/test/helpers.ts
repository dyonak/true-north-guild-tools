import { eq, sql } from "drizzle-orm";
import { createDb, GUILD_TABLES, guilds, type Db } from "@tn/db";
import { seedCatalog } from "@tn/db/seed-data";
import { prepareDatabase } from "@tn/db/migrate";
import { guildSettingsSchema, type AppRole, type GuildSettings } from "@tn/config";
import { computeAccess, type Actor } from "../src/index";
type AppRoleList = AppRole[];

export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://truenorth:devpass@localhost:5432/truenorth_test";

export const testSettings: GuildSettings = guildSettingsSchema.parse({
  roles: { applicant: "Applicant", member: "Member", recruiter: "Recruiter", officer: "Officer" },
  guildLeaders: ["900000000000000001"],
  guildAdmins: ["900000000000000002"],
  channels: {},
});

export const ROLE_IDS = {
  applicant: "200000000000000001",
  member: "200000000000000002",
  recruiter: "200000000000000003",
  officer: "200000000000000004",
};

type Handle = { db: Db; client: { end: (o?: object) => Promise<void> } };
let admin: Handle | undefined;
const guildHandles = new Map<number, Handle>();

/**
 * A connection pinned to one guild, the way withGuild() runs: the app role
 * with row-level security, and the guild set for the whole session.
 */
export async function guildDb(guildId: number): Promise<Db> {
  let h = guildHandles.get(guildId);
  if (!h) {
    h = createDb(TEST_DB_URL, 1);
    await h.db.execute(sql.raw(`select set_config('app.guild_id', '${guildId}', false)`));
    await h.db.execute(sql.raw(`set role tn_app`));
    guildHandles.set(guildId, h);
  }
  return h.db;
}

/** Fresh database with guild 1 (True North) and guild 2 (Other Guild), returning guild 1's connection. */
export async function setupDb(): Promise<Db> {
  if (!admin) {
    admin = createDb(TEST_DB_URL, 2);
    await prepareDatabase(admin.db);
  }
  await admin.db.execute(sql.raw(`truncate ${GUILD_TABLES.join(", ")}, items, zones, item_icons, backups, backup_jobs, backup_state restart identity cascade`));
  await admin.db.execute(sql`delete from guilds where id > 2`);
  await admin.db
    .insert(guilds)
    .values({ id: 2, slug: "other", name: "Other Guild", discordGuildId: "100000000000000002", settings: testSettings })
    .onConflictDoNothing();
  await admin.db.update(guilds).set({ discordGuildId: "100000000000000001", settings: testSettings }).where(eq(guilds.id, 1));
  for (const id of [1, 2]) await seedCatalog(await guildDb(id), { force: true });
  return guildDb(1);
}

/** The superuser connection (no row-level security), for platform tables like guilds. */
export function platformTestDb(): Db {
  if (!admin) throw new Error("setupDb() first");
  return admin.db;
}

export async function teardownDb() {
  for (const h of guildHandles.values()) await h.client.end({ timeout: 5 });
  guildHandles.clear();
  await admin?.client.end({ timeout: 5 });
  admin = undefined;
}

export function actorFor(discordId: string, roles: AppRoleList, name = "Tester"): Actor {
  return { discordId, name, source: "web", access: computeAccess(discordId, roles, testSettings) };
}
