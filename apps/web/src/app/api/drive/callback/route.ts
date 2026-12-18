import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { google } from "googleapis";
import { loadConfig } from "@tn/config";
import { DRIVE_STATE_KEY, getState, recordAudit, setState, type DriveState } from "@tn/core";
import { platformDb } from "@tn/db";
import { getViewer } from "@/lib/viewer";
import { DEFAULT_DRIVE_FOLDER, oauthClient } from "@/lib/drive";

/**
 * Google sends the browser back here after sign-in. This only saves the access;
 * the Backups page then creates the folder and runs the test write.
 */
export async function GET(req: Request) {
  const base = loadConfig().web.url.replace(/\/$/, "");
  const back = (msg?: string) => NextResponse.redirect(`${base}/admin/backups${msg ? `?drive=${encodeURIComponent(msg)}` : ""}`);
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  const saved = jar.get("tn_drive_state")?.value;
  jar.delete("tn_drive_state");
  if (!saved || saved !== params.get("state")) return back("Google sign-in expired. Try again.");
  if (params.get("error")) return back(params.get("error") === "access_denied" ? "Google sign-in was cancelled." : `Google said: ${params.get("error")}`);
  const code = params.get("code");
  if (!code) return back("No authorization code returned.");

  try {
    const client = await oauthClient();
    if (!client) return back("Configure Google Drive first.");
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) return back("Google did not return a refresh token. Remove the app's access in your Google account and try again.");
    client.setCredentials(tokens);
    let email: string | undefined;
    try {
      const about = await google.drive({ version: "v3", auth: client }).about.get({ fields: "user(emailAddress)" });
      email = about.data.user?.emailAddress ?? undefined;
    } catch {
      // optional; a disabled Drive API shows up in the setup check instead
    }
    const db = platformDb();
    const prev = await getState<DriveState>(db, DRIVE_STATE_KEY);
    // Keep the folder from an earlier connection; setup re-checks it and makes a new one if it's gone.
    const state: DriveState = {
      refreshToken: tokens.refresh_token,
      folderId: prev?.folderId,
      folderName: prev?.folderName ?? DEFAULT_DRIVE_FOLDER,
      connectedBy: v.name,
      connectedAt: new Date().toISOString(),
      email,
    };
    await setState(db, DRIVE_STATE_KEY, state);
    await recordAudit(db, v.actor, {
      type: "admin",
      action: "backup.drive_connected",
      summary: `${v.name} signed in to Google Drive for backups${email ? ` as ${email}` : ""}`,
      guildId: v.guild.id,
    });
    return back();
  } catch (err) {
    console.error(err);
    return back("Signing in to Google failed. Check the client ID and secret, then try again.");
  }
}
