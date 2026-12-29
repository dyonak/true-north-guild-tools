import { NextResponse } from "next/server";
import { getGuildLogo } from "@tn/core";
import { getGuild, scoped } from "@/lib/site";

/**
 * This site's guild logo (Settings > Branding). Open to everyone, like the
 * guild's name it replaces in the header. The address carries the logo's
 * version, so browsers can keep it until the next upload.
 */
export async function GET() {
  const guild = await getGuild();
  if (!guild) return new NextResponse("Not found", { status: 404 });
  const logo = await scoped((db) => getGuildLogo(db, guild.id));
  if (!logo) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(logo.bytes), {
    headers: { "Content-Type": logo.contentType, "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
  });
}
