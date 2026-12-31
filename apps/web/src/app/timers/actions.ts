"use server";

import { endEarthquake, formatSpan, setMobTod, switchEarthquakeKill, startRole, stopRole, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireEvents, requireTimers } from "@/lib/viewer";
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

/** A role's Start button on the Schedule tab: same as /role start. */
export async function startRoleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const r = await scoped((db) => startRole(db, v.actor, v.guild, { role: Number(str(fd, "roleId")), mob: str(fd, "mob") ?? null }));
    return `You're signed in as ${r.role.name}${r.mob ? ` on ${r.mob.name}` : ""}.`;
  }, ["/schedule"]);
}

/** A role's Stop button on the Schedule tab: same as /role stop for yourself. */
export async function stopRoleAction(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const r = await scoped((db) => stopRole(db, v.actor, v.guild, null));
    return `Stopped ${r.roleName}${r.mobName ? ` on ${r.mobName}` : ""} after ${formatSpan(r.ms)}.`;
  }, ["/schedule"]);
}

/** Officers: switch a mob's last kill between an earthquake kill and a normal one. */
export async function quakeFixAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireTimers();
    const to = str(fd, "to") === "normal" ? "normal" : "earthquake";
    const r = await scoped((db) => switchEarthquakeKill(db, v.actor, v.guild, Number(str(fd, "mobId")), to));
    return to === "normal" ? `${r.mob.name}'s earthquake kill now counts as its time of death.` : `${r.mob.name}'s last kill is now an earthquake kill; its timer went back.`;
  }, ["/schedule"]);
}

/** Officers: end the earthquake early (drops the spawns nobody has called up). */
export async function endEarthquakeAction(_: ActionState, _fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireTimers();
    const r = await scoped((db) => endEarthquake(db, v.actor, v.guild));
    return `Earthquake ended: ${r.count} earthquake ${r.count === 1 ? "spawn" : "spawns"} dropped.`;
  }, ["/schedule"]);
}
