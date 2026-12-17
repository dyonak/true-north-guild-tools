import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { backupJobs, backupState, backups, settings, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";

export async function getSetting<T>(db: Tx, key: string, fallback: T): Promise<T> {
  const [row] = await db.select().from(settings).where(eq(settings.key, key));
  return row ? (row.value as T) : fallback;
}

export async function setSetting(db: Tx, actor: Actor, key: string, value: unknown) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can change settings.");
  await db
    .insert(settings)
    .values({ key, value: value as object, updatedBy: actor.discordId })
    .onConflictDoUpdate({ target: [settings.guildId, settings.key], set: { value: value as object, updatedBy: actor.discordId, updatedAt: new Date() } });
  await recordAudit(db, actor, { type: "admin", action: "settings.changed", summary: `${actor.name} changed setting ${key}`, entityType: "setting", entityId: key });
}

/** Machine state that survives restores (Google Drive tokens and folder). */
export async function getState<T>(db: Tx, key: string): Promise<T | undefined> {
  const [row] = await db.select().from(backupState).where(eq(backupState.key, key));
  return row?.value as T | undefined;
}

export async function setState(db: Tx, key: string, value: unknown | null) {
  if (value === null) {
    await db.delete(backupState).where(eq(backupState.key, key));
    return;
  }
  await db
    .insert(backupState)
    .values({ key, value: value as object })
    .onConflictDoUpdate({ target: backupState.key, set: { value: value as object, updatedAt: new Date() } });
}

export interface DriveState {
  refreshToken: string;
  folderId?: string;
  folderName?: string;
  connectedBy: string;
  connectedAt: string;
  email?: string;
}
export const DRIVE_STATE_KEY = "google_drive";

// ---------------------------------------------------------------------------
// Backup jobs (the web app queues them; the backup worker runs them)
// ---------------------------------------------------------------------------

export const RESTORE_PHRASE = "restore the database";
const BACKUP_FILE_RE = /^truenorth-[\w.-]+\.dump$/;

export function isValidBackupFilename(name: string) {
  return BACKUP_FILE_RE.test(name) && !name.includes("..");
}

// Backup tables belong to the platform: these take the platform connection, and
// the caller checks canManageBackups(). guildId says whose audit feed gets the entry.
function requireSystem(actor: Actor) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can manage backups.");
}

export async function listBackups(db: Tx) {
  return db.select().from(backups).where(isNull(backups.deletedAt)).orderBy(desc(backups.createdAt));
}

export async function listJobs(db: Tx, limit = 20) {
  return db.select().from(backupJobs).orderBy(desc(backupJobs.createdAt)).limit(limit);
}

async function activeJob(db: Tx) {
  const [job] = await db.select().from(backupJobs).where(inArray(backupJobs.status, ["queued", "running"])).limit(1);
  return job;
}

export async function requestBackup(db: Tx, actor: Actor, guildId: number) {
  requireSystem(actor);
  if (await activeJob(db)) throw new UserError("A backup or restore is already in progress.");
  const [job] = await db
    .insert(backupJobs)
    .values({ type: "backup", requestedBy: actor.discordId, requestedByName: actor.name })
    .returning();
  await recordAudit(db, actor, { type: "admin", action: "backup.requested", summary: `${actor.name} started a backup`, entityType: "backup_job", entityId: job!.id, guildId });
  return job!;
}

export async function requestRestore(db: Tx, actor: Actor, guildId: number, filename: string, phrase: string) {
  requireSystem(actor);
  if (phrase.trim().toLowerCase() !== RESTORE_PHRASE) throw new UserError(`Type "${RESTORE_PHRASE}" to confirm.`);
  if (!isValidBackupFilename(filename)) throw new UserError("That isn't a backup file.");
  const [file] = await db.select().from(backups).where(and(eq(backups.filename, filename), isNull(backups.deletedAt)));
  if (!file) throw new UserError("Backup not found.");
  if (await activeJob(db)) throw new UserError("A backup or restore is already in progress.");
  const [job] = await db
    .insert(backupJobs)
    .values({ type: "restore", filename, requestedBy: actor.discordId, requestedByName: actor.name })
    .returning();
  await recordAudit(db, actor, {
    type: "admin",
    action: "restore.requested",
    summary: `${actor.name} started a restore from ${filename}`,
    entityType: "backup_job",
    entityId: job!.id,
    guildId,
  });
  return job!;
}
