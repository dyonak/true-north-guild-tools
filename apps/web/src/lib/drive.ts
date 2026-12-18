import "server-only";
import { Readable } from "node:stream";
import { google, type drive_v3 } from "googleapis";
import { loadConfig } from "@tn/config";
import { DRIVE_STATE_KEY, getState, googleCredentials, isValidBackupFilename, recordAudit, setState, type Actor, type DriveState } from "@tn/core";
import { platformDb } from "@tn/db";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DEFAULT_DRIVE_FOLDER = "True North Guild Backups";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const TEST_FILE = ".truenorth-write-test";

export function driveCallbackUrl() {
  return `${loadConfig().web.url.replace(/\/$/, "")}/api/drive/callback`;
}

/** The Google OAuth client from the Backups page (or config.yml), or null when none is set. */
export async function oauthClient() {
  const creds = await googleCredentials(platformDb(), loadConfig());
  if (!creds) return null;
  return new google.auth.OAuth2(creds.clientId, creds.clientSecret, driveCallbackUrl());
}

/** A Drive API signed in with the saved refresh token, or null before sign-in. */
export async function driveApi(): Promise<{ api: drive_v3.Drive; state: DriveState } | null> {
  const state = await getState<DriveState>(platformDb(), DRIVE_STATE_KEY);
  const client = await oauthClient();
  if (!state || !client) return null;
  client.setCredentials({ refresh_token: state.refreshToken });
  return { api: google.drive({ version: "v3", auth: client }), state };
}

export function folderUrl(folderId: string) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

export type DriveCheck =
  | { ok: true; folderId: string; folderName: string }
  | { ok: false; step: "signin" | "folder" | "write"; message: string; needsSignIn?: boolean };

function googleError(err: unknown): { message: string; needsSignIn: boolean } {
  const e = err as { message?: string; response?: { data?: { error?: string | { message?: string }; error_description?: string } } };
  const data = e.response?.data;
  const code = typeof data?.error === "string" ? data.error : undefined;
  if (code === "invalid_grant" || code === "unauthorized_client" || code === "invalid_client") {
    return {
      needsSignIn: true,
      message:
        code === "invalid_client"
          ? "Google rejected the client ID or secret. Check them and sign in again."
          : "Google access expired or was removed. Sign in with Google again.",
    };
  }
  const msg = (typeof data?.error === "object" ? data.error?.message : undefined) ?? e.message ?? "Unknown Google error";
  return { needsSignIn: false, message: msg.slice(0, 500) };
}

/**
 * Finishes Drive setup and checks it still works: makes sure the backup folder
 * exists (creating it if it's missing or in the trash), then writes and deletes
 * a small test file. Marks setup complete the first time it passes.
 */
export async function verifyDrive(actor: Actor, guildId: number): Promise<DriveCheck> {
  const db = platformDb();
  const conn = await driveApi();
  if (!conn) return { ok: false, step: "signin", needsSignIn: true, message: "Sign in with Google to give the app access to Drive." };
  const { api } = conn;
  let state = conn.state;

  // 1. The folder. The app can only see files it created (drive.file scope), so it makes its own.
  let folderId = state.folderId;
  const folderName = state.folderName ?? DEFAULT_DRIVE_FOLDER;
  try {
    if (folderId) {
      try {
        const f = await api.files.get({ fileId: folderId, fields: "id,trashed" });
        if (f.data.trashed) folderId = undefined;
      } catch (err) {
        if ((err as { code?: number }).code === 404) folderId = undefined;
        else throw err;
      }
    }
    if (!folderId) {
      const created = await api.files.create({ requestBody: { name: folderName, mimeType: FOLDER_MIME }, fields: "id" });
      folderId = created.data.id ?? undefined;
      if (!folderId) throw new Error("Google did not return a folder id.");
      // Save it right away so a retry doesn't make a second folder.
      state = { ...state, folderId, folderName, verifiedAt: undefined };
      await setState(db, DRIVE_STATE_KEY, state);
    }
  } catch (err) {
    const g = googleError(err);
    return { ok: false, step: "folder", needsSignIn: g.needsSignIn, message: `Couldn't create the Drive folder: ${g.message}` };
  }

  // 2. A test write and delete.
  try {
    const old = await api.files.list({ q: `name = '${TEST_FILE}' and '${folderId}' in parents and trashed = false`, fields: "files(id)" });
    for (const f of old.data.files ?? []) if (f.id) await api.files.delete({ fileId: f.id }).catch(() => {});
    const test = await api.files.create({
      requestBody: { name: TEST_FILE, parents: [folderId] },
      media: { mimeType: "text/plain", body: Readable.from(["True North backup write test"]) },
      fields: "id",
    });
    if (test.data.id) await api.files.delete({ fileId: test.data.id });
  } catch (err) {
    const g = googleError(err);
    return { ok: false, step: "write", needsSignIn: g.needsSignIn, message: `The test write to Drive failed: ${g.message}` };
  }

  if (!state.verifiedAt) {
    state = { ...state, folderId, folderName, verifiedAt: new Date().toISOString() };
    await setState(db, DRIVE_STATE_KEY, state);
    await recordAudit(db, actor, {
      type: "admin",
      action: "backup.drive_verified",
      summary: `${actor.name} finished Google Drive backup setup (folder "${folderName}")`,
      guildId,
    });
  }
  return { ok: true, folderId, folderName };
}

export interface DriveBackupFile {
  id: string;
  name: string;
  size: number | null;
  createdTime: string | null;
}

/** Backup files in the Drive folder, newest first. */
export async function listDriveBackups(): Promise<DriveBackupFile[]> {
  const conn = await driveApi();
  if (!conn?.state.folderId) return [];
  const out: DriveBackupFile[] = [];
  let pageToken: string | undefined;
  do {
    const res = await conn.api.files.list({
      q: `'${conn.state.folderId}' in parents and trashed = false`,
      orderBy: "createdTime desc",
      fields: "nextPageToken, files(id,name,size,createdTime)",
      pageSize: 200,
      pageToken,
    });
    for (const f of res.data.files ?? []) {
      if (f.id && f.name && isValidBackupFilename(f.name)) {
        out.push({ id: f.id, name: f.name, size: f.size ? Number(f.size) : null, createdTime: f.createdTime ?? null });
      }
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken && out.length < 1000);
  return out;
}
