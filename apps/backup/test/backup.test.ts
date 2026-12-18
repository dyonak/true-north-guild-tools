import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { AppConfig } from "@tn/config";
import { createDb, backupJobs, backups, characters, GUILD_TABLES, members, withGuild, type Db } from "@tn/db";
import { prepareDatabase } from "@tn/db/migrate";
import { BackupService } from "../src/backup";

const URL = process.env.TEST_DATABASE_URL ?? "postgres://truenorth:devpass@localhost:5432/truenorth_test";

describe("backup and restore", () => {
  let db: Db;
  let client: { end: (o?: object) => Promise<void> };
  let dir: string;
  let service: BackupService;

  beforeAll(async () => {
    ({ db, client } = createDb(URL, 2));
    await prepareDatabase(db);
    await db.execute(sql.raw(`truncate ${GUILD_TABLES.join(", ")}, backups, backup_jobs, backup_state restart identity cascade`));
    await prepareDatabase(db); // reseed guild 1's catalog
    dir = await mkdtemp(path.join(tmpdir(), "tn-backups-"));
    const config = { backups: { dir, retention: 2, time: "03:00" }, google: {}, timezone: "UTC", platform: { homeGuildId: 1 } } as unknown as AppConfig;
    service = new BackupService(db, config, URL);
  });

  afterAll(async () => {
    await client.end({ timeout: 5 });
    await rm(dir, { recursive: true, force: true });
  });

  it("restores data cleanly and leaves the job and backup tables alone", async () => {
    await db.insert(members).values({ guildId: 1, discordId: "300000000000000001", displayName: "Alice", username: "alice", roles: ["member"] });
    await db.insert(characters).values({ guildId: 1, name: "Elowen", memberId: "300000000000000001" });

    const first = await service.createBackup("manual");

    await db.update(characters).set({ name: "Changed" });
    await db.insert(characters).values({ guildId: 1, name: "Extra", memberId: "300000000000000001" });
    const [job] = await db.insert(backupJobs).values({ type: "restore", status: "running", filename: first.filename }).returning();

    const safety = await service.restore(first.filename, null);
    expect(safety.kind).toBe("pre_restore");

    const names = (await db.select().from(characters)).map((c) => c.name);
    expect(names).toEqual(["Elowen"]);
    const [stillThere] = await db.select().from(backupJobs).where(eq(backupJobs.id, job!.id));
    expect(stillThere?.status).toBe("running");
    const files = await db.select().from(backups);
    expect(files.map((f) => f.kind).sort()).toEqual(["manual", "pre_restore"]);

    // The seed still exists after a restore.
    const [{ n }] = (await db.execute(sql`select count(*)::int as n from classes where guild_id = 1`)) as unknown as [{ n: number }];
    expect(n).toBe(18);
    // Row-level security and the app role still work after a restore.
    const seen = await withGuild(1, (tx) => tx.select().from(characters), db);
    expect(seen.map((c) => c.name)).toEqual(["Elowen"]);
    expect(await withGuild(2, (tx) => tx.select().from(characters), db)).toHaveLength(0);
  });

  it("prunes to the retention count", async () => {
    await service.createBackup("scheduled");
    await service.createBackup("scheduled");
    const live = (await db.select().from(backups)).filter((b) => !b.deletedAt);
    expect(live).toHaveLength(2);
    await service.reconcile();
    expect((await db.select().from(backups)).filter((b) => !b.deletedAt)).toHaveLength(2);
  });

  it("cleans up a dump cut off by a restart and knows when the last backup was", async () => {
    const part = path.join(dir, ".truenorth-2026-12-18T03-00-00-000Z-scheduled.dump.part");
    await writeFile(part, "half a dump");
    await service.reconcile();
    expect(existsSync(part)).toBe(false);
    const last = await service.lastBackupAt();
    expect(last).toBeInstanceOf(Date);
    expect(Date.now() - last!.getTime()).toBeLessThan(60_000);
  });
});
