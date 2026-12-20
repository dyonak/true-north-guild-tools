"use server";

import { applyItemRescan, fetchWikiItem, getItem, itemRescanUrl, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { scoped } from "@/lib/site";
import { requireOfficer } from "@/lib/viewer";

/** Rescan (Guild Leaders and Guild Admins): read the item's wiki page again (stats, game link ID, droppers) after a game update. */
export async function rescanItemAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    if (!v.access.canManageSystem) throw new UserError("Only Guild Leaders and Guild Admins can rescan.");
    const item = await scoped((db) => getItem(db, Number(str(fd, "itemId"))));
    if (!item) throw new UserError("That item isn't on the item list.");
    let page;
    try {
      page = await fetchWikiItem(itemRescanUrl(item));
    } catch (err) {
      if (err instanceof UserError) throw err;
      const e = err as Error;
      throw new UserError(e?.name === "TimeoutError" || e?.name === "AbortError" ? "The wiki took too long to answer." : "Couldn't reach the wiki.");
    }
    const r = await scoped((db) => applyItemRescan(db, v.actor, item.id, page));
    return `Rescanned ${item.name}: ${r.stats} stat${r.stats === 1 ? "" : "s"}, ${r.droppers} dropper${r.droppers === 1 ? "" : "s"}${r.mobsAdded ? ` (${r.mobsAdded} new general mob${r.mobsAdded === 1 ? "" : "s"})` : ""}.`;
  }, ["/"]);
}
