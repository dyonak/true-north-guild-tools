import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { google } from "googleapis";
import type { AppConfig } from "@tn/config";
import { DRIVE_STATE_KEY, getState, googleCredentials, isValidBackupFilename, recordAudit, SYSTEM_ACTOR, type DriveState } from "@tn/core";
import { BACKUP_EXCLUDED_TABLES, backups, ensureAppRole, type BackupKind, type Db } from "@tn/db";

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "inherit", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited with ${code}: ${stderr.trim().slice(-800)}`))));
  });
}

export class BackupService {
  constructor(
    readonly db: Db,
    readonly config: AppConfig,
    readonly dbUrl: string,
  ) {}

  get dir() {
    return this.config.backups.dir;
  }

  /** Writes a custom-format dump of everything except the backup bookkeeping tables. */
  async createBackup(kind: BackupKind, createdBy: string | null = null) {
    await mkdir(this.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const filename = `truenorth-${stamp}-${kind.replace("_", "-")}.dump`;
    const tmp = path.join(this.dir, `.${filename}.part`);
    // Leave out the bookkeeping tables and their id sequences.
    const excludes = BACKUP_EXCLUDED_TABLES.flatMap((t) => ["--exclude-table", `public.${t}`, "--exclude-table", `public.${t}_id_seq`]);
    await run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", ...excludes, "--file", tmp, "--dbname", this.dbUrl]);
    await rename(tmp, path.join(this.dir, filename));
    const { size } = await stat(path.join(this.dir, filename));
    const [row] = await this.db.insert(backups).values({ filename, sizeBytes: size, kind, createdBy }).returning();
    await this.uploadToDrive(row!.id, filename).catch(() => {});
    await this.prune();
    return row!;
  }

  /** Takes a fresh backup, then replaces the database contents with the given backup. */
  async restore(filename: string, requestedBy: string | null) {
    if (!isValidBackupFilename(filename)) throw new Error("Invalid backup filename");
    const full = path.join(this.dir, filename);
    await stat(full);
    const safety = await this.createBackup("pre_restore", requestedBy);
    await run("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error", "--dbname", this.dbUrl, full]);
    // Grants aren't in the dump; give the app role its table access back.
    await ensureAppRole(this.db);
    // pg_restore leaves the planner without statistics; refresh them.
    await this.db.execute(sql`analyze`);
    return safety;
  }

  async uploadToDrive(backupId: number, filename: string) {
    const drive = await getState<DriveState>(this.db, DRIVE_STATE_KEY);
    const creds = await googleCredentials(this.db, this.config);
    // Wait until setup on the Backups page has made the folder and passed its test write.
    if (!drive?.folderId || !drive.verifiedAt || !creds) return;
    try {
      const auth = new google.auth.OAuth2(creds.clientId, creds.clientSecret);
      auth.setCredentials({ refresh_token: drive.refreshToken });
      const api = google.drive({ version: "v3", auth });
      const res = await api.files.create({
        requestBody: { name: filename, parents: [drive.folderId] },
        media: { mimeType: "application/octet-stream", body: createReadStream(path.join(this.dir, filename)) },
        fields: "id",
      });
      await this.db.update(backups).set({ driveFileId: res.data.id ?? null, driveError: null }).where(eq(backups.id, backupId));
    } catch (err) {
      const message = (err as Error).message?.slice(0, 300) ?? "upload failed";
      await this.db.update(backups).set({ driveError: message }).where(eq(backups.id, backupId));
      await recordAudit(this.db, SYSTEM_ACTOR, { type: "admin", action: "backup.drive_failed", summary: `⚠️ Google Drive upload of ${filename} failed: ${message}`, guildId: this.config.platform.homeGuildId });
      throw err;
    }
  }

  /** Keeps the newest N automatic, manual, and pre-restore backups, locally and on Drive. Uploaded files are kept. */
  async prune() {
    const rows = await this.db
      .select()
      .from(backups)
      .where(and(isNull(backups.deletedAt), inArray(backups.kind, ["scheduled", "manual", "pre_restore"])))
      .orderBy(asc(backups.createdAt));
    const excess = rows.length - this.config.backups.retention;
    if (excess <= 0) return;
    const drive = await getState<DriveState>(this.db, DRIVE_STATE_KEY);
    let api: ReturnType<typeof google.drive> | undefined;
    const creds = await googleCredentials(this.db, this.config);
    if (drive && creds) {
      const auth = new google.auth.OAuth2(creds.clientId, creds.clientSecret);
      auth.setCredentials({ refresh_token: drive.refreshToken });
      api = google.drive({ version: "v3", auth });
    }
    for (const row of rows.slice(0, excess)) {
      await rm(path.join(this.dir, row.filename), { force: true });
      if (api && row.driveFileId) await api.files.delete({ fileId: row.driveFileId }).catch(() => {});
      await this.db.update(backups).set({ deletedAt: new Date() }).where(eq(backups.id, row.id));
    }
  }

  /** When the newest automatic or manual backup was taken, if any. */
  async lastBackupAt(): Promise<Date | null> {
    const [row] = await this.db
      .select({ createdAt: backups.createdAt })
      .from(backups)
      .where(and(isNull(backups.deletedAt), inArray(backups.kind, ["scheduled", "manual", "pre_restore"])))
      .orderBy(desc(backups.createdAt))
      .limit(1);
    return row?.createdAt ?? null;
  }

  /** Makes the table match the files on disk (after a move to a new server, or manual cleanup). */
  async reconcile() {
    await mkdir(this.dir, { recursive: true });
    const all = await readdir(this.dir);
    // A dump cut off by a restart leaves its temporary file behind; it is never a usable backup.
    for (const f of all) if (f.startsWith(".") && f.endsWith(".dump.part")) await rm(path.join(this.dir, f), { force: true });
    const files = all.filter(isValidBackupFilename);
    const rows = await this.db.select().from(backups).where(isNull(backups.deletedAt));
    const known = new Set(rows.map((r) => r.filename));
    for (const f of files) {
      if (known.has(f)) continue;
      const { size, mtime } = await stat(path.join(this.dir, f));
      const kind: BackupKind = f.includes("-uploaded") ? "uploaded" : f.includes("-pre-restore") ? "pre_restore" : f.includes("-scheduled") ? "scheduled" : "manual";
      await this.db.insert(backups).values({ filename: f, sizeBytes: size, kind, createdAt: mtime }).onConflictDoUpdate({ target: backups.filename, set: { deletedAt: null, sizeBytes: size } });
    }
    const onDisk = new Set(files);
    for (const r of rows) {
      if (!onDisk.has(r.filename)) await this.db.update(backups).set({ deletedAt: new Date() }).where(eq(backups.id, r.id));
    }
  }
}
