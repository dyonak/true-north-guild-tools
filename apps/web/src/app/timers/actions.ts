"use server";

import { formatSpan, setMobTod, startTracking, stopTracking, UserError } from "@tn/core";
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

/** Start Tracking on the Schedule tab: same as /track start. */
export async function startTrackingAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireTimers();
    const r = await scoped((db) => startTracking(db, v.actor, v.guild, str(fd, "mob") ?? ""));
    return `You're tracking ${r.mob.name}.`;
  }, ["/schedule"]);
}

/** Stop Tracking on the Schedule tab: same as /track stop for yourself. */
export async function stopTrackingAction(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireTimers();
    const r = await scoped((db) => stopTracking(db, v.actor, v.guild, null));
    return `Stopped tracking ${r.mobName} after ${formatSpan(r.ms)}.`;
  }, ["/schedule"]);
}
