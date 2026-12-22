"use server";

import { redirect } from "next/navigation";
import {
  addEventLoot,
  awardManual,
  checkpointLabel,
  getEvent,
  itemByUrl,
  pastedWikiLink,
  readWikiItem,
  removeEventLoot,
  recordKill,
  removeKill,
  reverseManual,
  bonusText,
  setCheckBonus,
  deleteEvent,
  deleteSeries,
  createEvent,
  officerUpdateSignup,
  parseZonedDateTime,
  viewerTimeZone,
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

/** Reads the form. Date and time are the person's local time, in the zone their browser sends as "tz". */
function readEvent(fd: FormData, guildTimezone: string): EventInput {
  const timezone = viewerTimeZone(str(fd, "tz"), guildTimezone);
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
    const v = await requireEventCreator();
    if (op === "delete") {
      const r = await scoped((db) => deleteEvent(db, v.actor, v.guild, id));
      redirect(`/schedule?deleted=${r.next ? "week" : "1"}`);
    }
    if (op === "delete-series") {
      await scoped((db) => deleteSeries(db, v.actor, v.guild, id));
      redirect("/schedule?deleted=series");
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

/** The attendance grid: someone adds themselves to one checkpoint, or takes themselves off it. */
export async function ownAttendanceAction(eventId: number, tickId: number, on: boolean): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    if (!Number.isInteger(eventId) || !Number.isInteger(tickId)) throw new UserError("Pick a checkpoint.");
    await scoped((db) => setTickAttendance(db, v.actor, v.guild, eventId, v.discordId, on ? [tickId] : [], [tickId]));
    return "Attendance saved.";
  }, ["/schedule"]);
}

/** Record a kill (op add, with an optional mob name) or take one back (op remove, with the kill's id). */
export async function killAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    if (str(fd, "op") === "remove") {
      await scoped((db) => removeKill(db, v.actor, v.guild, Number(str(fd, "tickId"))));
      return "Kill removed.";
    }
    const id = Number(str(fd, "eventId"));
    const r = await scoped(async (db) => {
      const ev = await getEvent(db, id);
      if (!ev) throw new UserError("Event not found.");
      return recordKill(db, v.actor, v.guild, ev, str(fd, "mob") || null);
    });
    return `${checkpointLabel(r.tick, r.mobName)} recorded. The bot reads who is in voice within a minute.`;
  }, ["/schedule"]);
}

export async function bonusAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const kind = str(fd, "kind");
    const value = Number(str(fd, "value") || NaN);
    if (kind !== "remove" && kind !== "flat" && kind !== "multiplier") throw new UserError("Pick a bonus type.");
    if (kind !== "remove" && !Number.isFinite(value)) throw new UserError("The bonus must be a number.");
    const r = await scoped((db) => setCheckBonus(db, v.actor, v.guild, Number(str(fd, "eventId")), str(fd, "check") ?? "", kind === "remove" ? null : { kind, value }));
    return r.bonus ? `${bonusText(r.bonus)} on ${r.label} saved. It applies when the event is archived.` : `Bonus removed from ${r.label}.`;
  }, ["/schedule"]);
}

export async function manualAwardAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const payout = str(fd, "payoutTypeId");
    const raw = str(fd, "amount");
    const amount = raw ? Number(raw) : null;
    if (raw && !Number.isInteger(amount)) throw new UserError("The amount must be a whole number.");
    const who = str(fd, "who") === "attendees" ? ("attendees" as const) : fd.getAll("memberId").map(String).filter(Boolean);
    const r = await scoped((db) =>
      awardManual(db, v.actor, v.guild, Number(str(fd, "eventId")), { payoutTypeId: payout ? Number(payout) : null, amount, memberIds: who, note: str(fd, "note") }),
    );
    return `Gave ${r.amount} (${r.label}) to ${r.count} ${r.count === 1 ? "person" : "people"}. It counts once the event is archived.`;
  }, ["/schedule"]);
}

export async function reverseManualAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    await scoped((db) => reverseManual(db, v.actor, v.guild, Number(str(fd, "ledgerId"))));
    return "Taken back.";
  }, ["/schedule"]);
}

/** Add an item that dropped and who won it. Any applicant or above. */
export async function addItemAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const raw = str(fd, "item") ?? "";
    const rawCost = str(fd, "cost");
    const cost = rawCost ? Number(rawCost) : null;
    // A new wiki link: read the page (name and stats) before the database work, which shouldn't wait on the wiki.
    const link = pastedWikiLink(raw);
    const wiki = link && !(await scoped((db) => itemByUrl(db, link))) ? await readWikiItem(link) : undefined;
    const r = await scoped((db) => addEventLoot(db, v.actor, v.guild, Number(str(fd, "eventId")), raw, str(fd, "character") ?? "", wiki, cost));
    const note = r.added ? " It's new to the item list." : r.known ? "" : " It isn't in the item list, so it was kept as typed.";
    const spent = r.loot.cost ? ` Cost: ${r.loot.cost}.` : r.costMissing ? " No cost was entered, so nothing was charged. If you bid on it, remove it and add it again with your winning bid." : "";
    return `${r.loot.name} added for ${r.loot.characterName}.${spent}${note}`;
  }, ["/schedule"]);
}

/** Take back an item added by mistake. */
export async function removeItemAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const r = await scoped((db) => removeEventLoot(db, v.actor, v.guild, Number(str(fd, "lootId"))));
    return `${r.loot.name} removed.`;
  }, ["/schedule"]);
}
