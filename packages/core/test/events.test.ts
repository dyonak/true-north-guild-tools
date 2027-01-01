import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { auditLog, characters, classes, classGroups, eventLoot, eventSignups, events, eventTicks, eventTemplates, items, members, mobs, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import {
  settleEvent,
  allAttendance,
  memberActivity,
  saveEventType,
  channelName,
  archiveTime,
  wantsDiscordEvent,
  recordKill,
  setCheckBonus,
  loadTimerBoard,
  creatableEventTypes,
  levelRangeLabel,
  levelRangeText,
  listEventTypes,
  conflictingRaid,
  raidWindow,
  addZonedDays,
  inferTod,
  popMob,
  suggestMobs,
  changeEventType,
  mobWindow,
  upcomingList,
  recordTod,
  recordBatphone,
  addEventLoot,
  rosterMembers,
  rosterTrackingStart,
  missingCutoff,
  isMissing,
  lastSeenAt,
  pendingLootNotices,
  lootNoticeDone,
  lootLine,
  requireItemButtons,
  itemWins,
  customRolesOf,
  listEventLoot,
  noShowMemberIds,
  removeEventLoot,
  autoCloseEvent,
  canEditEvent,
  deleteEvent,
  deleteSeries,
  stopRepeat,
  projectedOccurrences,
  purgeDeletedEvent,
  createCharacter,
  createEvent,
  discordEventStep,
  getEvent,
  getEventImage,
  markDiscordEvent,
  saveEventImage,
  listEventImages,
  getEventImageThumb,
  removeEventImage,
  updateEvent,
  eventSynopsis,
  eventView,
  listClassGroups,
  nextEventStep,
  beganMessage,
  controlRaid,
  listTicks,
  claimInterestNudge,
  releaseInterestNudge,
  markSynopsisPosted,
  officerUpdateSignup,
  parseZonedDateTime,
  recordTick,
  hourlyRaidDisplayEnd,
  lastTimedChecks,
  setClassGroup,
  setSignup,
  removeSignup,
  memberSignups,
  setTickAttendance,
  startEvent,
  type EventInput,
} from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb, testSettings } from "./helpers";

const OFFICER = "300000000000000001";
const RECRUITER = "300000000000000002";
const A = "300000000000000003";
const B = "300000000000000004";
const C = "300000000000000005";
const ADMIN = "900000000000000002";

const TZ = "America/Chicago";
const guild = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone" } }), timezone: TZ };
const adminsOnly = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "admins" } }), timezone: TZ };

let db: Db;
const officer = actorFor(OFFICER, ["officer"], "Olive");
const recruiter = actorFor(RECRUITER, ["recruiter"], "Rae");
const a = actorFor(A, ["member"], "Ann");
const b = actorFor(B, ["member"], "Bo");
const c = actorFor(C, ["member"], "Cy");
const chars: Record<string, number> = {};

async function groupId(name: string) {
  return (await listClassGroups(db)).find((g) => g.name === name)!.id;
}

function input(over: Partial<EventInput> = {}): EventInput {
  return {
    typeId: null,
    title: "Sunday Raid",
    description: null,
    voiceChannelId: null,
    roleSlots: [],
    signupCap: null,
    groupOverrides: {},
    startAt: new Date(Date.now() + 3 * 3600_000),
    ...over,
  };
}

/** An event of a type recruiters may create (existing types and events with no type are for officers). */
let recruiterTypeId = 0;
function rInput(over: Partial<EventInput> = {}): EventInput {
  return input({ typeId: recruiterTypeId, ...over });
}

beforeEach(async () => {
  db = await setupDb();
  recruiterTypeId = (await saveEventType(db, officer, null, { name: "Recruiter Raid", createLevel: "recruiter" })).id;
  for (const [id, name] of [
    [OFFICER, "Olive"],
    [RECRUITER, "Rae"],
    [A, "Ann"],
    [B, "Bo"],
    [C, "Cy"],
  ] as const) {
    await db.insert(members).values({ discordId: id, displayName: name, username: name.toLowerCase(), roles: ["member"] });
  }
  chars.annCleric = (await createCharacter(db, a, { name: "Annclr", className: "Cleric" })).id;
  chars.annWar = (await createCharacter(db, a, { name: "Annwar", className: "Fighter" })).id;
  chars.boDruid = (await createCharacter(db, b, { name: "Bodru", className: "Druid" })).id;
  chars.cyWiz = (await createCharacter(db, c, { name: "Cywiz", className: "Wizard" })).id;
});
afterAll(teardownDb);

describe("class groups", () => {
  it("seeds Tank, Healer, Crowd Control, and DPS, with everything else in DPS", async () => {
    const groups = await listClassGroups(db);
    expect(groups.map((g) => g.name)).toEqual(["Tank", "Healer", "Crowd Control", "DPS"]);
    const ev = await createEvent(db, officer, guild, input());
    const r = await setSignup(db, c, guild, ev.id, "going", chars.cyWiz!);
    expect(r.groupName).toBe("DPS");
    const r2 = await setSignup(db, a, guild, ev.id, "going", chars.annWar!);
    expect(r2.groupName).toBe("Tank");
  });

  it("lets officers move classes and events override them", async () => {
    const healer = await groupId("Healer");
    const [wizard] = (await db.query.classes.findMany()).filter((x) => x.name === "Wizard");
    await setClassGroup(db, officer, wizard!.id, healer);
    const ev = await createEvent(db, officer, guild, input({ groupOverrides: { [String(wizard!.id)]: await groupId("Crowd Control") } }));
    expect((await setSignup(db, c, guild, ev.id, "going", chars.cyWiz!)).groupName).toBe("Crowd Control");
    await expect(setClassGroup(db, a, wizard!.id, null)).rejects.toThrow(/officers/);
  });
});

describe("events", () => {
  it("only lets officers and recruiters create, and respects the feature switch", async () => {
    await expect(createEvent(db, a, guild, input())).rejects.toThrow(/Only officers can create an event with no event type/);
    await expect(createEvent(db, recruiter, guild, input())).rejects.toThrow(/Only officers/);
    await expect(createEvent(db, a, guild, rInput())).rejects.toThrow(/can't create Recruiter Raid events/);
    expect((await createEvent(db, recruiter, guild, rInput())).id).toBeGreaterThan(0);
    await expect(createEvent(db, officer, adminsOnly, input())).rejects.toThrow(/aren't turned on/);
    const admin = actorFor(ADMIN, []);
    const ev = await createEvent(db, admin, adminsOnly, input());
    expect(ev.testMode).toBe(true);
  });

  it("lets under-level characters sign up but flags them, and checks the minimum level", async () => {
    await expect(createEvent(db, officer, guild, input({ minLevel: 39 }))).rejects.toThrow(/between 40 and 60/);
    const ev = await createEvent(db, officer, guild, input({ minLevel: 50 }));
    expect(ev.minLevel).toBe(50);
    await db.update(characters).set({ level: 45 }).where(eq(characters.id, chars.annCleric!));
    await db.update(characters).set({ level: 55 }).where(eq(characters.id, chars.boDruid!));
    const ann = await setSignup(db, a, guild, ev.id, "going", chars.annCleric!);
    expect(ann.status).toBe("going");
    expect(ann.levelWarning).toBe("low");
    expect(ann.characterLevel).toBe(45);
    expect((await setSignup(db, b, guild, ev.id, "going", chars.boDruid!)).levelWarning).toBeNull();
    // No level on the roster: also worth a check.
    expect((await setSignup(db, c, guild, ev.id, "tentative", chars.cyWiz!)).levelWarning).toBe("missing");
    expect((await setSignup(db, a, guild, ev.id, "declined", null)).levelWarning).toBeNull();
    // Clearing the minimum on edit.
    await updateEvent(db, officer, guild, ev.id, input({ minLevel: null }));
    expect((await getEvent(db, ev.id))!.minLevel).toBeNull();
    expect((await setSignup(db, a, guild, ev.id, "going", chars.annCleric!)).levelWarning).toBeNull();
  });

  it("fills role slots first come, first served, with a waitlist that moves up", async () => {
    const healer = await groupId("Healer");
    const ev = await createEvent(db, officer, guild, input({ roleSlots: [{ groupId: healer, required: 1, allowed: 1 }] }));
    expect((await setSignup(db, b, guild, ev.id, "going", chars.boDruid!)).waitlisted).toBe(false);
    const ann = await setSignup(db, a, guild, ev.id, "going", chars.annCleric!);
    expect(ann.waitlisted).toBe(true);
    // Bo drops: Ann moves up and is reported for a ping.
    const drop = await setSignup(db, b, guild, ev.id, "declined", null);
    expect(drop.promoted).toEqual([A]);
    // Tentative never takes a slot.
    await setSignup(db, b, guild, ev.id, "tentative", chars.boDruid!);
    const view = (await eventView(db, ev.id))!;
    expect(view.signups.find((s) => s.memberId === A)!.waitlisted).toBe(false);
    expect(view.signups.find((s) => s.memberId === B)!.status).toBe("tentative");
  });

  it("lets a member remove their own signup until the event starts, moving the waitlist up", async () => {
    const healer = await groupId("Healer");
    const ev = await createEvent(db, officer, guild, input({ roleSlots: [{ groupId: healer, required: 1, allowed: 1 }] }));
    await setSignup(db, b, guild, ev.id, "going", chars.boDruid!);
    await setSignup(db, a, guild, ev.id, "going", chars.annCleric!);
    expect(await memberSignups(db, A, [ev.id])).toEqual([{ eventId: ev.id, status: "going", waitlisted: true, characterName: "Annclr" }]);
    expect(await removeSignup(db, b, guild, ev.id)).toEqual({ removed: true, promoted: [A] });
    const view = (await eventView(db, ev.id))!;
    expect(view.signups.map((s) => s.memberId)).toEqual([A]);
    expect(view.signups[0]!.waitlisted).toBe(false);
    // Nothing to remove the second time; they can sign up again.
    expect(await removeSignup(db, b, guild, ev.id)).toEqual({ removed: false, promoted: [] });
    expect((await setSignup(db, b, guild, ev.id, "tentative", chars.boDruid!)).status).toBe("tentative");
    await db.update(events).set({ startAt: new Date(Date.now() - 60_000) }).where(eq(events.id, ev.id));
    await expect(removeSignup(db, b, guild, ev.id)).rejects.toThrow(/already started/);
  });

  it("applies the hard cap and lets officers place someone anyway", async () => {
    const ev = await createEvent(db, officer, guild, input({ signupCap: 1 }));
    await setSignup(db, a, guild, ev.id, "going", chars.annWar!);
    expect((await setSignup(db, c, guild, ev.id, "going", chars.cyWiz!)).waitlisted).toBe(true);
    const [cy] = await db.select().from(eventSignups).where(eq(eventSignups.memberId, C));
    await officerUpdateSignup(db, officer, guild, cy!.id, { forced: true });
    const view = (await eventView(db, ev.id))!;
    // Cy is placed; Ann is now over the cap of 1 and waits.
    expect(view.signups.find((s) => s.memberId === C)!.waitlisted).toBe(false);
    expect(view.signups.find((s) => s.memberId === A)!.waitlisted).toBe(true);
    await expect(officerUpdateSignup(db, a, guild, cy!.id, { remove: true })).rejects.toThrow(/officers/);
  });

  it("lets an event's creator change signups on their own event only", async () => {
    const mine = await createEvent(db, recruiter, guild, rInput());
    const officers = await createEvent(db, officer, guild, input());
    await setSignup(db, a, guild, mine.id, "going", chars.annWar!);
    await setSignup(db, a, guild, officers.id, "going", chars.annWar!);
    const [onMine] = await db.select().from(eventSignups).where(and(eq(eventSignups.memberId, A), eq(eventSignups.eventId, mine.id)));
    const [onOfficers] = await db.select().from(eventSignups).where(and(eq(eventSignups.memberId, A), eq(eventSignups.eventId, officers.id)));
    // The creator isn't an officer, but it's their event.
    await officerUpdateSignup(db, recruiter, guild, onMine!.id, { forced: true });
    expect((await eventView(db, mine.id))!.signups.find((s) => s.memberId === A)!.forced).toBe(true);
    // Not on someone else's event, and other members not at all.
    await expect(officerUpdateSignup(db, recruiter, guild, onOfficers!.id, { remove: true })).rejects.toThrow(/officers or the event's creator/);
    await expect(officerUpdateSignup(db, b, guild, onMine!.id, { remove: true })).rejects.toThrow(/officers or the event's creator/);
    await officerUpdateSignup(db, recruiter, guild, onMine!.id, { remove: true });
    expect((await eventView(db, mine.id))!.signups.some((s) => s.memberId === A)).toBe(false);
    await officerUpdateSignup(db, officer, guild, onOfficers!.id, { remove: true });
  });

  it("needs one of your own characters to sign up", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await expect(setSignup(db, a, guild, ev.id, "going", chars.boDruid!)).rejects.toThrow(/isn't one of your characters/);
    await expect(setSignup(db, a, guild, ev.id, "going", null)).rejects.toThrow(/Pick a character/);
  });

  it("finds each event's latest hourly check for the calendar, kills aside", async () => {
    const ev = await createEvent(db, officer, guild, input());
    const other = await createEvent(db, officer, guild, input());
    await startEvent(db, ev.id, TZ);
    expect((await lastTimedChecks(db, [ev.id, other.id])).size).toBe(0);
    await recordTick(db, ev.id, 0, [A], 1);
    const t1 = (await recordTick(db, ev.id, 1, [A], 1))!;
    // Later than the On time check just taken, whatever today's date is.
    const hourOne = new Date(Math.floor(Date.now() / 1000) * 1000 + 3_600_000);
    await db.update(eventTicks).set({ takenAt: hourOne }).where(eq(eventTicks.id, t1.tick.id));
    await db.insert(eventTicks).values({ guildId: t1.tick.guildId, eventId: ev.id, idx: 100, kind: "kill", takenAt: new Date(hourOne.getTime() + 150 * 60_000) });
    const last = await lastTimedChecks(db, [ev.id, other.id]);
    expect(last.get(ev.id)).toEqual(hourOne);
    expect(last.has(other.id)).toBe(false);
  });

  it("takes attendance checkpoints and lets members fix their own until archived", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await startEvent(db, ev.id, TZ);
    const t0 = (await recordTick(db, ev.id, 0, [A, "399999999999999999"], 2))!;
    expect(t0.recorded).toBe(1);
    expect(t0.unknown).toBe(1);
    expect(await recordTick(db, ev.id, 0, [A], 1)).toBeNull(); // already taken
    const t1 = (await recordTick(db, ev.id, 1, [], 0))!;
    await setTickAttendance(db, b, guild, ev.id, B, [t0.tick.id, t1.tick.id]);
    await setTickAttendance(db, a, guild, ev.id, A, []);
    await expect(setTickAttendance(db, b, guild, ev.id, A, [t0.tick.id])).rejects.toThrow(/officers/);
    await setTickAttendance(db, officer, guild, ev.id, C, [t1.tick.id]);
    const view = (await eventView(db, ev.id))!;
    expect(view.ticks[0]!.attendees.map((x) => x.name)).toEqual(["Bo"]);
    expect(view.ticks[1]!.attendees.map((x) => x.name)).toEqual(["Bo", "Cy"]);
    const text = eventSynopsis(view, TZ).join("\n");
    expect(text).toContain("On time");
    expect(text).toContain("Hour 1");
  });

  it("records a missed checkpoint with nobody in it, for members to fill in", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await startEvent(db, ev.id, TZ);
    const t0 = (await recordTick(db, ev.id, 0, [A, B], 2, true))!;
    expect(t0.recorded).toBe(0);
    expect(t0.tick.missed).toBe(true);
    expect(t0.tick.voiceCount).toBe(0);
    await setTickAttendance(db, a, guild, ev.id, A, [t0.tick.id]);
    const view = (await eventView(db, ev.id))!;
    expect(view.ticks[0]!.label).toBe("On time (missed)");
    expect(view.ticks[0]!.attendees.map((x) => x.memberId)).toEqual([A]);
  });

  it("sends the Interested DM once per person and event, even across restarts", async () => {
    const ev = await createEvent(db, officer, guild, input());
    expect(await claimInterestNudge(db, ev.id, A)).toBe(true);
    expect(await claimInterestNudge(db, ev.id, A)).toBe(false);
    expect(await claimInterestNudge(db, ev.id, "399999999999999999")).toBe(true); // not on the roster: still remembered
    await releaseInterestNudge(db, ev.id, A);
    expect(await claimInterestNudge(db, ev.id, A)).toBe(true);
  });

  it("remembers that the archive synopsis was posted", async () => {
    const ev = await createEvent(db, officer, guild, input());
    expect(ev.synopsisPostedAt).toBeNull();
    await markSynopsisPosted(db, ev.id);
    expect((await getEvent(db, ev.id))!.synopsisPostedAt).toBeInstanceOf(Date);
  });

  it("closes only on its own once live; signups stop at the start but attendance stays editable", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await autoCloseEvent(db, ev.id);
    expect((await getEvent(db, ev.id))!.status).toBe("scheduled");
    await startEvent(db, ev.id, TZ);
    await expect(setSignup(db, a, guild, ev.id, "going", chars.annWar!)).rejects.toThrow(/already started/);
    const t0 = (await recordTick(db, ev.id, 0, [], 0))!;
    await autoCloseEvent(db, ev.id);
    await expect(setSignup(db, a, guild, ev.id, "going", chars.annWar!)).rejects.toThrow(/already started/);
    await setTickAttendance(db, a, guild, ev.id, A, [t0.tick.id]);
  });

  it("lets officers and the creator pause, resume and end a running raid", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await expect(controlRaid(db, officer, guild, ev.id, "pause")).rejects.toThrow(/hasn't started/);
    await startEvent(db, ev.id, TZ);
    await recordTick(db, ev.id, 0, [A], 1);
    const min = (m: number) => new Date(ev.startAt.getTime() + m * 60_000);
    await expect(controlRaid(db, a, guild, ev.id, "pause", min(21))).rejects.toThrow(/officers or the event's creator/);
    await expect(controlRaid(db, officer, guild, ev.id, "resume", min(21))).rejects.toThrow(/isn't paused/);
    await controlRaid(db, recruiter, guild, ev.id, "pause", min(21));
    await expect(controlRaid(db, officer, guild, ev.id, "pause", min(22))).rejects.toThrow(/already paused/);
    const r = await controlRaid(db, officer, guild, ev.id, "resume", min(73));
    expect(r.next).toMatchObject({ idx: 1, at: min(112) });
    // A second pause adds to the first.
    await controlRaid(db, officer, guild, ev.id, "pause", min(80));
    expect((await controlRaid(db, officer, guild, ev.id, "resume", min(90))).next!.at).toEqual(min(122));
    await controlRaid(db, officer, guild, ev.id, "pause", min(95));
    const end = await controlRaid(db, officer, guild, ev.id, "end", min(100));
    expect(end.next).toBeNull();
    expect(end.event).toMatchObject({ status: "live", checksPausedAt: null, endedAt: min(100) });
    await expect(controlRaid(db, officer, guild, ev.id, "resume", min(101))).rejects.toThrow(/already ended/);
    // Items stay open until the close.
    expect((await addEventLoot(db, officer, guild, ev.id, "Shiny Thing", "Annclr")).loot.name).toBe("Shiny Thing");
  });

  it("takes one final check when a raid is ended over 30 minutes after the last one, not counting pauses", async () => {
    const endAfter = async (ticks: number, endMin: number, pause?: [number, number]) => {
      const ev = await createEvent(db, officer, guild, input());
      const min = (m: number) => new Date(ev.startAt.getTime() + m * 60_000);
      await startEvent(db, ev.id, TZ);
      for (let i = 0; i < ticks; i++) await recordTick(db, ev.id, i, [A], 1);
      if (pause) {
        await controlRaid(db, officer, guild, ev.id, "pause", min(pause[0]));
        if (pause[1] < endMin) await controlRaid(db, officer, guild, ev.id, "resume", min(pause[1]));
      }
      const r = await controlRaid(db, officer, guild, ev.id, "end", min(endMin));
      expect((await listTicks(db, ev.id)).filter((t) => t.voicePending).map((t) => t.idx)).toEqual(r.final ? [r.final.idx] : []);
      return r.final?.label ?? null;
    };
    expect(await endAfter(3, 151)).toBe("Hour 3"); // 31 minutes after Hour 2
    expect(await endAfter(3, 150)).toBeNull(); // exactly 30
    expect(await endAfter(1, 31)).toBe("Hour 1"); // after On time
    expect(await endAfter(3, 170, [130, 160])).toBeNull(); // 50 minutes, 30 of them paused
    expect(await endAfter(3, 181, [130, 160])).toBe("Hour 3"); // 61 minutes, 30 paused
    expect(await endAfter(3, 240, [130, 999])).toBeNull(); // ended while paused, 10 minutes in
    expect(await endAfter(13, 760)).toBeNull(); // Hour 12 was the last
  });

  it("takes no final check on a batphone's single-target raid, unless it was retyped", async () => {
    await db.insert(mobs).values({ name: "Lord Ga'Duuz" });
    for (const retype of [false, true]) {
      // A second batphone for the same mob within 30 seconds is ignored, so let that time pass.
      await db.update(mobs).set({ batphoneAt: null });
      const ev = (await popMob(db, officer, guild, "Lord Ga'Duuz", true)).event!;
      await startEvent(db, ev.id, TZ);
      await recordTick(db, ev.id, 0, [A], 1);
      if (retype) await db.update(events).set({ templateId: null, singleAward: false }).where(eq(events.id, ev.id));
      const r = await controlRaid(db, officer, guild, ev.id, "end", new Date(ev.startAt.getTime() + 45 * 60_000));
      expect(r.final?.label ?? null).toBe(retype ? "Hour 1" : null);
    }
  });

  it("lists members for the roster with their latest item, leaving out test events", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await startEvent(db, ev.id, TZ);
    await addEventLoot(db, officer, guild, ev.id, "Old Thing", "Annclr");
    await addEventLoot(db, officer, guild, ev.id, "Shiny Thing", "Annclr");
    const list = await rosterMembers(db);
    const ann = list.find((m) => m.discordId === A)!;
    expect([ann.lastPurchase?.name, ann.lastPurchase?.cost]).toEqual(["Shiny Thing", null]);
    expect(list.filter((m) => m.discordId !== A).every((m) => m.lastPurchase === null)).toBe(true);
    expect(list.map((m) => m.displayName)).toEqual([...list.map((m) => m.displayName)].sort((x, y) => x.toLowerCase().localeCompare(y.toLowerCase())));
    await db.update(events).set({ testMode: true }).where(eq(events.id, ev.id));
    expect((await rosterMembers(db)).find((m) => m.discordId === A)!.lastPurchase).toBeNull();
  });

  it("reports each member's last attendance check and character count, and who has gone missing", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await startEvent(db, ev.id, TZ);
    await recordTick(db, ev.id, 0, [A], 1);
    const ann = (await rosterMembers(db)).find((m) => m.discordId === A)!;
    expect(ann.lastAttendanceAt).toBeInstanceOf(Date);
    expect(ann.characterCount).toBeGreaterThan(0);
    await db.update(events).set({ testMode: true }).where(eq(events.id, ev.id));
    expect((await rosterMembers(db)).find((m) => m.discordId === A)!.lastAttendanceAt).toBeNull();
    expect(await rosterTrackingStart(db)).toBeInstanceOf(Date);

    const now = new Date("2027-08-31T12:00:00Z");
    expect(missingCutoff(now).toISOString()).toBe("2027-02-28T12:00:00.000Z");
    const old = new Date("2027-01-15T00:00:00Z");
    const fresh = new Date("2027-06-01T00:00:00Z");
    // Either a message or an attendance check counts as seen.
    expect(isMissing({ lastMessageAt: old, lastAttendanceAt: null, trackedSince: old }, now)).toBe(true);
    expect(isMissing({ lastMessageAt: old, lastAttendanceAt: fresh, trackedSince: old }, now)).toBe(false);
    expect(isMissing({ lastMessageAt: fresh, lastAttendanceAt: old, trackedSince: old }, now)).toBe(false);
    // Never seen: only once the bot has tracked them for the whole period.
    expect(isMissing({ lastMessageAt: null, lastAttendanceAt: null, trackedSince: fresh }, now)).toBe(false);
    expect(isMissing({ lastMessageAt: null, lastAttendanceAt: null, trackedSince: old }, now)).toBe(true);
    expect(lastSeenAt({ lastMessageAt: old, lastAttendanceAt: fresh })).toBe(fresh);
  });

  it("deletes an event before or after it starts, but not once archived", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await setSignup(db, a, guild, ev.id, "going", chars.annWar!);
    await startEvent(db, ev.id, TZ);
    const t0 = (await recordTick(db, ev.id, 0, [A], 1))!;
    await addEventLoot(db, officer, guild, ev.id, "Shiny Thing", "Annclr");
    await deleteEvent(db, recruiter, guild, ev.id);
    expect((await getEvent(db, ev.id))!.status).toBe("cancelled");
    // Signups, attendance and items are gone right away.
    expect(await db.select().from(eventSignups).where(eq(eventSignups.eventId, ev.id))).toEqual([]);
    expect(await db.select().from(eventTicks).where(eq(eventTicks.id, t0.tick.id))).toEqual([]);
    expect(await db.select().from(eventLoot).where(eq(eventLoot.eventId, ev.id))).toEqual([]);
    await expect(deleteEvent(db, officer, guild, ev.id)).rejects.toThrow(/over/);
    // Once the bot has cleared Discord, the row goes too.
    await purgeDeletedEvent(db, ev.id);
    expect(await getEvent(db, ev.id)).toBeUndefined();
  });

  it("lets officers and the event's creator edit it, and nobody else", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    const otherRecruiter = actorFor("300000000000000009", ["recruiter"], "Rex");
    expect(canEditEvent(officer.access, OFFICER, ev)).toBe(true);
    expect(canEditEvent(recruiter.access, RECRUITER, ev)).toBe(true);
    expect(canEditEvent(otherRecruiter.access, otherRecruiter.discordId, ev)).toBe(false);
    expect(canEditEvent(a.access, A, ev)).toBe(false);
    expect(canEditEvent(actorFor(ADMIN, []).access, ADMIN, ev)).toBe(true);
    await expect(updateEvent(db, otherRecruiter, guild, ev.id, input({ title: "Hijack" }))).rejects.toThrow(/officers or the event's creator/);
    await expect(deleteEvent(db, otherRecruiter, guild, ev.id)).rejects.toThrow(/officers or the event's creator/);
    await updateEvent(db, recruiter, guild, ev.id, rInput({ title: "Renamed" }));
    expect((await getEvent(db, ev.id))!.title).toBe("Renamed");
    await updateEvent(db, officer, guild, ev.id, input({ title: "Officer edit" }));
    expect((await getEvent(db, ev.id))!.title).toBe("Officer edit");
  });

  it("opens the Add Item and Delete Item buttons only while items can be recorded", async () => {
    const ev = await createEvent(db, officer, guild, input());
    // Items can't be recorded before the raid starts.
    expect(() => requireItemButtons(guild, a, ev, "add")).toThrow(/once the event has started/);
    await startEvent(db, ev.id, TZ);
    const live = (await getEvent(db, ev.id))!;
    requireItemButtons(guild, a, live, "add");
    expect(() => requireItemButtons(guild, actorFor("300000000000000099", [], "Guest"), live, "add")).toThrow(/applicants and members/);
  });

  it("queues items added on the site for the bot to announce, and only those", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await startEvent(db, ev.id, TZ);
    // Added in Discord: the reply there already says so.
    await addEventLoot(db, a, guild, ev.id, "Mirage", "Annclr");
    expect(await pendingLootNotices(db)).toEqual([]);
    const site = await addEventLoot(db, a, guild, ev.id, "Robe of Shifting Sand", "Bodru", undefined, null, { announce: true });
    const [row] = await pendingLootNotices(db);
    expect(row).toMatchObject({ title: "Sunday Raid", addedByName: "Ann", loot: { id: site.loot.id, name: "Robe of Shifting Sand", characterName: "Bodru" } });
    expect(lootLine({ ...row!.loot, cost: 25 }, row!.title)).toBe(`💰 **Robe of Shifting Sand** went to **Bodru** <@${B}> at Sunday Raid. Cost: **25**.`);
    expect(lootLine({ ...row!.loot, url: "https://w.example/Robe" }, row!.title)).toBe(`💰 [Robe of Shifting Sand](<https://w.example/Robe>) went to **Bodru** <@${B}> at Sunday Raid.`);
    await lootNoticeDone(db, site.loot.id);
    expect(await pendingLootNotices(db)).toEqual([]);
  });

  it("lets applicants and up add items, and take back only their own", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await startEvent(db, ev.id, TZ);
    const applicant = actorFor(C, ["applicant"], "Cy");
    const mine = await addEventLoot(db, applicant, guild, ev.id, "Shiny Thing", "Annclr");
    expect(mine.loot).toMatchObject({ name: "Shiny Thing", addedBy: C });
    const other = await addEventLoot(db, a, guild, ev.id, "Other Thing", "Bodru");
    await expect(removeEventLoot(db, applicant, guild, other.loot.id)).rejects.toThrow(/whoever added the item/);
    await removeEventLoot(db, applicant, guild, mine.loot.id);
    await removeEventLoot(db, officer, guild, other.loot.id);
    const withPoints = { ...guild, settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" } }) };
    // Anyone who can add items can price one for any winner (Dustin, 2026-12-29): the cost is charged to the winner.
    const forAnn = await addEventLoot(db, b, withPoints, ev.id, "Shiny Thing", "Annclr", undefined, 7);
    expect(forAnn.loot).toMatchObject({ cost: 7, memberId: A, addedBy: B });
    expect((await addEventLoot(db, actorFor(C, ["applicant"], "Cy"), withPoints, ev.id, "Shiny Thing", "Bodru", undefined, 3)).loot).toMatchObject({ cost: 3, memberId: B });
    const own = await addEventLoot(db, a, withPoints, ev.id, "Shiny Thing", "Annclr", undefined, 5);
    expect([own.loot.cost, own.costMissing]).toEqual([5, false]);
    // With DKP open to everyone a cost is required, at least 1, whoever adds the item.
    await expect(addEventLoot(db, a, withPoints, ev.id, "Shiny Thing", "Annclr")).rejects.toThrow(/needs its cost/);
    await expect(addEventLoot(db, a, withPoints, ev.id, "Shiny Thing", "Annclr", undefined, 0)).rejects.toThrow(/from 1 to/);
    await expect(addEventLoot(db, b, withPoints, ev.id, "Shiny Thing", "Annclr")).rejects.toThrow(/needs its cost/);
    expect((await addEventLoot(db, officer, withPoints, ev.id, "Shiny Thing", "Annclr", undefined, 5)).loot.cost).toBe(5);
    // Test events stay with the people who can edit them.
    const test = await createEvent(db, actorFor(ADMIN, []), adminsOnly, input());
    await startEvent(db, test.id, TZ);
    await expect(addEventLoot(db, a, guild, test.id, "Shiny Thing", "Annclr")).rejects.toThrow(/record loot/);
  });

  it("records items with the winner while active; once closed only officers change them, until the archive", async () => {
    const ev = await createEvent(db, recruiter, guild, rInput());
    await db.insert(items).values({ name: "Robe of Shifting Sand", wikiUrl: "https://monstersandmemories.wiki/items/robe-of-shifting-sand" });
    await expect(addEventLoot(db, recruiter, guild, ev.id, "Robe of Shifting Sand", "Annclr")).rejects.toThrow(/once the event has started/);
    await startEvent(db, ev.id, TZ);
    await expect(addEventLoot(db, actorFor("300000000000000009", []), guild, ev.id, "Robe of Shifting Sand", "Annclr")).rejects.toThrow(/applicants and members/);
    await expect(addEventLoot(db, recruiter, guild, ev.id, "Robe of Shifting Sand", "Nobody")).rejects.toThrow(/no character called Nobody/);
    const known = await addEventLoot(db, recruiter, guild, ev.id, "robe of shifting sand", "annclr");
    expect(known.loot).toMatchObject({ name: "Robe of Shifting Sand", characterName: "Annclr", memberId: A, url: "https://monstersandmemories.wiki/items/robe-of-shifting-sand" });
    const byLink = await addEventLoot(db, officer, guild, ev.id, "https://monstersandmemories.wiki/items/robe-of-shifting-sand/", "Bodru");
    expect(byLink.loot.itemId).toBe(known.loot.itemId);
    // A new wiki link becomes an item, named from the page.
    const fresh = await addEventLoot(db, officer, guild, ev.id, "https://monstersandmemories.wiki/items/dusty-dragon-scale", "Cywiz", { name: "Dusty Dragon Scale", info: { slot: "Primary", flags: ["MAGIC"], stats: [], usableClasses: [] } });
    expect(fresh.added).toBe(true);
    const [scale] = await db.select().from(items).where(eq(items.name, "Dusty Dragon Scale"));
    expect(scale).toMatchObject({ slot: "Primary", flags: ["MAGIC"] });
    const typed = await addEventLoot(db, officer, guild, ev.id, "Mystery  Gem", "Cywiz");
    expect(typed.loot).toMatchObject({ itemId: null, name: "Mystery Gem" });
    await removeEventLoot(db, officer, guild, typed.loot.id);
    // The item's page lists its winners, newest first; other guilds and test events don't show.
    const robe = known.loot.itemId!;
    expect((await itemWins(db, robe)).map((w) => [w.characterName, w.memberId, w.eventTitle])).toEqual([
      ["Bodru", B, ev.title],
      ["Annclr", A, ev.title],
    ]);
    expect(await itemWins(await guildDb(2), robe)).toEqual([]);
    await db.update(events).set({ testMode: true }).where(eq(events.id, ev.id));
    expect(await itemWins(db, robe)).toEqual([]);
    await db.update(events).set({ testMode: false }).where(eq(events.id, ev.id));
    expect((await listEventLoot(db, ev.id)).map((l) => l.name)).toEqual(["Robe of Shifting Sand", "Robe of Shifting Sand", "Dusty Dragon Scale"]);
    expect((await eventView(db, ev.id))!.loot).toHaveLength(3);
    await autoCloseEvent(db, ev.id);
    expect((await getEvent(db, ev.id))!.status).toBe("closed");
    // Closed: locked for everyone but officers, who can still fix the items until the archive.
    await expect(addEventLoot(db, recruiter, guild, ev.id, "Mystery Gem", "Cywiz")).rejects.toThrow(/loot is locked/);
    await expect(removeEventLoot(db, recruiter, guild, known.loot.id)).rejects.toThrow(/loot is locked/);
    const late = await addEventLoot(db, officer, guild, ev.id, "Mystery Gem", "Cywiz");
    expect(late.todSet).toBeNull();
    await removeEventLoot(db, officer, guild, late.loot.id);
    expect((await listEventLoot(db, ev.id)).map((l) => l.name)).toEqual(["Robe of Shifting Sand", "Robe of Shifting Sand", "Dusty Dragon Scale"]);
    await db.update(events).set({ status: "archived" }).where(eq(events.id, ev.id));
    await expect(addEventLoot(db, officer, guild, ev.id, "Mystery Gem", "Cywiz")).rejects.toThrow(/archived/);
    await expect(removeEventLoot(db, officer, guild, known.loot.id)).rejects.toThrow(/archived/);
    await db.update(events).set({ status: "closed" }).where(eq(events.id, ev.id));
    expect(eventSynopsis((await eventView(db, ev.id))!, TZ).join("\n")).toContain("Robe of Shifting Sand](<https://monstersandmemories.wiki/items/robe-of-shifting-sand>) → Annclr");
  });

  it("finds people who said Going but aren't on any attendance checkpoint", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await setSignup(db, a, guild, ev.id, "going", chars.annWar!);
    await setSignup(db, b, guild, ev.id, "going", chars.boDruid!);
    await setSignup(db, c, guild, ev.id, "tentative", chars.cyWiz!);
    await startEvent(db, ev.id, TZ);
    await recordTick(db, ev.id, 0, [A], 1);
    expect(await noShowMemberIds(db, ev.id)).toEqual([B]);
  });

  it("keeps a custom role on its event only, fills it by class, and lets it be renamed and removed", async () => {
    const druid = (await db.select().from(classes).where(eq(classes.name, "Druid")))[0]!.id;
    const ev = await createEvent(db, officer, guild, input({ customRoles: [{ name: "Pullers", classIds: [druid], required: 1, allowed: 2 }] }));
    const groups = await listClassGroups(db, { eventId: ev.id });
    const pullers = groups.find((g) => g.name === "Pullers")!;
    expect(pullers.eventId).toBe(ev.id);
    expect((await listClassGroups(db)).some((g) => g.name === "Pullers")).toBe(false);
    expect(customRolesOf((await getEvent(db, ev.id))!, groups)).toEqual([{ id: pullers.id, name: "Pullers", classIds: [druid], required: 1, allowed: 2 }]);
    await setSignup(db, b, guild, ev.id, "going", chars.boDruid!);
    let view = (await eventView(db, ev.id))!;
    expect(view.signups.find((s) => s.memberId === B)!.groupId).toBe(pullers.id);
    // Another event can use the same name.
    await createEvent(db, officer, guild, input({ customRoles: [{ name: "Pullers", classIds: [druid], required: 0, allowed: null }] }));
    // A taxonomy name is taken.
    await expect(createEvent(db, officer, guild, input({ customRoles: [{ name: "healer", classIds: [druid], required: 0, allowed: null }] }))).rejects.toThrow(/already a role called healer/);
    // Rename keeps the role and its signups.
    await updateEvent(db, officer, guild, ev.id, input({ customRoles: [{ id: pullers.id, name: "Pull team", classIds: [druid], required: 1, allowed: 2 }] }));
    view = (await eventView(db, ev.id))!;
    expect(view.groups.find((g) => g.id === pullers.id)!.name).toBe("Pull team");
    expect(view.signups.find((s) => s.memberId === B)!.groupId).toBe(pullers.id);
    // Saving without the custom roles section keeps them.
    await updateEvent(db, officer, guild, ev.id, input({ title: "Still here" }));
    expect((await listClassGroups(db, { eventId: ev.id })).some((g) => g.id === pullers.id)).toBe(true);
    // Removing it sends Bo back to the druid's usual role.
    await updateEvent(db, officer, guild, ev.id, input({ customRoles: [] }));
    view = (await eventView(db, ev.id))!;
    expect(view.groups.some((g) => g.id === pullers.id)).toBe(false);
    expect(view.signups.find((s) => s.memberId === B)!.groupId).toBe(await groupId("Healer"));
  });

  it("pops a mob: the batphone opens one Single Raid Event, and the time of death comes from /tod, the first item, or the close", async () => {
    const [mob] = await db.insert(mobs).values({ name: "Lord Ga'Duuz", respawnMinutes: 1440, varianceMinutes: 120 }).returning();
    await db.insert(mobs).values({ name: "No Timer" });
    await expect(recordTod(db, b, guild, "No Timer")).rejects.toThrow(/no respawn time/);
    expect((await suggestMobs(db, "", 25, { timed: true })).map((m) => m.name)).toEqual(["Lord Ga'Duuz"]);
    await expect(popMob(db, a, guild, "Nobody Here", true)).rejects.toThrow(/no mob called/);
    const quiet = await popMob(db, a, guild, "lord ga'duuz", false);
    expect(quiet.event).toBeNull();
    expect((await db.select().from(mobs).where(eq(mobs.id, mob!.id)))[0]!.isUp).toBe(true);
    const pop = await popMob(db, a, guild, "Lord Ga'Duuz", true);
    expect(pop.event).toMatchObject({ title: "Lord Ga'Duuz", mobId: mob!.id, batphone: true, createdBy: A, reminderMinutes: 0 });
    const [type] = await db.select().from(eventTemplates).where(eq(eventTemplates.id, pop.event!.templateId!));
    expect(type!.name).toBe("Single Raid Event");
    const again = await popMob(db, b, guild, "Lord Ga'Duuz", true);
    expect(again.existing).toBe(true);
    expect(again.event!.id).toBe(pop.event!.id);
    // Test mode while events are only for Guild Admins.
    expect((await popMob(db, actorFor(ADMIN, []), adminsOnly, "Lord Ga'Duuz", false)).testMode).toBe(true);

    await startEvent(db, pop.event!.id, TZ);
    // The first item sets the time of death when nobody entered one.
    const first = await addEventLoot(db, a, guild, pop.event!.id, "Shiny Thing", "Annclr");
    expect(first.todSet).toBeInstanceOf(Date);
    let ev = (await getEvent(db, pop.event!.id))!;
    expect(ev.todSource).toBe("item");
    expect((await addEventLoot(db, officer, guild, pop.event!.id, "Other Thing", "Annclr")).todSet).toBeNull();
    // /tod replaces an inferred time.
    const tod = await recordTod(db, b, guild, "Lord Ga'Duuz", 5);
    expect(tod.event!.id).toBe(ev.id);
    ev = (await getEvent(db, ev.id))!;
    expect(ev.todSource).toBe("tod");
    expect(Math.abs(ev.todAt!.getTime() - (Date.now() - 5 * 60_000))).toBeLessThan(5000);
    const [m] = await db.select().from(mobs).where(eq(mobs.id, mob!.id));
    expect(m!.lastDeathBy).toBe(B);
    expect(m!.isUp).toBe(false);
    await expect(recordTod(db, b, guild, "Lord Ga'Duuz", 14 * 1440 + 1)).rejects.toThrow(/at most 14 days/);
    // More than a day back is fine (multi-day respawns).
    expect((await recordTod(db, b, guild, "Lord Ga'Duuz", 3 * 1440)).at.getTime()).toBeLessThan(Date.now() - 3 * 86_400_000 + 60_000);
    // Already set: the close doesn't change it.
    expect(await inferTod(db, ev, "close")).toBeNull();
    await expect(recordBatphone(db, b, guild, "   ")).rejects.toThrow(/Write the message/);
    expect(await recordBatphone(db, b, guild, " Train in 10 ")).toBe("Train in 10");
    // The jokerphone is the same message with its own audit entry.
    expect(await recordBatphone(db, b, guild, " Group for Night Harbor ", "jokerphone")).toBe("Group for Night Harbor");
    const sent = await db.select().from(auditLog).where(inArray(auditLog.action, ["batphone.sent", "jokerphone.sent"]));
    expect(sent.map((r) => r.summary)).toEqual(expect.arrayContaining([expect.stringMatching(/sent a batphone: Train in 10$/), expect.stringMatching(/sent a jokerphone: Group for Night Harbor$/)]));
  });

  it("retypes a batphone raid from its thread, for officers and whoever sent it", async () => {
    await db.insert(mobs).values({ name: "Vyzzar" });
    await db.insert(eventTemplates).values([{ name: "Hourly Raid", description: "Long raid", mobSpecific: true }, { name: "Dungeon Crawl", description: "x", requiresMob: true }]);
    const pop = await popMob(db, a, guild, "Vyzzar", true);
    await expect(changeEventType(db, b, guild, pop.event!, "Hourly Raid")).rejects.toThrow(/officers or the event's creator/);
    await expect(changeEventType(db, a, guild, pop.event!, "Nope")).rejects.toThrow(/no event type called/);
    await expect(changeEventType(db, a, guild, pop.event!, "single raid event")).rejects.toThrow(/already/);
    const r = await changeEventType(db, a, guild, pop.event!, "hourly raid");
    expect(r).toMatchObject({ type: { name: "Hourly Raid" }, from: "Single Raid Event" });
    const ev = (await getEvent(db, pop.event!.id))!;
    expect(ev.templateId).toBe(r.type.id);
    expect(ev.panelDirtyAt).toBeInstanceOf(Date);
    // A type that needs a mob can't go on an event without one.
    const plain = await createEvent(db, officer, guild, input());
    await expect(changeEventType(db, officer, guild, plain, "Dungeon Crawl")).rejects.toThrow(/need a mob/);
  });

  it("lists the next 24 hours: running and upcoming events, and mob spawn windows", async () => {
    const now = new Date();
    const h = (n: number) => new Date(now.getTime() + n * 3_600_000);
    expect(mobWindow({ respawnMinutes: null, varianceMinutes: 0, lastDeathAt: now })).toBeNull();
    expect(mobWindow({ respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: h(-10) })).toEqual({ opensAt: h(-1), closesAt: h(1) });
    await db.insert(mobs).values([
      { name: "In Window", respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: h(-10) },
      { name: "Later Today", respawnMinutes: 600, varianceMinutes: 0, lastDeathAt: h(-4) },
      { name: "Tomorrow", respawnMinutes: 3000, varianceMinutes: 0, lastDeathAt: h(-1) },
      { name: "Long Gone", respawnMinutes: 60, varianceMinutes: 0, lastDeathAt: h(-48) },
    ]);
    await createEvent(db, officer, guild, input({ title: "Soon Raid", startAt: h(3) }));
    await createEvent(db, officer, guild, input({ title: "Next Week", startAt: h(30) }));
    const r = await upcomingList(db, b, guild, now);
    const names = r.windows.map((w) => w.name);
    expect(names).toContain("In Window");
    expect(names).toContain("Later Today");
    expect(names).not.toContain("Tomorrow");
    expect(names).not.toContain("Long Gone");
    expect(names.indexOf("In Window")).toBeLessThan(names.indexOf("Later Today"));
    expect(r.events.map((e) => e.title)).toEqual(["Soon Raid"]);
  });

  it("sets a rough time of death from the close when a mob event has none", async () => {
    const [mob] = await db.insert(mobs).values({ name: "Wyrm", respawnMinutes: 4320, varianceMinutes: 240 }).returning();
    const ev = await createEvent(db, officer, guild, input({ mobId: mob!.id }));
    await startEvent(db, ev.id, TZ);
    const closedAt = new Date();
    // A mob without a respawn time keeps no timer, so nothing is inferred for it.
    const [plain] = await db.insert(mobs).values({ name: "Untimed" }).returning();
    const other = await createEvent(db, officer, guild, input({ mobId: plain!.id }));
    await startEvent(db, other.id, TZ);
    expect(await inferTod(db, (await getEvent(db, other.id))!, "close", closedAt)).toBeNull();
    const at = await inferTod(db, (await getEvent(db, ev.id))!, "close", closedAt);
    expect(at).toEqual(closedAt);
    expect((await getEvent(db, ev.id))!.todSource).toBe("close");
    expect((await db.select().from(mobs).where(eq(mobs.id, mob!.id)))[0]!.lastDeathAt).toEqual(closedAt);
  });

  it("keeps uploaded images in a library: one copy per file, removed ones stay on their events", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 9, 9, 9]);
    const thumb = `data:image/jpeg;base64,${Buffer.from([1, 2, 3]).toString("base64")}`;
    const first = await saveEventImage(db, a, { contentType: "image/png", bytes: png, name: "Lord Gaduuz.png", thumb });
    const second = await saveEventImage(db, officer, { contentType: "image/png", bytes: new Uint8Array([137, 80, 78, 71, 8]), name: "  ", thumb: "data:text/html;base64,AAAA" });
    // The same file again is the same library image.
    expect(await saveEventImage(db, officer, { contentType: "image/png", bytes: png, name: "copy.png" })).toBe(first);
    expect(await listEventImages(db)).toMatchObject([{ id: second, name: `Image ${second}`, createdBy: officer.discordId }, { id: first, name: "Lord Gaduuz", createdBy: a.discordId }]);
    expect((await getEventImageThumb(db, first))!).toEqual({ contentType: "image/jpeg", bytes: Buffer.from([1, 2, 3]) });
    // A thumbnail that isn't a small JPEG is dropped: the grid shows the image itself.
    expect((await getEventImageThumb(db, second))!.contentType).toBe("image/png");
    // Members remove only their own uploads; officers any.
    await expect(removeEventImage(db, a, second)).rejects.toThrow(/uploaded/);
    const ev = await createEvent(db, officer, guild, input({ imageId: first }));
    await removeEventImage(db, a, first);
    await removeEventImage(db, officer, second);
    expect(await listEventImages(db)).toEqual([]);
    await expect(removeEventImage(db, officer, first)).rejects.toThrow(/not found/);
    expect((await getEvent(db, ev.id))!.imageId).toBe(first);
    expect(await getEventImage(db, first)).not.toBeNull();
    // Uploading the file again puts it back.
    expect(await saveEventImage(db, officer, { contentType: "image/png", bytes: png })).toBe(first);
    expect((await listEventImages(db)).map((i) => i.id)).toEqual([first]);
  });

  it("stores an event image, and an edit asks for the Discord event to be updated", async () => {
    const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
    const imageId = await saveEventImage(db, officer, { contentType: "image/png", bytes: png });
    expect((await getEventImage(db, imageId))!.bytes).toEqual(Buffer.from(png));
    await expect(saveEventImage(db, officer, { contentType: "text/html", bytes: png })).rejects.toThrow(/PNG/);
    const ev = await createEvent(db, officer, guild, input({ imageId }));
    expect(ev.imageId).toBe(imageId);
    await markDiscordEvent(db, ev.id, { discordEventId: "1234567890123456789", synced: true, status: 1 });
    // Leaving the image out keeps it; the Discord event is marked out of date.
    const { event } = await updateEvent(db, officer, guild, ev.id, input({ title: "Renamed" }));
    expect(event.imageId).toBe(imageId);
    expect(event.discordEventSyncedAt).toBeNull();
    const { event: cleared } = await updateEvent(db, officer, guild, ev.id, input({ title: "Renamed", imageId: null }));
    expect(cleared.imageId).toBeNull();
  });

  it("creates next week's event when a weekly event starts, at the same local time", async () => {
    const start = parseZonedDateTime("2027-03-07", "19:30", TZ)!; // the Sunday DST starts
    const created = await createEvent(db, officer, guild, input({ title: "Weekly", repeatWeekly: true, startAt: start }));
    const next = (await startEvent(db, created.id, TZ))!;
    expect(next.title).toBe("Weekly");
    expect(next.startAt.getTime()).toBe(addZonedDays(start, 7, TZ).getTime());
    expect(next.startAt.getTime() - start.getTime()).toBe(7 * 86_400_000 - 3600_000); // an hour less: DST began
    expect(await startEvent(db, created.id, TZ)).toBeNull();
  });

  it("previews a weekly event's coming weeks on the calendar without storing them", async () => {
    const now = new Date();
    const start = new Date(now.getTime() + 2 * 86_400_000);
    const ev = await createEvent(db, officer, guild, input({ title: "Weekly", repeatWeekly: true, startAt: start }));
    const before = (await db.select().from(events)).length;
    const weeks = await projectedOccurrences(db, now, new Date(now.getTime() + 25 * 86_400_000), TZ, now);
    expect(weeks.map((w) => w.startAt.getTime())).toEqual([1, 2, 3].map((n) => addZonedDays(start, 7 * n, TZ).getTime()));
    expect(weeks[0]).toMatchObject({ title: "Weekly", fromEventId: ev.id });
    expect((await db.select().from(events)).length).toBe(before);
    // Capped at half a year ahead, and nothing once it stops repeating.
    expect((await projectedOccurrences(db, now, new Date(now.getTime() + 400 * 86_400_000), TZ, now)).length).toBeLessThanOrEqual(26);
    await stopRepeat(db, officer, guild, ev.id);
    expect(await projectedOccurrences(db, now, new Date(now.getTime() + 30 * 86_400_000), TZ, now)).toEqual([]);
  });

  it("cancels one week of a weekly event and the series carries on; deleting the series removes this and later weeks", async () => {
    const start = new Date(Date.now() + 2 * 86_400_000);
    const week1 = await createEvent(db, officer, guild, input({ title: "Weekly", repeatWeekly: true, startAt: start }));
    const { next: week2 } = await deleteEvent(db, officer, guild, week1.id);
    expect(week2!.seriesId).toBe(week1.seriesId);
    expect(week2!.startAt.getTime()).toBe(addZonedDays(start, 7, TZ).getTime());
    // Week 2 starts and makes week 3; deleting the series from week 2 takes weeks 2 and 3, and stops it.
    await startEvent(db, week2!.id, TZ);
    const week3 = (await db.select().from(events).where(eq(events.seriesId, week1.seriesId!))).find((e) => e.status === "scheduled")!;
    const r = await deleteSeries(db, officer, guild, week2!.id);
    expect(r.events).toBe(2);
    expect((await getEvent(db, week3.id))!.status).toBe("cancelled");
    expect((await eventView(db, week2!.id))!.seriesActive).toBe(false);
    await expect(deleteSeries(db, officer, guild, (await createEvent(db, officer, guild, input())).id)).rejects.toThrow(/doesn't repeat/);
  });
});

describe("event timing", () => {
  const settings = { events: { archiveDays: 14, reminderMinutes: 15 } };
  const base = {
    id: 1,
    status: "scheduled",
    channelId: "1",
    panelMessageId: "2",
    threadId: "3",
    reminderSentAt: null,
    beganNoteAt: new Date("2026-12-20T01:00:05Z"),
    panelDirtyAt: null,
    startAt: new Date("2026-12-20T01:00:00Z"),
    endedAt: null,
    checksPausedAt: null,
    checksPausedMs: 0,
  } as unknown as Parameters<typeof nextEventStep>[0];
  const at = (iso: string) => new Date(iso);

  it("holds the hourly clock while paused and picks it up at the same minute", () => {
    const live = { ...base, status: "live", closeWarnedAt: null } as typeof base;
    // Paused 21 minutes in: Hour 1 doesn't come while paused.
    const paused = { ...live, checksPausedAt: at("2026-12-20T01:21:00Z") };
    expect(nextEventStep(paused, settings, 1, at("2026-12-20T02:13:00Z"))).toBeNull();
    // Resumed after 52 minutes: Hour 1 comes 39 minutes later, and Hour 2 an hour after that.
    const resumed = { ...live, checksPausedMs: 52 * 60_000 };
    expect(nextEventStep(resumed, settings, 1, at("2026-12-20T02:51:59Z"))).toBeNull();
    expect(nextEventStep(resumed, settings, 1, at("2026-12-20T02:52:00Z"))).toEqual({ kind: "tick", idx: 1, missed: false });
    expect(nextEventStep(resumed, settings, 2, at("2026-12-20T03:51:59Z"))).toBeNull();
    expect(nextEventStep(resumed, settings, 2, at("2026-12-20T03:52:00Z"))).toEqual({ kind: "tick", idx: 2, missed: false });
    // Due seconds before the pause or the end: still taken.
    for (const stop of [{ checksPausedAt: at("2026-12-20T02:00:10Z") }, { endedAt: at("2026-12-20T02:00:10Z") }]) {
      expect(nextEventStep({ ...live, ...stop }, settings, 1, at("2026-12-20T02:00:30Z"))).toEqual({ kind: "tick", idx: 1, missed: false });
      expect(nextEventStep({ ...live, ...stop }, settings, 2, at("2026-12-20T05:00:00Z"))).toBeNull();
    }
    // Neither moves the 24-hour close.
    expect(nextEventStep(paused, settings, 1, at("2026-12-21T01:00:00Z"))).toEqual({ kind: "auto_close" });
  });

  it("warns 3 hours before the automatic close, closes at 24 hours, then notes it and pings no-shows a day before the archive", () => {
    const live = { ...base, status: "live", closeWarnedAt: null, closeNoticeAt: null, noShowPingedAt: null } as typeof base;
    expect(nextEventStep(live, settings, 13, at("2026-12-20T21:00:00Z"))).toBeNull();
    expect(nextEventStep(live, settings, 13, at("2026-12-20T22:00:00Z"))).toEqual({ kind: "close_warning" });
    const warned = { ...live, closeWarnedAt: new Date() };
    expect(nextEventStep(warned, settings, 13, at("2026-12-20T23:00:00Z"))).toBeNull();
    expect(nextEventStep(warned, settings, 13, at("2026-12-21T01:00:00Z"))).toEqual({ kind: "auto_close" });
    // Even with hourly checkpoints still due, the close comes first.
    expect(nextEventStep(live, settings, 1, at("2026-12-21T01:00:00Z"))).toEqual({ kind: "auto_close" });
    const closed = { ...warned, status: "closed" } as typeof base;
    expect(nextEventStep(closed, settings, 13, at("2026-12-21T02:00:00Z"))).toEqual({ kind: "close_notice" });
    const noted = { ...closed, closeNoticeAt: new Date() };
    expect(nextEventStep(noted, settings, 13, at("2027-01-02T00:00:00Z"))).toBeNull();
    expect(nextEventStep(noted, settings, 13, at("2027-01-02T01:00:00Z"))).toEqual({ kind: "no_show_ping" });
    expect(nextEventStep({ ...noted, noShowPingedAt: new Date() }, settings, 13, at("2027-01-02T02:00:00Z"))).toBeNull();
    expect(nextEventStep(noted, settings, 13, at("2027-01-03T01:00:00Z"))).toEqual({ kind: "archive" });
  });

  it("posts the time-of-death note once on batphone events", () => {
    const pop = { ...base, status: "live", batphone: true, todNoteAt: null, closeWarnedAt: null } as typeof base;
    expect(nextEventStep(pop, settings, 1, at("2026-12-20T01:10:00Z"))).toEqual({ kind: "tod_note" });
    expect(nextEventStep({ ...pop, todNoteAt: new Date() }, settings, 1, at("2026-12-20T01:10:00Z"))).toBeNull();
  });

  it("says once that a raid has begun, right after its first attendance check, and never on no-DKP events", () => {
    const live = { ...base, status: "live", beganNoteAt: null } as typeof base;
    expect(nextEventStep({ ...base, beganNoteAt: null } as typeof base, settings, 0, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "start" });
    expect(nextEventStep(live, settings, 0, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "tick", idx: 0, missed: false });
    expect(nextEventStep(live, settings, 1, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "began_note" });
    expect(nextEventStep({ ...live, beganNoteAt: new Date() }, settings, 1, at("2026-12-20T01:00:10Z"))).toBeNull();
    // A batphone raid is live from the moment it's made.
    expect(nextEventStep({ ...live, batphone: true, todNoteAt: new Date() }, settings, 1, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "began_note" });
    expect(nextEventStep({ ...live, awardsDkp: false }, settings, 1, at("2026-12-20T01:00:10Z"))).toBeNull();
    // Closed before the bot got to it: too late to say it has begun.
    expect(nextEventStep({ ...live, status: "closed", closeNoticeAt: new Date() }, settings, 1, at("2026-12-21T02:00:00Z"))?.kind).not.toBe("began_note");
    expect(beganMessage({ threadId: "3", eventUrl: "https://tn.example/schedule/7" })).toBe(
      "This event has begun! To add items or use other `/event` commands use the thread <#3> or the event's page on the website <https://tn.example/schedule/7>",
    );
  });

  it("uses the event's own reminder time when it has one (0 = none)", () => {
    const own = { ...base, reminderMinutes: 60 } as typeof base;
    expect(nextEventStep(own, settings, 0, at("2026-12-19T23:50:00Z"))).toBeNull();
    expect(nextEventStep(own, settings, 0, at("2026-12-20T00:05:00Z"))).toEqual({ kind: "reminder" });
    expect(nextEventStep({ ...base, reminderMinutes: 0 } as typeof base, settings, 0, at("2026-12-20T00:59:00Z"))).toBeNull();
    expect(nextEventStep(base, settings, 0, at("2026-12-20T00:50:00Z"))).toEqual({ kind: "reminder" });
  });

  it("removes the start reminder once the event starts, or when its time changed", () => {
    const sent = { ...base, reminderSentAt: at("2026-12-20T00:45:00Z"), reminderMessageId: "9" } as typeof base;
    expect(nextEventStep(sent, settings, 0, at("2026-12-20T00:59:00Z"))).toBeNull();
    expect(nextEventStep(sent, settings, 0, at("2026-12-20T01:00:00Z"))).toEqual({ kind: "start" });
    const live = { ...sent, status: "live" } as typeof base;
    // Attendance first, so a failed delete can't hold it up.
    expect(nextEventStep(live, settings, 0, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "tick", idx: 0, missed: false });
    expect(nextEventStep(live, settings, 1, at("2026-12-20T01:00:10Z"))).toEqual({ kind: "clear_reminder" });
    expect(nextEventStep({ ...live, reminderMessageId: null }, settings, 1, at("2026-12-20T01:00:10Z"))).toBeNull();
    // Moved to a later time: the old reminder goes, then a new one is sent when due.
    const moved = { ...sent, reminderSentAt: null, startAt: at("2026-12-20T03:00:00Z") };
    expect(nextEventStep(moved, settings, 0, at("2026-12-20T00:50:00Z"))).toEqual({ kind: "clear_reminder" });
    expect(nextEventStep({ ...moved, reminderMessageId: null }, settings, 0, at("2026-12-20T02:45:00Z"))).toEqual({ kind: "reminder" });
  });

  it("creates the channel, reminds, starts, ticks hourly, and archives on time", () => {
    expect(nextEventStep({ ...base, channelId: null }, settings, 0, at("2026-12-19T00:00:00Z"))).toEqual({ kind: "channel" });
    expect(nextEventStep(base, settings, 0, at("2026-12-20T00:44:00Z"))).toBeNull();
    expect(nextEventStep(base, settings, 0, at("2026-12-20T00:45:00Z"))).toEqual({ kind: "reminder" });
    expect(nextEventStep(base, settings, 0, at("2026-12-20T01:00:00Z"))).toEqual({ kind: "start" });
    const live = { ...base, status: "live" } as typeof base;
    expect(nextEventStep(live, settings, 0, at("2026-12-20T01:00:30Z"))).toEqual({ kind: "tick", idx: 0, missed: false });
    expect(nextEventStep(live, settings, 1, at("2026-12-20T01:59:00Z"))).toBeNull();
    expect(nextEventStep(live, settings, 1, at("2026-12-20T02:00:00Z"))).toEqual({ kind: "tick", idx: 1, missed: false });
    expect(nextEventStep(live, settings, 13, at("2026-12-20T20:00:00Z"))).toBeNull();
    const closed = { ...base, status: "closed", closeNoticeAt: new Date(), noShowPingedAt: new Date() } as typeof base;
    expect(nextEventStep(closed, settings, 1, at("2026-12-20T05:00:00Z"))).toBeNull();
    expect(nextEventStep(closed, settings, 1, at("2027-01-03T01:00:00Z"))).toEqual({ kind: "archive" });
    expect(nextEventStep({ ...base, status: "cancelled" } as typeof base, settings, 0)).toEqual({ kind: "remove_cancelled" });
  });

  it("finishes a half-made channel after a restart instead of making another", () => {
    const now = at("2026-12-19T00:00:00Z");
    expect(nextEventStep({ ...base, panelMessageId: null }, settings, 0, now)).toEqual({ kind: "channel" });
    expect(nextEventStep({ ...base, threadId: null }, settings, 0, now)).toEqual({ kind: "channel" });
  });

  it("marks checkpoints the bot was offline for as missed, and reads voice only for the current one", () => {
    const live = { ...base, status: "live" } as typeof base;
    // Bot came back 2h30m after the start with no checkpoints taken.
    const back = at("2026-12-20T03:30:00Z");
    expect(nextEventStep(live, settings, 0, back)).toEqual({ kind: "tick", idx: 0, missed: true });
    expect(nextEventStep(live, settings, 1, back)).toEqual({ kind: "tick", idx: 1, missed: true });
    expect(nextEventStep(live, settings, 2, back)).toEqual({ kind: "tick", idx: 2, missed: false });
    expect(nextEventStep(live, settings, 3, back)).toBeNull();
    // A checkpoint taken a little late is still read from voice.
    expect(nextEventStep(live, settings, 1, at("2026-12-20T02:40:00Z"))).toEqual({ kind: "tick", idx: 1, missed: false });
  });

  it("keeps a Discord event in step: create, update, start, complete, cancel", () => {
    const on = { events: { ...settings.events, discordEvents: true, discordEventsForTests: false } };
    const fresh = { ...base, discordEventId: null, discordEventStatus: null, discordEventSyncedAt: null, testMode: false } as typeof base;
    const early = at("2026-12-19T00:00:00Z");
    expect(discordEventStep(fresh, on, early)).toBe("create");
    // Not before the channel exists, not for test events unless asked, not when turned off.
    expect(discordEventStep({ ...fresh, channelId: null }, on, early)).toBeNull();
    expect(discordEventStep({ ...fresh, testMode: true }, on, early)).toBeNull();
    expect(discordEventStep({ ...fresh, testMode: true }, { events: { ...on.events, discordEventsForTests: true } }, early)).toBe("create");
    expect(discordEventStep(fresh, { events: { ...on.events, discordEvents: false } }, early)).toBeNull();
    // Too late to make one; deleted by hand stays gone.
    expect(discordEventStep(fresh, on, at("2026-12-20T00:59:30Z"))).toBeNull();
    expect(discordEventStep({ ...fresh, discordEventId: "" }, on, early)).toBeNull();
    const made = { ...fresh, discordEventId: "123", discordEventStatus: 1, discordEventSyncedAt: early } as typeof base;
    expect(discordEventStep(made, on, early)).toBeNull();
    expect(discordEventStep({ ...made, discordEventSyncedAt: null }, on, early)).toBe("update");
    expect(discordEventStep({ ...made, status: "live" } as typeof base, on)).toBe("start");
    expect(discordEventStep({ ...made, status: "live", discordEventStatus: 2 } as typeof base, on)).toBeNull();
    expect(discordEventStep({ ...made, status: "closed", discordEventStatus: 2 } as typeof base, on)).toBe("complete");
    expect(discordEventStep({ ...made, status: "closed", discordEventStatus: 3 } as typeof base, on)).toBeNull();
    expect(discordEventStep({ ...made, status: "cancelled" } as typeof base, on)).toBe("cancel");
    // A cancelled event cancels its Discord event before its channel goes.
    expect(nextEventStep({ ...made, status: "cancelled" } as typeof base, on, 0)).toEqual({ kind: "discord_event", action: "cancel" });
    expect(nextEventStep({ ...made, status: "cancelled", discordEventStatus: 4 } as typeof base, on, 0)).toEqual({ kind: "remove_cancelled" });
    // Deleting a running or ended event deletes its Discord event too; once gone, the channel goes.
    expect(discordEventStep({ ...made, status: "cancelled", discordEventStatus: 2 } as typeof base, on)).toBe("cancel");
    expect(discordEventStep({ ...made, status: "cancelled", discordEventStatus: 3 } as typeof base, on)).toBe("cancel");
    expect(nextEventStep({ ...made, status: "cancelled", discordEventId: "" } as typeof base, on, 0)).toEqual({ kind: "remove_cancelled" });
  });
});

describe("class group table", () => {
  it("is isolated per guild", async () => {
    const rows = await db.select().from(classGroups);
    expect(rows.every((r) => r.guildId === 1)).toBe(true);
  });
});


describe("events that don't award DKP", () => {
  const applicant = actorFor("300000000000000010", ["applicant"], "Abe");
  const at = (h: number) => new Date(Date.now() + h * 3600_000);
  let groupType = 0;
  beforeEach(async () => {
    groupType = (await saveEventType(db, officer, null, { name: "Group Content", awardsDkp: false, createLevel: "member" })).id;
  });
  const group = (over: Partial<EventInput> = {}) => input({ typeId: groupType, title: "Crypt Group", ...over });

  it("defaults event types to Officer and awarding DKP, and offers each person only the types their role can create", async () => {
    const raid = await saveEventType(db, officer, null, { name: "Big Raid" });
    expect(raid.awardsDkp).toBe(true);
    expect(raid.createLevel).toBe("officer");
    const types = await listEventTypes(db);
    const names = (who: typeof a) => creatableEventTypes(who.access, types).map((t) => t.name).sort();
    expect(names(applicant)).toEqual([]);
    expect(names(a)).toEqual(["Group Content"]);
    expect(names(recruiter)).toEqual(["Group Content", "Recruiter Raid"]);
    expect(names(officer)).toEqual(types.map((t) => t.name).sort());
    // Enforced on the server too, not only in the dropdown.
    await expect(createEvent(db, applicant, guild, group())).rejects.toThrow(/can't create Group Content events/);
    await expect(createEvent(db, a, guild, input({ typeId: raid.id }))).rejects.toThrow(/can't create Big Raid events/);
  });

  it("takes a level range of 1 to 60 and flags characters outside it; DKP raids keep one minimum level", async () => {
    const ev = await createEvent(db, a, guild, group({ minLevel: 20, maxLevel: 30 }));
    expect([ev.minLevel, ev.maxLevel]).toEqual([20, 30]);
    expect(levelRangeLabel(ev)).toBe("20 to 30");
    expect(levelRangeText(ev)).toBe("levels 20 to 30");
    await db.update(characters).set({ level: 45 }).where(eq(characters.id, chars.annCleric!));
    await db.update(characters).set({ level: 25 }).where(eq(characters.id, chars.boDruid!));
    const high = await setSignup(db, a, guild, ev.id, "going", chars.annCleric!);
    expect(high.status).toBe("going");
    expect([high.levelWarning, high.minLevel, high.maxLevel]).toEqual(["high", 20, 30]);
    expect((await setSignup(db, b, guild, ev.id, "going", chars.boDruid!)).levelWarning).toBeNull();
    expect((await setSignup(db, c, guild, ev.id, "going", chars.cyWiz!)).levelWarning).toBe("missing");
    await db.update(characters).set({ level: 19 }).where(eq(characters.id, chars.boDruid!));
    expect((await setSignup(db, b, guild, ev.id, "going", chars.boDruid!)).levelWarning).toBe("low");

    // One side blank is open on that side; a single level is fine; both blank clears it.
    const edit = async (minLevel: number | null, maxLevel: number | null) => {
      await updateEvent(db, a, guild, ev.id, group({ startAt: ev.startAt, minLevel, maxLevel }));
      const now = (await getEvent(db, ev.id))!;
      return [now.minLevel, now.maxLevel];
    };
    expect(await edit(10, null)).toEqual([10, 60]);
    expect(await edit(null, 15)).toEqual([1, 15]);
    expect(await edit(1, 60)).toEqual([1, 60]);
    expect(await edit(35, 35)).toEqual([35, 35]);
    expect(await edit(null, null)).toEqual([null, null]);
    await expect(edit(0, 10)).rejects.toThrow(/from 1 to 60/);
    await expect(edit(10, 61)).rejects.toThrow(/from 1 to 60/);
    await expect(edit(2.5, 10)).rejects.toThrow(/from 1 to 60/);
    await expect(edit(30, 20)).rejects.toThrow(/lower level to the higher/);

    // DKP raids: still one minimum level from 40 to 60, and no ceiling.
    await expect(createEvent(db, officer, guild, input({ minLevel: 20, maxLevel: 30 }))).rejects.toThrow(/between 40 and 60/);
    const raid = await createEvent(db, officer, guild, input({ minLevel: 50, maxLevel: 55, startAt: at(200) }));
    expect([raid.minLevel, raid.maxLevel]).toEqual([50, null]);
    expect(levelRangeLabel(raid)).toBe("50+");
    expect(levelRangeText(raid)).toBe("level 50+");
    expect(levelRangeLabel({ minLevel: null, maxLevel: null })).toBeNull();
  });

  it("makes a signup-only event: nodkp channel name, no voice, no Discord event, gone a day after it starts", async () => {
    const ev = await createEvent(db, a, guild, group({ voiceChannelId: "400000000000000001", startAt: new Date("2030-12-20T20:00:00Z") }));
    expect(ev.awardsDkp).toBe(false);
    expect(ev.voiceChannelId).toBeNull();
    expect(channelName(ev, TZ)).toBe("dec-20-nodkp-crypt-group");
    expect(wantsDiscordEvent(ev, guild.settings)).toBe(false);
    expect(archiveTime(ev, guild.settings).getTime()).toBe(ev.startAt.getTime() + 24 * 3600_000);
    // Its creator edits it; other members don't.
    await updateEvent(db, a, guild, ev.id, group({ title: "Crypt Run", startAt: ev.startAt }));
    await expect(updateEvent(db, b, guild, ev.id, group({ startAt: ev.startAt }))).rejects.toThrow(/officers or the event's creator/);
    // Signups work as usual.
    expect((await setSignup(db, b, guild, ev.id, "going", chars.boDruid!)).status).toBe("going");

    // Once running the bot takes no attendance and never closes it; it only archives it.
    const withChannel = { ...(await getEvent(db, ev.id))!, channelId: "1", panelMessageId: "2", threadId: "3", panelDirtyAt: null, status: "live" as const };
    const settings = guild.settings;
    expect(nextEventStep(withChannel, settings, 0, new Date(ev.startAt.getTime() + 60_000))).toBeNull();
    expect(nextEventStep(withChannel, settings, 0, new Date(ev.startAt.getTime() + 23 * 3600_000))).toBeNull();
    expect(nextEventStep(withChannel, settings, 0, new Date(ev.startAt.getTime() + 24 * 3600_000))).toEqual({ kind: "archive" });
  });

  it("refuses attendance, items, kills, bonuses and raid controls", async () => {
    const ev = await createEvent(db, a, guild, group());
    await startEvent(db, ev.id, TZ);
    const live = (await getEvent(db, ev.id))!;
    await expect(addEventLoot(db, officer, guild, ev.id, "Robe of Shifting Sand", "Annclr")).rejects.toThrow(/doesn't award DKP/);
    await expect(recordKill(db, officer, guild, live)).rejects.toThrow(/doesn't award DKP/);
    await expect(controlRaid(db, officer, guild, ev.id, "end")).rejects.toThrow(/doesn't award DKP/);
    await expect(setTickAttendance(db, a, guild, ev.id, A, [])).rejects.toThrow(/doesn't award DKP/);
    const dkpOn = { ...guild, settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" } }) };
    await expect(setCheckBonus(db, officer, dkpOn, ev.id, "all", { kind: "flat", value: 5, why: "Good raid" })).rejects.toThrow(/doesn't award DKP/);
  });

  it("can't change between a type that awards DKP and one that doesn't", async () => {
    const ev = await createEvent(db, a, guild, group());
    await expect(updateEvent(db, officer, guild, ev.id, input({ startAt: ev.startAt }))).rejects.toThrow(/can't change to an event type that does/);
    await expect(changeEventType(db, officer, guild, ev, "Recruiter Raid")).rejects.toThrow(/award DKP, and this event doesn't/);
    const raid = await createEvent(db, officer, guild, input({ startAt: at(30) }));
    await expect(updateEvent(db, officer, guild, raid.id, group({ startAt: raid.startAt }))).rejects.toThrow(/can't change to an event type that doesn't/);
  });

  it("blocks a no-DKP event from 30 minutes before a DKP raid until 4 hours after it starts", async () => {
    const raid = await createEvent(db, officer, guild, input({ title: "Sunday Raid", startAt: at(48) }));
    const min = (m: number) => new Date(raid.startAt.getTime() + m * 60_000);
    await expect(createEvent(db, a, guild, group({ startAt: min(-30) }))).rejects.toThrow(/conflicts with the DKP raid Sunday Raid/);
    await expect(createEvent(db, a, guild, group({ startAt: min(0) }))).rejects.toThrow(/conflicts/);
    await expect(createEvent(db, a, guild, group({ startAt: min(240) }))).rejects.toThrow(/conflicts/);
    const before = await createEvent(db, a, guild, group({ startAt: min(-31) }));
    const after = await createEvent(db, a, guild, group({ startAt: min(241) }));
    // Moving one into the window is refused too; other edits of it aren't.
    await expect(updateEvent(db, a, guild, after.id, group({ startAt: min(60) }))).rejects.toThrow(/conflicts/);
    await updateEvent(db, a, guild, before.id, group({ title: "Renamed", startAt: before.startAt }));
    // A weekly one is checked for its coming weeks.
    const later = await createEvent(db, officer, guild, input({ title: "Later Raid", startAt: at(240) }));
    await expect(createEvent(db, a, guild, group({ startAt: addZonedDays(later.startAt, -7, TZ), repeatWeekly: true }))).rejects.toThrow(/One of its weeks conflicts with the DKP raid Later Raid/);
    // The pure check the form uses.
    expect(conflictingRaid(min(10), [raidWindow(raid)])?.title).toBe("Sunday Raid");
    expect(conflictingRaid(min(-45), [raidWindow(raid)])).toBeUndefined();
  });

  it("counts the coming weeks of a weekly DKP raid", async () => {
    const raid = await createEvent(db, officer, guild, input({ title: "Weekly Raid", startAt: at(24), repeatWeekly: true }));
    const nextWeek = addZonedDays(raid.startAt, 7, TZ);
    await expect(createEvent(db, a, guild, group({ startAt: new Date(nextWeek.getTime() + 3600_000) }))).rejects.toThrow(/conflicts with the DKP raid Weekly Raid/);
    expect((await createEvent(db, a, guild, group({ startAt: new Date(nextWeek.getTime() + 5 * 3600_000) }))).id).toBeGreaterThan(0);
  });

  it("lets a DKP raid be scheduled over a no-DKP event, and marks that event so its creator is told", async () => {
    const ev = await createEvent(db, a, guild, group({ startAt: at(50) }));
    const raid = await createEvent(db, officer, guild, input({ title: "Sunday Raid", startAt: at(49) }));
    expect(raid.overlapped.map((o) => o.id)).toEqual([ev.id]);
    const flagged = (await getEvent(db, ev.id))!;
    expect(flagged.raidConflict).toEqual({ title: "Sunday Raid", startAt: raid.startAt.toISOString() });
    // The bot tells the creator once the event has its channel.
    const ready = { ...flagged, channelId: "1", panelMessageId: "2", threadId: "3", panelDirtyAt: null };
    expect(nextEventStep(ready, guild.settings, 0, new Date())).toEqual({ kind: "raid_conflict" });
    // A raid that isn't near it marks nothing.
    expect((await createEvent(db, officer, guild, input({ startAt: at(100) }))).overlapped).toEqual([]);
    // Moving the event clear of the raid drops the note.
    await updateEvent(db, a, guild, ev.id, group({ startAt: at(60) }));
    expect((await getEvent(db, ev.id))!.raidConflict).toBeNull();
  });

  it("never counts toward raid attendance, attended or total", async () => {
    const raid = await createEvent(db, officer, guild, input({ title: "Sunday Raid", startAt: at(40) }));
    const grp = await createEvent(db, a, guild, group({ startAt: at(20) }));
    await setSignup(db, b, guild, grp.id, "going", chars.boDruid!);
    await startEvent(db, raid.id, TZ);
    await startEvent(db, grp.id, TZ);
    await recordTick(db, raid.id, 0, [A], 1);
    const later = at(41);
    const all = await allAttendance(db, later);
    expect(all.total).toBe(1);
    expect(all.byMember.get(A)).toEqual({ attended: 1, percent: 100 });
    expect(all.byMember.get(B)).toBeUndefined();
    const mine = await memberActivity(db, A, later);
    expect([mine.total, mine.attended, mine.percent]).toEqual([1, 1, 100]);
    expect(mine.recentEvents.map((e) => e.title)).toEqual(["Sunday Raid"]);
    expect((await memberActivity(db, B, later)).total).toBe(1);
  });

  it("pays nothing when its mob has DKP values: no kill, no time of death check, no awards", async () => {
    const [mob] = await db.insert(mobs).values({ name: "Group Boss", kind: "raid", respawnMinutes: 60, varianceMinutes: 30 }).returning();
    const type = await saveEventType(db, officer, null, { name: "Group Mob Run", awardsDkp: false, createLevel: "member", mobLink: "optional" });
    // Raid mobs can be picked for these events.
    const ev = await createEvent(db, a, guild, input({ typeId: type.id, mobId: mob!.id, title: "Boss Run" }));
    expect(ev.mobId).toBe(mob!.id);
    await startEvent(db, ev.id, TZ);
    const dkpOn = { ...guild, settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone", timers: "everyone" } }) };
    await expect(recordKill(db, officer, dkpOn, (await getEvent(db, ev.id))!)).rejects.toThrow(/doesn't award DKP/);
    // /tod moves the mob's timer but leaves the event alone.
    const tod = await recordTod(db, a, dkpOn, "Group Boss");
    expect(tod.event).toBeNull();
    expect(await db.select().from(eventTicks).where(eq(eventTicks.eventId, ev.id))).toEqual([]);
    expect(await settleEvent(db, dkpOn, ev.id)).toBeNull();
  });

  it("stays off the Next 7 days board", async () => {
    await createEvent(db, a, guild, group({ startAt: at(20) }));
    await createEvent(db, officer, guild, input({ title: "Sunday Raid", startAt: at(40) }));
    expect((await loadTimerBoard(db)).events.map((e) => e.title)).toEqual(["Sunday Raid"]);
  });
});

describe("hourlyRaidDisplayEnd", () => {
  const start = new Date("2026-12-29T20:00:00Z");
  const at = (h: number, m = 0) => new Date(start.getTime() + (h * 60 + m) * 60_000);
  const raid = { startAt: start, endedAt: null as Date | null, status: "live" as const, awardsDkp: true, singleAward: false };

  it("is one hour until a check is taken, then an hour past the latest check", () => {
    expect(hourlyRaidDisplayEnd(raid, null)).toEqual(at(1));
    expect(hourlyRaidDisplayEnd(raid, at(0))).toEqual(at(1));
    expect(hourlyRaidDisplayEnd(raid, at(1))).toEqual(at(2));
    expect(hourlyRaidDisplayEnd(raid, at(3))).toEqual(at(4));
  });

  it("follows checks that a pause pushed later", () => {
    expect(hourlyRaidDisplayEnd(raid, at(2, 20))).toEqual(at(3, 20));
  });

  it("stops growing when the raid is stopped, and ends at the stop", () => {
    expect(hourlyRaidDisplayEnd({ ...raid, endedAt: at(2, 10) }, at(2))).toEqual(at(2, 10));
    // The final check taken at the stop adds nothing.
    expect(hourlyRaidDisplayEnd({ ...raid, endedAt: at(2, 45) }, at(2, 45))).toEqual(at(2, 45));
    expect(hourlyRaidDisplayEnd({ ...raid, endedAt: at(0, 20) }, at(0))).toEqual(at(1));
    expect(hourlyRaidDisplayEnd({ ...raid, status: "archived", endedAt: at(3, 5) }, at(3))).toEqual(at(3, 5));
  });

  it("leaves other events at the calendar's hour", () => {
    expect(hourlyRaidDisplayEnd({ ...raid, status: "scheduled" }, null)).toBeNull();
    expect(hourlyRaidDisplayEnd({ ...raid, awardsDkp: false }, null)).toBeNull();
    expect(hourlyRaidDisplayEnd({ ...raid, singleAward: true }, at(2))).toBeNull();
  });
});
