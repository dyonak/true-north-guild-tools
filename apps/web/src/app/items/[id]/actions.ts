"use server";

import { setItemGameLink } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { scoped } from "@/lib/site";
import { requireItems } from "@/lib/viewer";

/** An officer pastes an item's link from game chat (or clears it). */
export async function setGameLinkAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const viewer = await requireItems();
  const id = Number(str(fd, "itemId"));
  return runAction(async () => {
    const r = await scoped((db) => setItemGameLink(db, viewer.actor, id, str(fd, "link") ?? ""));
    if (!r.changed) return "No change.";
    return r.item.gameLinkId ? "In-game link saved." : "In-game link cleared.";
  }, [`/items/${id}`]);
}
