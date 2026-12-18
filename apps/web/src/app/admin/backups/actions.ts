"use server";

import { createWriteStream } from "node:fs";
import { open, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { and, eq, isNull } from "drizzle-orm";
import { loadConfig } from "@tn/config";
import {
  clearGoogleCredentials,
  DRIVE_STATE_KEY,
  isValidBackupFilename,
  recordAudit,
  requestBackup,
  requestRestore,
  RESTORE_PHRASE,
  saveGoogleCredentials,
  setState,
  UserError,
} from "@tn/core";
import { backups, platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { driveApi } from "@/lib/drive";
import { requireBackupAdmin } from "@/lib/viewer";

const PATHS = ["/admin/backups"];

export async function backupNowAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    await requestBackup(platformDb(), v.actor, v.guild.id);
    return "Backup queued. It usually finishes within a minute; refresh to see it.";
  }, PATHS);
}

export async function restoreAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    await requestRestore(platformDb(), v.actor, v.guild.id, str(fd, "filename") ?? "", str(fd, "phrase") ?? "");
    return "Restore queued. A fresh backup is taken first, then the database is restored. Refresh to follow progress.";
  }, PATHS);
}

export async function uploadBackupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) throw new UserError("Choose a backup file.");
    const head = Buffer.from(await file.slice(0, 5).arrayBuffer()).toString("latin1");
    if (head !== "PGDMP") throw new UserError("That isn't a True North backup (expected a PostgreSQL custom-format dump).");
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `truenorth-${stamp}-uploaded.dump`;
    const dir = loadConfig().backups.dir;
    const tmp = path.join(dir, `.${filename}.part`);
    await writeFile(tmp, Buffer.from(await file.arrayBuffer()));
    await rename(tmp, path.join(dir, filename));
    const db = platformDb();
    await db.insert(backups).values({ filename, sizeBytes: file.size, kind: "uploaded", createdBy: v.discordId });
    await recordAudit(db, v.actor, { type: "admin", action: "backup.uploaded", summary: `${v.name} uploaded backup ${filename}`, guildId: v.guild.id });
    return `Uploaded as ${filename}. You can restore it from the list below.`;
  }, PATHS);
}

/** Forgets the Drive sign-in and the Google client, so the panel is back to a fresh setup. Files on Drive stay. */
export async function disconnectDriveAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    const db = platformDb();
    await setState(db, DRIVE_STATE_KEY, null);
    await clearGoogleCredentials(db, v.actor, v.guild.id);
    await recordAudit(db, v.actor, { type: "admin", action: "backup.drive_disconnected", summary: `${v.name} disconnected Google Drive backups`, guildId: v.guild.id });
    return "Google Drive disconnected.";
  }, PATHS);
}

export async function saveGoogleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    await saveGoogleCredentials(platformDb(), v.actor, v.guild.id, loadConfig(), str(fd, "clientId") ?? "", str(fd, "clientSecret") ?? "");
    return "Saved. Taking you to Google to sign in…";
  }, PATHS);
}

/**
 * Downloads a backup from the Drive folder into the backups folder (unless the
 * same file is already there), then queues a restore from it.
 */
export async function restoreFromDriveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    const fileId = str(fd, "fileId") ?? "";
    if (!fileId) throw new UserError("Choose a backup.");
    if ((str(fd, "phrase") ?? "").toLowerCase() !== RESTORE_PHRASE) throw new UserError(`Type "${RESTORE_PHRASE}" to confirm.`);
    const conn = await driveApi();
    if (!conn?.state.folderId || !conn.state.verifiedAt) throw new UserError("Finish Google Drive setup first.");
    const meta = await conn.api.files.get({ fileId, fields: "id,name,parents,trashed" });
    if (meta.data.trashed || !meta.data.parents?.includes(conn.state.folderId) || !meta.data.name || !isValidBackupFilename(meta.data.name)) {
      throw new UserError("That file isn't a backup in the Drive folder.");
    }
    const db = platformDb();
    const dir = loadConfig().backups.dir;
    let filename = meta.data.name;
    const [local] = await db.select().from(backups).where(and(eq(backups.filename, filename), isNull(backups.deletedAt)));
    const onDisk = local ? await stat(path.join(dir, filename)).then(() => true, () => false) : false;
    if (!onDisk) {
      // A name already used by a pruned or missing file gets a fresh one so nothing is overwritten.
      if (local || (await db.select({ id: backups.id }).from(backups).where(eq(backups.filename, filename))).length) {
        filename = `truenorth-${new Date().toISOString().replace(/[:.]/g, "-")}-uploaded.dump`;
      }
      const tmp = path.join(dir, `.${filename}.part`);
      try {
        const res = await conn.api.files.get({ fileId, alt: "media" }, { responseType: "stream" });
        await pipeline(res.data as unknown as Readable, createWriteStream(tmp));
        const fh = await open(tmp, "r");
        const head = Buffer.alloc(5);
        await fh.read(head, 0, 5, 0);
        await fh.close();
        if (head.toString("latin1") !== "PGDMP") throw new UserError("That Drive file isn't a True North backup.");
        await rename(tmp, path.join(dir, filename));
      } catch (err) {
        await rm(tmp, { force: true });
        throw err;
      }
      const { size } = await stat(path.join(dir, filename));
      // Kind "uploaded" so pruning (which runs during the pre-restore backup) never removes it.
      await db.insert(backups).values({ filename, sizeBytes: size, kind: "uploaded", createdBy: v.discordId, driveFileId: fileId });
      await recordAudit(db, v.actor, { type: "admin", action: "backup.drive_downloaded", summary: `${v.name} downloaded backup ${meta.data.name} from Google Drive`, guildId: v.guild.id });
    }
    await requestRestore(db, v.actor, v.guild.id, filename, RESTORE_PHRASE);
    return `Restore from ${meta.data.name} queued. A fresh backup is taken first, then the database is restored. Refresh to follow progress.`;
  }, PATHS);
}
