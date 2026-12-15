import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb, type Db } from "@tn/db";
import { seedCatalog } from "@tn/db/seed-data";
import { MIGRATIONS_DIR } from "@tn/db/migrate";
import type { AppConfig } from "@tn/config";
import type { AppRole } from "@tn/config";
import { computeAccess, type Actor } from "../src/index";
type AppRoleList = AppRole[];

export const TEST_DB_URL = process.env.TEST_DATABASE_URL ?? "postgres://truenorth:devpass@localhost:5432/truenorth_test";

export const testConfig = {
  discord: {
    token: "x",
    clientId: "x",
    clientSecret: "x",
    guildId: "100000000000000000",
    roles: { applicant: "Applicant", member: "Member", recruiter: "Recruiter", officer: "Officer" },
    guildLeaders: ["900000000000000001"],
    guildAdmins: ["900000000000000002"],
    channels: {},
  },
} as unknown as AppConfig;

export const ROLE_IDS = {
  applicant: "200000000000000001",
  member: "200000000000000002",
  recruiter: "200000000000000003",
  officer: "200000000000000004",
};

let handle: { db: Db; client: { end: (o?: object) => Promise<void> } } | undefined;

export async function setupDb(): Promise<Db> {
  if (!handle) {
    handle = createDb(TEST_DB_URL, 3);
    await migrate(handle.db, { migrationsFolder: MIGRATIONS_DIR });
  }
  await handle.db.execute(sql`truncate members, role_history, characters, character_skills, audit_log, import_rows, settings, classes, races, skills, backups, backup_jobs, backup_state restart identity cascade`);
  await seedCatalog(handle.db, { force: true });
  return handle.db;
}

export async function teardownDb() {
  await handle?.client.end({ timeout: 5 });
  handle = undefined;
}

export function actorFor(discordId: string, roles: AppRoleList, name = "Tester"): Actor {
  return { discordId, name, source: "web", access: computeAccess(discordId, roles, testConfig) };
}
