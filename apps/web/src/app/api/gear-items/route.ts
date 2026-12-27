import { NextResponse } from "next/server";
import { featureEnabled, isGearSlot, suggestGearItems } from "@tn/core";
import { scoped } from "@/lib/site";
import { getViewer } from "@/lib/viewer";

/** Items that fit a gear slot for a character's class and race, matching what's typed in the slot's picker. */
export async function GET(req: Request) {
  const v = await getViewer();
  if (!v?.access.isGuildMember || !featureEnabled(v.guild.settings, "gearSets", v.access)) return new NextResponse("Forbidden", { status: 403 });
  const p = new URL(req.url).searchParams;
  const character = Number(p.get("character"));
  const slot = p.get("slot") ?? "";
  if (!Number.isInteger(character) || character <= 0 || !isGearSlot(slot)) return NextResponse.json({ items: [] });
  const items = await scoped((db) => suggestGearItems(db, character, slot, (p.get("q") ?? "").slice(0, 100)));
  return NextResponse.json({ items });
}
