import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getViewer } from "@/lib/viewer";
import { DRIVE_SCOPE, oauthClient } from "@/lib/drive";

export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  const client = await oauthClient();
  if (!client) return new NextResponse("Enter the Google OAuth client on the Backups page first.", { status: 400 });
  const folder = new URL(req.url).searchParams.get("folder")?.trim() || "True North Guild Backups";
  const state = randomBytes(16).toString("hex");
  const jar = await cookies();
  jar.set("tn_drive_state", JSON.stringify({ state, folder }), { httpOnly: true, sameSite: "lax", maxAge: 600, path: "/" });
  const url = client.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: [DRIVE_SCOPE, "email"], state });
  return NextResponse.redirect(url);
}
