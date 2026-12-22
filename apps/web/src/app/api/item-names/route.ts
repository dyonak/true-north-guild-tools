import { NextResponse } from "next/server";
import { featureEnabled, suggestItems } from "@tn/core";
import { scoped } from "@/lib/site";
import { getViewer } from "@/lib/viewer";

/** Item names matching what's typed in an event's Add item form. */
export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.access.isGuildMember || !featureEnabled(v.guild.settings, "events", v.access)) return new NextResponse("Forbidden", { status: 403 });
  const q = (new URL(req.url).searchParams.get("q") ?? "").slice(0, 100);
  const rows = await scoped((db) => suggestItems(db, q));
  return NextResponse.json({ names: rows.map((r) => r.name) });
}
