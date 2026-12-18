import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getViewer } from "@/lib/viewer";
import { DRIVE_SCOPE, oauthClient } from "@/lib/drive";

/** Sends the browser to Google's sign-in and consent screen. */
export async function GET() {
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  const client = await oauthClient();
  if (!client) return new NextResponse("Configure Google Drive on the Backups page first.", { status: 400 });
  const state = randomBytes(16).toString("hex");
  const jar = await cookies();
  jar.set("tn_drive_state", state, { httpOnly: true, sameSite: "lax", maxAge: 600, path: "/" });
  const url = client.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: [DRIVE_SCOPE, "email"], state });
  return NextResponse.redirect(url);
}
