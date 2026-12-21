"use server";

import { setMobTod, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireTimers } from "@/lib/viewer";
import { scoped } from "@/lib/site";

/** Edit timer: sets a mob's last time of death. `at` is an ISO time made in the browser from the viewer's local date and time. */
export async function setTodAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireTimers();
    const mobId = Number(str(fd, "mobId"));
    const raw = str(fd, "at");
    if (!raw) throw new UserError("Pick a date and time.");
    const r = await scoped((db) => setMobTod(db, v.actor, v.guild, mobId, new Date(raw)));
    return `Saved ${r.mob.name}'s time of death.`;
  }, ["/schedule"]);
}
