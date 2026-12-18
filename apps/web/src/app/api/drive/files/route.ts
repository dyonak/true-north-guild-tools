import { NextResponse } from "next/server";
import { getViewer } from "@/lib/viewer";
import { listDriveBackups } from "@/lib/drive";

/** Backup files in the Google Drive folder, newest first, for "Restore from Drive". */
export async function GET() {
  const v = await getViewer();
  if (!v?.canManageBackups) return new NextResponse("Forbidden", { status: 403 });
  try {
    return NextResponse.json({ files: await listDriveBackups() });
  } catch (err) {
    console.error(err);
    return NextResponse.json({ error: "Couldn't list backups on Google Drive. The error was logged." }, { status: 502 });
  }
}
