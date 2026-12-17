import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { classGroups, eventSignups, members, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import {
  addZonedDays,
  closeEvent,
  createCharacter,
  createEvent,
  eventSynopsis,
  eventView,
  listClassGroups,
  nextEventStep,
  officerUpdateSignup,
  parseZonedDateTime,
  recordTick,
  setClassGroup,
  setSignup,
  setTickAttendance,
  startEvent,
  type EventInput,
} from "../src/index";
import { actorFor, setupDb, teardownDb, testSettings } from "./helpers";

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

beforeEach(async () => {
  db = await setupDb();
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
    await expect(createEvent(db, a, guild, input())).rejects.toThrow(/officers and recruiters/);
    expect((await createEvent(db, recruiter, guild, input())).id).toBeGreaterThan(0);
    await expect(createEvent(db, officer, adminsOnly, input())).rejects.toThrow(/aren't turned on/);
    const admin = actorFor(ADMIN, []);
    const ev = await createEvent(db, admin, adminsOnly, input());
    expect(ev.testMode).toBe(true);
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

  it("needs one of your own characters to sign up", async () => {
    const ev = await createEvent(db, officer, guild, input());
    await expect(setSignup(db, a, guild, ev.id, "going", chars.boDruid!)).rejects.toThrow(/isn't one of your characters/);
    await expect(setSignup(db, a, guild, ev.id, "going", null)).rejects.toThrow(/Pick a character/);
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

  it("closes for officers or the creator; signups stop but attendance stays editable", async () => {
    const ev = await createEvent(db, recruiter, guild, input());
    await expect(closeEvent(db, recruiter, guild, ev.id)).rejects.toThrow(/hasn't started/);
    await startEvent(db, ev.id, TZ);
    const t0 = (await recordTick(db, ev.id, 0, [], 0))!;
    await expect(closeEvent(db, a, guild, ev.id)).rejects.toThrow(/officers or the event's creator/);
    await closeEvent(db, recruiter, guild, ev.id);
    await expect(setSignup(db, a, guild, ev.id, "going", chars.annWar!)).rejects.toThrow(/closed/);
    await setTickAttendance(db, a, guild, ev.id, A, [t0.tick.id]);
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
});

describe("event timing", () => {
  const settings = { events: { archiveDays: 14, reminderMinutes: 15 } };
  const base = {
    id: 1,
    status: "scheduled",
    channelId: "1",
    reminderSentAt: null,
    panelDirtyAt: null,
    startAt: new Date("2026-12-20T01:00:00Z"),
  } as unknown as Parameters<typeof nextEventStep>[0];
  const at = (iso: string) => new Date(iso);

  it("creates the channel, reminds, starts, ticks hourly, and archives on time", () => {
    expect(nextEventStep({ ...base, channelId: null }, settings, 0, at("2026-12-19T00:00:00Z"))).toEqual({ kind: "channel" });
    expect(nextEventStep(base, settings, 0, at("2026-12-20T00:44:00Z"))).toBeNull();
    expect(nextEventStep(base, settings, 0, at("2026-12-20T00:45:00Z"))).toEqual({ kind: "reminder" });
    expect(nextEventStep(base, settings, 0, at("2026-12-20T01:00:00Z"))).toEqual({ kind: "start" });
    const live = { ...base, status: "live" } as typeof base;
    expect(nextEventStep(live, settings, 0, at("2026-12-20T01:00:30Z"))).toEqual({ kind: "tick", idx: 0 });
    expect(nextEventStep(live, settings, 1, at("2026-12-20T01:59:00Z"))).toBeNull();
    expect(nextEventStep(live, settings, 1, at("2026-12-20T02:00:00Z"))).toEqual({ kind: "tick", idx: 1 });
    expect(nextEventStep(live, settings, 13, at("2026-12-20T20:00:00Z"))).toBeNull();
    const closed = { ...base, status: "closed" } as typeof base;
    expect(nextEventStep(closed, settings, 1, at("2026-12-20T05:00:00Z"))).toBeNull();
    expect(nextEventStep(closed, settings, 1, at("2027-01-03T01:00:00Z"))).toEqual({ kind: "archive" });
    expect(nextEventStep({ ...base, status: "cancelled" } as typeof base, settings, 0)).toEqual({ kind: "remove_cancelled" });
  });
});

describe("class group table", () => {
  it("is isolated per guild", async () => {
    const rows = await db.select().from(classGroups);
    expect(rows.every((r) => r.guildId === 1)).toBe(true);
  });
});
