import { NextResponse } from "next/server";
import { featureEnabled, getEventImage, getEventImageThumb } from "@tn/core";
import { scoped } from "@/lib/site";
import { getViewer } from "@/lib/viewer";

/** An event's cover image, for guild members who can see events. ?thumb=1 gives the small one for the image library. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const v = await getViewer();
  if (!v?.access.isGuildMember || !featureEnabled(v.guild.settings, "events", v.access)) return new NextResponse("Forbidden", { status: 403 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return new NextResponse("Not found", { status: 404 });
  const thumb = new URL(req.url).searchParams.has("thumb");
  const image = await scoped((db) => (thumb ? getEventImageThumb(db, id) : getEventImage(db, id)));
  if (!image) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(image.bytes), {
    headers: { "Content-Type": image.contentType, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" },
  });
}
