"use server";

import { redirect } from "next/navigation";
import {
  cancelEvent,
  closeEvent,
  createEvent,
  officerUpdateSignup,
  parseZonedDateTime,
  saveEventImage,
  setTickAttendance,
  stopRepeat,
  updateEvent,
  UserError,
  type EventInput,
} from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { readCap, readCustomRoles, readMinLevel, readReminder, readGroupOverrides, readMobId, readRoleSlots } from "@/lib/event-form";
import { scoped } from "@/lib/site";
import { requireEventCreator, requireEvents } from "@/lib/viewer";

function readEvent(fd: FormData, timezone: string): EventInput {
  const startAt = parseZonedDateTime(str(fd, "date") ?? "", str(fd, "time") ?? "", timezone);
  if (!startAt) throw new UserError("Pick a start date and time.");
  const typeId = str(fd, "typeId");
  return {
    typeId: typeId ? Number(typeId) : null,
    mobId: readMobId(fd),
    title: str(fd, "title") ?? "",
    description: str(fd, "description") ?? null,
    voiceChannelId: str(fd, "voiceChannelId") || null,
    roleSlots: readRoleSlots(fd),
    signupCap: readCap(fd),
    minLevel: readMinLevel(fd),
    reminderMinutes: readReminder(fd),
    customRoles: readCustomRoles(fd),
    groupOverrides: readGroupOverrides(fd),
    startAt,
    repeatWeekly: fd.get("repeatWeekly") === "on",
  };
}

/** The uploaded image: a new image id, null to remove it, or undefined to keep the current one. */
async function readImage(fd: FormData, actor: Parameters<typeof saveEventImage>[1]): Promise<number | null | undefined> {
  const file = fd.get("image");
  if (file instanceof File && file.size > 0) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return scoped((db) => saveEventImage(db, actor, { contentType: file.type, bytes }));
  }
  return fd.get("removeImage") === "on" ? null : undefined;
}

export async function createEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id: number | undefined;
  const result = await runAction(async () => {
    const v = await requireEventCreator();
    const input = readEvent(fd, v.guild.timezone);
    const imageId = (await readImage(fd, v.actor)) ?? null;
    const ev = await scoped((db) => createEvent(db, v.actor, v.guild, { ...input, imageId }));
    id = ev.id;
    return "Event created.";
  }, ["/schedule"]);
  if (id) redirect(`/schedule/${id}?created=1`);
  return result;
}

export async function updateEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEventCreator();
    const id = Number(str(fd, "id"));
    const input = readEvent(fd, v.guild.timezone);
    const imageId = await readImage(fd, v.actor);
    await scoped((db) => updateEvent(db, v.actor, v.guild, id, { ...input, imageId }, fd.get("applyToSeries") === "on"));
    return "Saved. The Discord panel updates within a minute.";
  }, ["/schedule"]);
}

export async function eventOpAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const id = Number(str(fd, "id"));
    const op = str(fd, "op");
    if (op === "close") {
      const v = await requireEvents();
      await scoped((db) => closeEvent(db, v.actor, v.guild, id));
      return "Event closed. Signups are stopped; attendance can still be fixed until it's archived.";
    }
    const v = await requireEventCreator();
    if (op === "cancel") {
      await scoped((db) => cancelEvent(db, v.actor, v.guild, id));
      return "Event cancelled. The bot removes its channel within a minute.";
    }
    if (op === "stop-repeat") {
      await scoped((db) => stopRepeat(db, v.actor, v.guild, id));
      return "This event won't repeat any more.";
    }
    throw new UserError("Unknown action.");
  }, ["/schedule"]);
}

export async function signupOfficerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const signupId = Number(str(fd, "signupId"));
    const op = str(fd, "op");
    const group = str(fd, "groupId");
    await scoped((db) =>
      officerUpdateSignup(db, v.actor, v.guild, signupId, op === "remove" ? { remove: true } : op === "place" ? { forced: true } : op === "unplace" ? { forced: false } : { groupId: group ? Number(group) : null }),
    );
    return "Saved.";
  }, ["/schedule"]);
}

export async function attendanceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const eventId = Number(str(fd, "eventId"));
    const memberId = str(fd, "memberId") ?? "";
    if (!/^\d{17,20}$/.test(memberId)) throw new UserError("Pick a member.");
    const ticks = fd.getAll("tick").map((t) => Number(t));
    const r = await scoped((db) => setTickAttendance(db, v.actor, v.guild, eventId, memberId, ticks));
    return r.added.length || r.removed.length ? "Attendance saved." : "No changes.";
  }, ["/schedule"]);
}
