import { NextResponse } from "next/server";
import { getItemIcon } from "@tn/core";
import { scoped } from "@/lib/site";
import { getViewer } from "@/lib/viewer";

/** An item's icon picture, for guild members. Icons never change, so browsers keep them. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const v = await getViewer();
  if (!v?.access.isGuildMember) return new NextResponse("Forbidden", { status: 403 });
  const icon = await scoped(async (db) => getItemIcon(db, (await params).id));
  if (!icon) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(icon.bytes), {
    headers: { "Content-Type": icon.contentType, "Cache-Control": "private, max-age=2592000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
