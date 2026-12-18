import { NextResponse } from "next/server";
import { getViewer } from "@/lib/viewer";
import { verifyDrive } from "@/lib/drive";

/** Runs the Drive setup checks (folder, test write). The Backups page polls this until it passes. */
export async function POST() {
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  try {
    return NextResponse.json(await verifyDrive(v.actor, v.guild.id));
  } catch (err) {
    console.error(err);
    return NextResponse.json({ ok: false, step: "write", message: "Checking Google Drive failed. The error was logged." });
  }
}
