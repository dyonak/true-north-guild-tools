import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { google } from "googleapis";
import { loadConfig } from "@tn/config";
import { DRIVE_STATE_KEY, recordAudit, setState, type DriveState } from "@tn/core";
import { platformDb } from "@tn/db";
import { getViewer } from "@/lib/viewer";
import { oauthClient } from "@/lib/drive";

export async function GET(req: Request) {
  const base = loadConfig().web.url.replace(/\/$/, "");
  const back = (msg: string) => NextResponse.redirect(`${base}/admin/backups?drive=${encodeURIComponent(msg)}`);
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  const params = new URL(req.url).searchParams;
  const jar = await cookies();
  const saved = jar.get("tn_drive_state")?.value;
  jar.delete("tn_drive_state");
  const parsed = saved ? (JSON.parse(saved) as { state: string; folder: string }) : undefined;
  if (!parsed || parsed.state !== params.get("state")) return back("Google sign-in expired. Try again.");
  if (params.get("error")) return back(`Google said: ${params.get("error")}`);
  const code = params.get("code");
  if (!code) return back("No authorization code returned.");

  try {
    const client = await oauthClient();
    if (!client) return back("Enter the Google OAuth client first.");
    const { tokens } = await client.getToken(code);
    if (!tokens.refresh_token) return back("Google did not return a refresh token. Remove the app's access in your Google account and try again.");
    client.setCredentials(tokens);
    const drive = google.drive({ version: "v3", auth: client });
    const folder = await drive.files.create({
      requestBody: { name: parsed.folder, mimeType: "application/vnd.google-apps.folder" },
      fields: "id,name",
    });
    let email: string | undefined;
    try {
      const about = await drive.about.get({ fields: "user(emailAddress)" });
      email = about.data.user?.emailAddress ?? undefined;
    } catch {
      // optional
    }
    const state: DriveState = {
      refreshToken: tokens.refresh_token,
      folderId: folder.data.id ?? undefined,
      folderName: folder.data.name ?? parsed.folder,
      connectedBy: v.name,
      connectedAt: new Date().toISOString(),
      email,
    };
    const db = platformDb();
    await setState(db, DRIVE_STATE_KEY, state);
    await recordAudit(db, v.actor, {
      type: "admin",
      action: "backup.drive_connected",
      summary: `${v.name} connected Google Drive backups (folder "${state.folderName}")`,
      guildId: v.guild.id,
    });
    return back("Google Drive connected.");
  } catch (err) {
    console.error(err);
    return back("Connecting Google Drive failed. Check the server log.");
  }
}
