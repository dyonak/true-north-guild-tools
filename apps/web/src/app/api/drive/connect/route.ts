import { randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getViewer } from "@/lib/viewer";
import { DRIVE_SCOPE, driveConfigured, oauthClient } from "@/lib/drive";

export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.access.canManageSystem) return new NextResponse("Forbidden", { status: 403 });
  if (!driveConfigured()) return new NextResponse("Add google.clientId and google.clientSecret to config.yml first.", { status: 400 });
  const folder = new URL(req.url).searchParams.get("folder")?.trim() || "True North Guild Backups";
  const state = randomBytes(16).toString("hex");
  const jar = await cookies();
  jar.set("tn_drive_state", JSON.stringify({ state, folder }), { httpOnly: true, sameSite: "lax", maxAge: 600, path: "/" });
  const url = oauthClient().generateAuthUrl({ access_type: "offline", prompt: "consent", scope: [DRIVE_SCOPE, "email"], state });
  return NextResponse.redirect(url);
}
