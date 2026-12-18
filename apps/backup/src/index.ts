import { and, asc, eq, inArray } from "drizzle-orm";
import { Cron } from "croner";
import { databaseUrl, loadConfig } from "@tn/config";
import { recordAudit, SYSTEM_ACTOR } from "@tn/core";
import { backupJobs, closeDb, platformDb } from "@tn/db";
import { BackupService } from "./backup";

const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

const config = loadConfig();
// Backups cover every guild, so the worker uses the platform connection.
// Its notices go to the home guild's audit feed.
const db = platformDb();
const guildId = config.platform.homeGuildId;
const service = new BackupService(db, config, databaseUrl(config));

async function claimJob() {
  return db.transaction(async (tx) => {
    const [job] = await tx
      .select()
      .from(backupJobs)
      .where(eq(backupJobs.status, "queued"))
      .orderBy(asc(backupJobs.id))
      .limit(1)
      .for("update", { skipLocked: true });
    if (!job) return undefined;
    await tx.update(backupJobs).set({ status: "running", startedAt: new Date() }).where(eq(backupJobs.id, job.id));
    return job;
  });
}

let busy = false;
let stopping = false;
let current: Promise<void> | null = null;
function processJobs() {
  if (busy || stopping) return current ?? Promise.resolve();
  current = runJobs().finally(() => {
    current = null;
  });
  return current;
}
async function runJobs() {
  busy = true;
  try {
    for (let job = stopping ? undefined : await claimJob(); job; job = stopping ? undefined : await claimJob()) {
      log(`Running ${job.type} job ${job.id}`);
      try {
        if (job.type === "backup") {
          const row = await service.createBackup(job.requestedBy ? "manual" : "scheduled", job.requestedBy);
          await recordAudit(db, SYSTEM_ACTOR, {
            type: "admin",
            action: "backup.created",
            summary: `Backup ${row.filename} created${job.requestedByName ? ` (requested by ${job.requestedByName})` : ""}`,
            guildId,
          });
        } else {
          const safety = await service.restore(job.filename!, job.requestedBy);
          await service.reconcile();
          await recordAudit(db, SYSTEM_ACTOR, {
            type: "admin",
            action: "restore.completed",
            summary: `⚠️ Database restored from ${job.filename} by ${job.requestedByName ?? "unknown"}. Safety backup taken first: ${safety.filename}`,
            guildId,
          });
        }
        // The jobs table is never part of a dump, so this row survives a restore.
        await db.update(backupJobs).set({ status: "done", finishedAt: new Date() }).where(eq(backupJobs.id, job.id));
        log(`Job ${job.id} done`);
      } catch (err) {
        const message = (err as Error).message.slice(0, 1000);
        log(`Job ${job.id} failed: ${message}`);
        await db.update(backupJobs).set({ status: "failed", error: message, finishedAt: new Date() }).where(eq(backupJobs.id, job.id));
        await recordAudit(db, SYSTEM_ACTOR, { type: "admin", action: `${job.type}.failed`, summary: `⚠️ ${job.type === "backup" ? "Backup" : "Restore"} job failed: ${message.slice(0, 300)}`, guildId });
      }
    }
  } catch (err) {
    log("Job loop error", err);
  } finally {
    busy = false;
  }
}

async function main() {
  // Jobs left "running" by a crash will never finish; mark them failed.
  await db
    .update(backupJobs)
    .set({ status: "failed", error: "Interrupted by a restart", finishedAt: new Date() })
    .where(inArray(backupJobs.status, ["running"]));
  await service.reconcile();

  const queueBackup = async () => {
    const [active] = await db.select().from(backupJobs).where(and(inArray(backupJobs.status, ["queued", "running"]))).limit(1);
    if (!active) await db.insert(backupJobs).values({ type: "backup" });
  };
  const [hh, mm] = config.backups.time.split(":").map(Number);
  const cron = new Cron(`${mm} ${hh} * * *`, { timezone: config.timezone, protect: true }, async () => {
    await queueBackup();
    void processJobs();
  });
  // If the worker was down when the daily backup was due, take it now rather than skip a day.
  const last = await service.lastBackupAt();
  const due = cron.previousRuns(1)[0];
  if (!last || (due && last < due)) {
    log(`No backup since ${last?.toISOString() ?? "ever"}; taking the missed daily backup now.`);
    await queueBackup();
  }
  log(`Backup worker ready. Daily backup at ${config.backups.time} ${config.timezone}, keeping ${config.backups.retention}.`);

  setInterval(processJobs, 3000);
  void processJobs();
}

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, async () => {
    if (stopping) return;
    stopping = true;
    log(`${sig}, shutting down`);
    // Let a backup in progress finish (a restore runs in one transaction, so
    // cutting it off leaves the database as it was; the job is marked failed
    // on the next start).
    await Promise.race([current, new Promise((r) => setTimeout(r, 25_000))]);
    await closeDb();
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
