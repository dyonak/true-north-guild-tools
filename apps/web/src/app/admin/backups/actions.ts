"use server";

import { rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "@tn/config";
import { clearGoogleCredentials, DRIVE_STATE_KEY, recordAudit, requestBackup, requestRestore, saveGoogleCredentials, setState, UserError } from "@tn/core";
import { backups, platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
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

export async function disconnectDriveAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    const db = platformDb();
    await setState(db, DRIVE_STATE_KEY, null);
    await recordAudit(db, v.actor, { type: "admin", action: "backup.drive_disconnected", summary: `${v.name} disconnected Google Drive backups`, guildId: v.guild.id });
    return "Google Drive disconnected.";
  }, PATHS);
}

export async function saveGoogleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    await saveGoogleCredentials(platformDb(), v.actor, v.guild.id, loadConfig(), str(fd, "clientId") ?? "", str(fd, "clientSecret") ?? "");
    return "Google OAuth client saved.";
  }, PATHS);
}

export async function clearGoogleAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireBackupAdmin();
    await clearGoogleCredentials(platformDb(), v.actor, v.guild.id);
    return "Google OAuth client removed.";
  }, PATHS);
}
