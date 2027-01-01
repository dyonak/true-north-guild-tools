"use server";

import { redirect } from "next/navigation";
import {
  addEventLoot,
  earlierSameLoot,
  adjustForEvent,
  deleteCheckpoint,
  checkpointLabel,
  getEvent,
  itemByUrl,
  pastedWikiLink,
  readWikiItem,
  removeEventLoot,
  recordKill,
  recordNoKill,
  setSingleOutcome,
  setSignup,
  removeSignup,
  removeKill,
  reverseManual,
  bonusText,
  setCheckBonus,
  deleteEvent,
  deleteSeries,
  createEvent,
  levelRangeText,
  officerUpdateSignup,
  parseZonedDateTime,
  viewerTimeZone,
  removeEventImage,
  saveEventImage,
  setRollingAttendance,
  setTickAttendance,
  stopRepeat,
  updateEvent,
  UserError,
  type EventInput,
} from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { readCap, readCustomRoles, readMaxLevel, readMinLevel, readReminder, readGroupOverrides, readMobId, readRoleSlots } from "@/lib/event-form";
import { scoped } from "@/lib/site";
import { requireEvents } from "@/lib/viewer";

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
    maxLevel: readMaxLevel(fd),
    reminderMinutes: readReminder(fd),
    customRoles: readCustomRoles(fd),
    groupOverrides: readGroupOverrides(fd),
    startAt,
    repeatWeekly: fd.get("repeatWeekly") === "on",
  };
}

/**
 * The form's image: a new upload (saved to the image library), the library
 * image picked, null for none, or undefined to keep the current one (the
 * image field isn't on the form of a no-DKP event).
 */
async function readImage(fd: FormData, actor: Parameters<typeof saveEventImage>[1]): Promise<number | null | undefined> {
  const file = fd.get("image");
  if (file instanceof File && file.size > 0) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    return scoped((db) => saveEventImage(db, actor, { contentType: file.type, bytes, name: file.name, thumb: str(fd, "imageThumb") }));
  }
  const picked = fd.get("imageId");
  if (typeof picked !== "string") return undefined;
  if (!picked) return null;
  const id = Number(picked);
  if (!Number.isInteger(id) || id <= 0) throw new UserError("Pick an image from the library.");
  return id;
}

/** Takes an image out of the library, from the event form's picker. */
export async function removeEventImageAction(imageId: number): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    await scoped((db) => removeEventImage(db, v.actor, Number(imageId)));
    return "Removed from the image library.";
  });
}

export async function createEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id: number | undefined;
  let overlapped = 0;
  const result = await runAction(async () => {
    const v = await requireEvents();
    const input = readEvent(fd, v.guild.timezone);
    const imageId = (await readImage(fd, v.actor)) ?? null;
    const ev = await scoped((db) => createEvent(db, v.actor, v.guild, { ...input, imageId }));
    id = ev.id;
    overlapped = ev.overlapped.length;
    return "Event created.";
  }, ["/schedule"]);
  if (id) redirect(`/schedule/${id}?created=1${overlapped ? `&overlapped=${overlapped}` : ""}`);
  return result;
}

export async function updateEventAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const id = Number(str(fd, "id"));
    const input = readEvent(fd, v.guild.timezone);
    const imageId = await readImage(fd, v.actor);
    const r = await scoped((db) => updateEvent(db, v.actor, v.guild, id, { ...input, imageId }, fd.get("applyToSeries") === "on"));
    const n = r.overlapped.length;
    return `Saved. The Discord panel updates within a minute.${n ? ` This raid now overlaps ${n === 1 ? `the no-DKP event ${r.overlapped[0]!.title}` : `${n} no-DKP events`}; the bot tells ${n === 1 ? "its creator" : "their creators"}.` : ""}`;
  }, ["/schedule"]);
}

export async function eventOpAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const id = Number(str(fd, "id"));
    const op = str(fd, "op");
    const v = await requireEvents();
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

export interface RsvpResult extends ActionState {
  /** Set when the character looks outside the event's levels; the signup still counts. */
  levelNote?: string;
}

/** Your own RSVP from the web: Going or Tentative with one of your characters, Not Going, or taking your signup off. */
export async function rsvpAction(eventId: number, answer: string, characterId: number | null): Promise<RsvpResult> {
  let levelNote: string | undefined;
  const result = await runAction(async () => {
    const v = await requireEvents();
    if (!Number.isInteger(eventId)) throw new UserError("Event not found.");
    if (answer === "remove") {
      await scoped((db) => removeSignup(db, v.actor, v.guild, eventId));
      return "Signup removed.";
    }
    if (answer !== "going" && answer !== "tentative" && answer !== "declined") throw new UserError("Pick Going, Tentative or Not Going.");
    const r = await scoped((db) => setSignup(db, v.actor, v.guild, eventId, answer, answer === "declined" ? null : Number.isInteger(characterId) ? characterId : null));
    const levels = levelRangeText(r);
    if (r.levelWarning && levels) {
      const who = r.characterName ?? "Your character";
      levelNote = `This event is for ${levels} and ${who} ${r.levelWarning === "missing" ? "has no level on the roster" : `is level ${r.characterLevel} on the roster`}. You're still signed up.`;
    }
    return "Saved.";
  }, ["/schedule"]);
  return { ...result, levelNote };
}

/** The attendance grid: puts someone on one checkpoint, or takes them off it. Members change themselves, officers anyone. */
export async function setAttendanceAction(eventId: number, memberId: string, tickId: number, on: boolean): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    if (!Number.isInteger(eventId) || !Number.isInteger(tickId)) throw new UserError("Pick a checkpoint.");
    if (typeof memberId !== "string" || !/^\d{17,20}$/.test(memberId)) throw new UserError("Pick a member.");
    await scoped(async (db) => {
      // A single award raid has one attendance list: on or off it, whichever voice read they were found at.
      const ev = await getEvent(db, eventId);
      if (ev?.singleAward) return setRollingAttendance(db, v.actor, v.guild, eventId, memberId, on);
      return setTickAttendance(db, v.actor, v.guild, eventId, memberId, on ? [tickId] : [], [tickId]);
    });
    return "Attendance saved.";
  }, ["/schedule"]);
}

/** Officers: delete a whole checkpoint. */
export async function deleteCheckpointAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const r = await scoped((db) => deleteCheckpoint(db, v.actor, v.guild, Number(str(fd, "tickId"))));
    return `${r.label} deleted.`;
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
    const op = str(fd, "op");
    if (op === "outcome" || op === "nokill") {
      return scoped(async (db) => {
        const ev = await getEvent(db, id);
        if (!ev) throw new UserError("Event not found.");
        if (op === "nokill") {
          const n = await recordNoKill(db, v.actor, v.guild, ev);
          return `${checkpointLabel(n.tick)} recorded. The bot reads who is in voice within a minute.`;
        }
        const o = await setSingleOutcome(db, v.actor, v.guild, ev, str(fd, "outcome") === "kill" ? "kill" : "no_kill");
        return o.changed ? `Marked ${o.word}.${o.read ? " The bot reads who is in voice within a minute." : ""}` : `Already marked ${o.word}.`;
      });
    }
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
    const r = await scoped((db) => setCheckBonus(db, v.actor, v.guild, Number(str(fd, "eventId")), str(fd, "check") ?? "", kind === "remove" ? null : { kind, value, why: str(fd, "why") ?? "" }));
    return r.bonus ? `${bonusText(r.bonus)} on ${r.label} saved. It applies when the event is archived.` : `Bonus removed from ${r.label}.`;
  }, ["/schedule"]);
}

/** Award individuals: the same as /dkp adjust for each person picked. */
export async function adjustAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    const amount = Number(str(fd, "amount") || NaN);
    if (!Number.isInteger(amount)) throw new UserError("The amount must be a whole number.");
    const r = await scoped((db) => adjustForEvent(db, v.actor, v.guild, Number(str(fd, "eventId")), fd.getAll("memberId").map(String).filter(Boolean), amount, str(fd, "why") ?? ""));
    return `Adjusted ${r.count} ${r.count === 1 ? "person" : "people"} by ${r.amount > 0 ? "+" : ""}${r.amount} for ${r.justification}.`;
  }, ["/schedule"]);
}

export async function reverseManualAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireEvents();
    await scoped((db) => reverseManual(db, v.actor, v.guild, Number(str(fd, "ledgerId"))));
    return "Award removed.";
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
    const r = await scoped((db) => addEventLoot(db, v.actor, v.guild, Number(str(fd, "eventId")), raw, str(fd, "character") ?? "", wiki, cost, { announce: true }));
    const note = r.added ? " It's new to the item list." : r.known ? "" : " It isn't in the item list, so it was kept as typed.";
    const spent = r.loot.cost ? ` Cost: ${r.loot.cost}.` : r.costMissing ? " No cost was entered, so nothing was charged. If you bid on it, remove it and add it again with your winning bid." : "";
    const earlier = await scoped((db) => earlierSameLoot(db, r.loot));
    const again = earlier ? ` Heads up: ${r.loot.name} is now recorded ${earlier === 1 ? "twice" : `${earlier + 1} times`} for ${r.loot.characterName} at this raid. If one is a mistake, use Remove on the extra one.` : "";
    return `${r.loot.name} added for ${r.loot.characterName}.${spent}${note}${again}`;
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
