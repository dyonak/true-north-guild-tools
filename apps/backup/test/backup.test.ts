import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import type { AppConfig } from "@tn/config";
import { createDb, backupJobs, backups, characters, members, type Db } from "@tn/db";
import { MIGRATIONS_DIR } from "@tn/db/migrate";
import { seedCatalog } from "@tn/db/seed-data";
import { BackupService } from "../src/backup";

const URL = process.env.TEST_DATABASE_URL ?? "postgres://truenorth:devpass@localhost:5432/truenorth_test";

describe("backup and restore", () => {
  let db: Db;
  let client: { end: (o?: object) => Promise<void> };
  let dir: string;
  let service: BackupService;

  beforeAll(async () => {
    ({ db, client } = createDb(URL, 2));
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    await db.execute(sql`truncate members, characters, backups, backup_jobs, backup_state, settings, classes, races, skills restart identity cascade`);
    await seedCatalog(db, { force: true });
    dir = await mkdtemp(path.join(tmpdir(), "tn-backups-"));
    const config = { backups: { dir, retention: 2, time: "03:00" }, google: {}, timezone: "UTC" } as unknown as AppConfig;
    service = new BackupService(db, config, URL);
  });

  afterAll(async () => {
    await client.end({ timeout: 5 });
    await rm(dir, { recursive: true, force: true });
  });

  it("restores data cleanly and leaves the job and backup tables alone", async () => {
    await db.insert(members).values({ discordId: "300000000000000001", displayName: "Alice", username: "alice", roles: ["member"] });
    await db.insert(characters).values({ name: "Elowen", memberId: "300000000000000001" });

    const first = await service.createBackup("manual");

    await db.update(characters).set({ name: "Changed" });
    await db.insert(characters).values({ name: "Extra", memberId: "300000000000000001" });
    const [job] = await db.insert(backupJobs).values({ type: "restore", status: "running", filename: first.filename }).returning();

    const safety = await service.restore(first.filename, null);
    expect(safety.kind).toBe("pre_restore");

    const names = (await db.select().from(characters)).map((c) => c.name);
    expect(names).toEqual(["Elowen"]);
    const [stillThere] = await db.select().from(backupJobs).where(eq(backupJobs.id, job!.id));
    expect(stillThere?.status).toBe("running");
    const files = await db.select().from(backups);
    expect(files.map((f) => f.kind).sort()).toEqual(["manual", "pre_restore"]);

    // The ledger trigger and seed still exist after a restore.
    const [{ n }] = (await db.execute(sql`select count(*)::int as n from classes`)) as unknown as [{ n: number }];
    expect(n).toBe(18);
  });

  it("prunes to the retention count", async () => {
    await service.createBackup("scheduled");
    await service.createBackup("scheduled");
    const live = (await db.select().from(backups)).filter((b) => !b.deletedAt);
    expect(live).toHaveLength(2);
    await service.reconcile();
    expect((await db.select().from(backups)).filter((b) => !b.deletedAt)).toHaveLength(2);
  });
});
