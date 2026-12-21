"use server";

import { saveMobTracking, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireDkpValues } from "@/lib/viewer";
import { scoped } from "@/lib/site";

/** A mob's Tracking DKP (per hour) from the Timers page; blank = 0. Same value as DKP Values > Mob Values. */
export async function saveTrackingValueAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const mobId = Number(str(fd, "mobId"));
    const raw = str(fd, "tracking") ?? "";
    const n = raw === "" ? null : Number(raw);
    if (n !== null && !Number.isInteger(n)) throw new UserError("Tracking DKP must be a whole number.");
    const r = await scoped((db) => saveMobTracking(db, v.actor, v.guild, mobId, n));
    return r.changed ? "Saved." : "No changes.";
  }, ["/timers", "/admin"]);
}
