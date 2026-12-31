import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { auditLog, dkpLedger, events, hourlyRoles, members, mobs, trackingSessions, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import {
  claimRoleNotice,
  closeOverdueRoles,
  hourlyPayout,
  listHourlyRoles,
  pendingRoleNotices,
  removeHourlyRole,
  roleLines,
  roleNoticeText,
  saveHourlyRole,
  saveMobHourlyRoleValues,
  setHourlyRoleEnabled,
  startEvent,
  startRole,
  stopRole,
  suggestHourlyRoles,
  suggestRoleHolders,
  suggestRoleMobs,
  type RoleHolder,
  createCharacter,
  eventLines,
  fitLines,
  formatSpan,
  loadTimerBoard,
  mobTimer,
  popMob,
  recordTod,
  setMobTod,
  sortTimers,
  timerLines,
  type TimerMob,
  endEarthquake,
  inferTod,
  isQuakeRepeat,
  startEarthquake,
  switchEarthquakeKill,
} from "../src/index";
import { actorFor, setupDb, teardownDb, testSettings } from "./helpers";

const OFFICER = "300000000000000001";
const A = "300000000000000003";
const B = "300000000000000004";
const H = 3_600_000;

const on = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone", timers: "everyone" } }) };
const noPoints = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "off", timers: "everyone" } }) };
const timersOff = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" } }) };

const officer = actorFor(OFFICER, ["officer"], "Olive");
const a = actorFor(A, ["member"], "Ann");
const b = actorFor(B, ["member"], "Bo");
let db: Db;
const ids: Record<string, number> = {};

/** Moves every open session's start back by ms. */
async function backdate(ms: number) {
  const open = await db.select().from(trackingSessions);
  for (const s of open) await db.update(trackingSessions).set({ signedInAt: new Date(s.signedInAt.getTime() - ms) }).where(eq(trackingSessions.id, s.id));
}

/** Tracking is the starter role every guild is seeded with; it is used here like any other role. */
const startTracking = (d: Db, actor: typeof a, guild: typeof on, mob: string) => startRole(d, actor, guild, { role: "Tracking", mob });
const stopTracking = stopRole;
const roleId = async (name: string) => (await listHourlyRoles(db)).find((r) => r.name === name)!.id;
const mobValues = (id: number, over: Partial<{ perHour: number | null; maxHours: number | null; maxCount: number | null; instructions: string | null; disabled: boolean }>) => ({
  roleId: id,
  perHour: null,
  maxHours: null,
  maxCount: null,
  instructions: null,
  disabled: false,
  ...over,
});
const holder = (over: Partial<RoleHolder>): RoleHolder => ({ sessionId: 1, memberId: A, name: "Ann", roleId: 1, roleName: "Tracking", roleIcon: "👁️", mobId: null, mobName: null, since: new Date(), ...over });

function mob(over: Partial<TimerMob> = {}): TimerMob {
  return { id: 1, name: "M", respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: null, isUp: false, upAt: null, ...over };
}

describe("mob timer status", () => {
  const now = new Date("2026-12-21T12:00:00Z");
  const ago = (h: number) => new Date(now.getTime() - h * H);

  it("follows the window: not in window, in window, passed; popped wins; no TOD is unknown", () => {
    expect(mobTimer(mob(), now).status).toBe("unknown");
    // 10h respawn ± 1h: died 8h ago → opens in 1h.
    const up = mobTimer(mob({ lastDeathAt: ago(8) }), now);
    expect(up.status).toBe("upcoming");
    expect(up.at!.getTime() - now.getTime()).toBe(H);
    const inW = mobTimer(mob({ lastDeathAt: ago(10.5) }), now);
    expect(inW.status).toBe("in_window");
    expect(inW.closesAt!.getTime() - now.getTime()).toBe(0.5 * H);
    expect(mobTimer(mob({ lastDeathAt: ago(12) }), now).status).toBe("window_passed");
    expect(mobTimer(mob({ lastDeathAt: ago(12), isUp: true }), now).status).toBe("popped");
  });

  it("mobs without variance count down to the respawn", () => {
    const t = mobTimer(mob({ varianceMinutes: 0, lastDeathAt: ago(4) }), now);
    expect(t).toMatchObject({ status: "upcoming", windowed: false });
    expect(t.at!.getTime() - now.getTime()).toBe(6 * H);
    expect(mobTimer(mob({ varianceMinutes: 0, lastDeathAt: ago(11) }), now).status).toBe("due");
  });

  it("sorts popped, then in window by time left, then upcoming soonest, unknown last", () => {
    const list = sortTimers([
      mobTimer(mob({ id: 1, name: "Unknown" }), now),
      mobTimer(mob({ id: 2, name: "Later", lastDeathAt: ago(2) }), now),
      mobTimer(mob({ id: 3, name: "Soon", lastDeathAt: ago(8) }), now),
      mobTimer(mob({ id: 4, name: "LongLeft", lastDeathAt: ago(9.5) }), now),
      mobTimer(mob({ id: 5, name: "ShortLeft", lastDeathAt: ago(10.8) }), now),
      mobTimer(mob({ id: 6, name: "Popped", isUp: true, upAt: ago(0.2) }), now),
      mobTimer(mob({ id: 7, name: "NoVar", varianceMinutes: 0, lastDeathAt: ago(5) }), now),
    ]);
    expect(list.map((t) => t.mob.name)).toEqual(["Popped", "ShortLeft", "LongLeft", "Soon", "NoVar", "Later", "Unknown"]);
  });

  it("formats spans and board lines", () => {
    expect(formatSpan(0)).toBe("<1m");
    expect(formatSpan(45 * 60_000)).toBe("45m");
    expect(formatSpan(5 * H + 20 * 60_000)).toBe("5h 20m");
    expect(formatSpan(30 * H)).toBe("30h");
    expect(formatSpan(75 * H)).toBe("3d 3h");
    const timers = [mobTimer(mob({ id: 9, name: "Zladen", lastDeathAt: ago(8) }), now), mobTimer(mob({ id: 10, name: "Vox", lastDeathAt: ago(10.5) }), now)];
    // A role held on a mob with a timer shows under it; the rest are grouped by role below the timers.
    const holders = [
      holder({ mobId: 10, mobName: "Vox", since: ago(0.2) }),
      holder({ sessionId: 2, memberId: B, name: "Bo", roleId: 2, roleName: "Logistics", roleIcon: "⏱️" }),
      holder({ sessionId: 3, memberId: OFFICER, name: "Olive", roleId: 3, roleName: "Puller", roleIcon: "🏹", mobId: 77, mobName: "Offboard" }),
    ];
    const lines = timerLines({ timers, holders, now });
    expect(lines).toHaveLength(3);
    expect(roleLines({ timers, holders })).toEqual([`⏱️ **Logistics**: <@${B}>`, `🏹 **Puller**: <@${OFFICER}> (Offboard)`]);
    expect(lines[0]).toContain("Window opens <t:");
    expect(lines[0]).toContain(`<t:${Math.floor((now.getTime() + H) / 1000)}:R>`);
    expect(lines[1]).toContain(`**In window** · closes <t:${Math.floor((now.getTime() + 0.5 * H) / 1000)}:R>`);
    expect(lines[2]).toBe(`-# 👁️ Tracking: <@${A}>`);
    expect(fitLines(["a".repeat(30), "b".repeat(30), "c".repeat(30)], "none", 70)).toBe(`${"a".repeat(30)}\n…and 2 more`);
    expect(fitLines([], "none")).toBe("none");
  });

  it("pays per session, rounded down", () => {
    expect(hourlyPayout(6, 9 * 60_000)).toBe(0);
    expect(hourlyPayout(6, 10 * 60_000)).toBe(1);
    expect(hourlyPayout(6, 95 * 60_000)).toBe(9);
    expect(hourlyPayout(null, 5 * H)).toBe(0);
  });
});

describe("tracking", () => {
  beforeEach(async () => {
    db = await setupDb();
    for (const [id, name] of [
      [OFFICER, "Olive"],
      [A, "Ann"],
      [B, "Bo"],
    ] as const) {
      await db.insert(members).values({ discordId: id, displayName: name, username: name.toLowerCase(), roles: ["member"] });
    }
    ids.annMain = (await createCharacter(db, a, { name: "Annmain", className: "Fighter", level: 50 })).id;
    await createCharacter(db, a, { name: "Annalt", className: "Cleric", level: 20 });
    // Zladen: 10h ± 1h, died 10h ago → in window. Vox: no variance. Ixi: window opens later.
    const [z] = await db.insert(mobs).values({ name: "Zladen", respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: new Date(Date.now() - 10 * H) }).returning();
    ids.zladen = z!.id;
    const [v] = await db.insert(mobs).values({ name: "Vox", respawnMinutes: 600 }).returning();
    ids.vox = v!.id;
    const [x] = await db.insert(mobs).values({ name: "Ixi", respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: new Date() }).returning();
    ids.ixi = x!.id;
    await saveMobHourlyRoleValues(db, officer, on, ids.zladen, [mobValues(await roleId("Tracking"), { perHour: 6 })]);
  });
  afterAll(teardownDb);

  it("lists only mobs with a variance, and refuses the rest", async () => {
    // Only mobs that can be tracked right now are offered: Ixi's window isn't open, Vox has none.
    expect((await suggestRoleMobs(db, "Tracking", "")).mobs.map((m) => m.name)).toEqual(["Zladen"]);
    await expect(startTracking(db, a, on, "Vox")).rejects.toThrow(/no spawn window/);
    await expect(startTracking(db, a, on, "Ixi")).rejects.toThrow(/isn't open yet/);
    await expect(startTracking(db, a, timersOff, "Zladen")).rejects.toThrow(/aren't turned on/);
  });

  it("time before DKP started isn't paid", async () => {
    await startTracking(db, a, on, "Zladen");
    await backdate(95 * 60_000);
    // DKP started 30 minutes ago: only that half hour is paid, at 6 an hour.
    const started = { settings: guildSettingsSchema.parse({ ...on.settings, dkp: { startAt: new Date(Date.now() - 30 * 60_000).toISOString() } }) };
    expect((await stopTracking(db, a, started, null)).amount).toBe(3);
  });

  it("one mob at a time; stop pays the highest-level character, rounded down", async () => {
    await startTracking(db, a, on, "Zladen");
    await backdate(95 * 60_000);
    await expect(startTracking(db, a, on, "Zladen")).rejects.toThrow(/already signed in as Tracking on Zladen/);
    expect((await suggestRoleHolders(db, "")).map((t) => t.memberId)).toEqual([A]);
    const r = await stopTracking(db, a, on, null);
    expect(r.amount).toBe(9);
    const [row] = await db.select().from(dkpLedger);
    expect(row).toMatchObject({ memberId: A, characterId: ids.annMain, amount: 9, reason: "tracking", label: "Tracking: Zladen" });
    await expect(stopTracking(db, a, on, null)).rejects.toThrow(/aren't signed in/);
    const audits = await db.select().from(auditLog).where(inArray(auditLog.type, ["dkp", "timers"])).orderBy(auditLog.id);
    expect(audits.map((x) => `${x.type}:${x.action}`).slice(-3)).toEqual(["timers:hourly_role.start", "timers:hourly_role.stop", "dkp:dkp.hourly_role_paid"]);
    expect(audits.at(-2)!.summary).toContain("= 9 DKP");
  });

  it("only officers stop someone else", async () => {
    await startTracking(db, a, on, "Zladen");
    await expect(stopTracking(db, b, on, A)).rejects.toThrow(/Only officers/);
    const r = await stopTracking(db, officer, on, A);
    expect(r.memberId).toBe(A);
    const [s] = await db.select().from(trackingSessions);
    expect(s).toMatchObject({ closedReason: "officer", stoppedBy: OFFICER });
  });

  it("pops and deaths end tracking; popped stays until a time of death", async () => {
    await startTracking(db, a, on, "Zladen");
    const p = await popMob(db, b, on, "Zladen", false);
    expect(p.trackingClosed.map((c) => c.memberId)).toEqual([A]);
    await expect(startTracking(db, b, on, "Zladen")).rejects.toThrow(/already up/);
    let board = await loadTimerBoard(db);
    expect(board.timers[0]).toMatchObject({ status: "popped" });
    expect(board.timers[0]!.mob.upAt).not.toBeNull();
    await recordTod(db, b, on, "Zladen");
    board = await loadTimerBoard(db);
    expect(board.timers.find((t) => t.mob.name === "Zladen")).toMatchObject({ status: "upcoming" });
    const [s] = await db.select().from(trackingSessions);
    expect(s!.closedReason).toBe("popped");
    // Every stop gets a DM, sent once.
    const notices = await pendingRoleNotices(db);
    expect(notices).toHaveLength(1);
    expect(roleNoticeText(notices[0]!, false)).toContain("👁️ Your **Tracking** role on **Zladen** has ended: the mob popped.");
    expect(roleNoticeText(notices[0]!, false)).not.toContain("DKP");
    expect(await claimRoleNotice(db, notices[0]!.id)).toBe(true);
    expect(await claimRoleNotice(db, notices[0]!.id)).toBe(false);
    expect(await pendingRoleNotices(db)).toHaveLength(0);
  });

  it("Edit timer sets the time of death like /tod (not future, at most 14 days back)", async () => {
    await startTracking(db, a, on, "Zladen");
    await popMob(db, b, on, "Zladen", false);
    const at = new Date(Date.now() - 3 * 86_400_000);
    await expect(setMobTod(db, a, timersOff, ids.zladen!, at)).rejects.toThrow(/aren't turned on/);
    await expect(setMobTod(db, a, on, ids.zladen!, new Date(Date.now() + 3 * H))).rejects.toThrow(/future/);
    await expect(setMobTod(db, a, on, ids.zladen!, new Date(Date.now() - 15 * 86_400_000))).rejects.toThrow(/14 days/);
    await setMobTod(db, a, on, ids.zladen!, at);
    const [m] = await db.select().from(mobs).where(eq(mobs.id, ids.zladen!));
    expect(m).toMatchObject({ isUp: false, upAt: null, lastDeathBy: A });
    expect(m!.lastDeathAt!.getTime()).toBe(at.getTime());
  });

  it("writes no points while points are off, and closes sessions past the limit", async () => {
    await startTracking(db, a, noPoints, "Zladen");
    await backdate(13 * H);
    const closed = await closeOverdueRoles(db, noPoints);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.ms).toBe(12 * H);
    expect(await db.select().from(dkpLedger)).toHaveLength(0);
    const [s] = await db.select().from(trackingSessions);
    expect(s).toMatchObject({ closedReason: "time_limit", dkpPaid: null });
  });

  it("a role made from the settings alone behaves exactly like the starter Tracking role", async () => {
    const [tracking] = await db.select().from(hourlyRoles).where(eq(hourlyRoles.name, "Tracking"));
    const { role: scout } = await saveHourlyRole(db, officer, on, { name: "Scout", icon: "🔭", perHour: null, maxHours: 12, maxCount: null, mobOverride: true, requiresMob: true, windowOnly: true, instructions: tracking!.instructions });
    // Every rule is a setting, so the two rows match apart from name and icon.
    const rules = ({ perHour, maxMinutes, maxCount, enabled, mobOverride, requiresMob, windowOnly, instructions }: typeof scout) => ({ perHour, maxMinutes, maxCount, enabled, mobOverride, requiresMob, windowOnly, instructions });
    expect(rules(scout)).toEqual(rules(tracking!));
    await saveMobHourlyRoleValues(db, officer, on, ids.zladen!, [mobValues(scout.id, { perHour: 6 })]);
    const scoutOn = (actor: typeof a, mob: string) => startRole(db, actor, on, { role: "Scout", mob });
    expect((await suggestRoleMobs(db, "Scout", "")).mobs.map((m) => m.name)).toEqual(["Zladen"]);
    await expect(scoutOn(a, "Vox")).rejects.toThrow(/no spawn window/);
    await expect(scoutOn(a, "Ixi")).rejects.toThrow(/isn't open yet/);
    await expect(startRole(db, a, on, { role: "Scout" })).rejects.toThrow(/Scout needs a mob. Pick one in the mob box./);
    const started = await scoutOn(a, "Zladen");
    expect(started.instructions).toContain("/pop mob:Zladen batphone:True");
    await backdate(95 * 60_000);
    const p = await popMob(db, b, on, "Zladen", false);
    expect(p.trackingClosed.map((c) => [c.memberId, c.roleName, c.amount])).toEqual([[A, "Scout", 9]]);
    const [row] = await db.select().from(dkpLedger);
    expect(row).toMatchObject({ memberId: A, characterId: ids.annMain, amount: 9, reason: "tracking", label: "Scout: Zladen" });
    const [n] = await pendingRoleNotices(db);
    expect(roleNoticeText(n!, true)).toBe("🔭 Your **Scout** role on **Zladen** has ended: the mob popped. You were signed in for 1h 35m. You earned **9** DKP on Annmain.");
    // And the starter role can be removed like any other.
    await removeHourlyRole(db, officer, on, tracking!.id);
    expect((await listHourlyRoles(db)).map((r) => r.name)).toEqual(["Scout"]);
  });

  it("a role with no mob: limits, the on/off switch pays and signs out, one role at a time", async () => {
    await expect(saveHourlyRole(db, a, on, { name: "Logistics", perHour: 12, maxHours: 2, maxCount: 1, mobOverride: false, requiresMob: false, windowOnly: false })).rejects.toThrow(/Only officers/);
    const { role } = await saveHourlyRole(db, officer, on, { name: "Logistics", perHour: 12, maxHours: 2, maxCount: 1, mobOverride: false, requiresMob: false, windowOnly: false, instructions: "Run supplies." });
    await expect(saveHourlyRole(db, officer, on, { name: "logistics", perHour: 1, maxHours: null, maxCount: null, mobOverride: false, requiresMob: false, windowOnly: false })).rejects.toThrow(/already an hourly role/);
    // The mob box has nothing for it, and a mob typed anyway is left out.
    expect(await suggestRoleMobs(db, "Logistics", "")).toMatchObject({ none: true, mobs: [] });
    const r = await startRole(db, a, on, { role: "Logistics", mob: "Zladen" });
    expect(r).toMatchObject({ mob: null, instructions: "Run supplies.", terms: { perHour: 12, maxMinutes: 120, maxCount: 1 } });
    await expect(startRole(db, b, on, { role: "Logistics" })).rejects.toThrow(/Logistics is full \(1 spot\): Ann/);
    await expect(startTracking(db, a, on, "Zladen")).rejects.toThrow(/signed in as Logistics. Use \/role stop first/);
    // No mob, so a pop doesn't touch it, and neither does a raid starting for some mob.
    await popMob(db, b, on, "Zladen", false);
    expect((await suggestRoleHolders(db, "")).map((h) => h.roleName)).toEqual(["Logistics"]);
    await backdate(30 * 60_000);
    await expect(setHourlyRoleEnabled(db, a, on, role.id, false)).rejects.toThrow(/Only officers/);
    const off = await setHourlyRoleEnabled(db, officer, on, "Logistics", false);
    expect(off.closed.map((c) => [c.memberId, c.amount])).toEqual([[A, 6]]);
    const [s] = await db.select().from(trackingSessions);
    expect(s).toMatchObject({ closedReason: "role_disabled", dkpPaid: 6 });
    await expect(startRole(db, a, on, { role: "Logistics" })).rejects.toThrow(/switched off right now/);
    expect((await suggestHourlyRoles(db, "")).map((x) => x.name)).toEqual(["Tracking"]);
    expect((await suggestHourlyRoles(db, "", { all: true })).map((x) => x.name)).toEqual(["Logistics", "Tracking"]);
    const audits = await db.select().from(auditLog).where(inArray(auditLog.action, ["hourly_role.created", "hourly_role.start", "hourly_role.stop", "dkp.hourly_role_paid", "hourly_role.disabled"])).orderBy(auditLog.id);
    expect(audits.map((x) => `${x.type}:${x.action}`).slice(-5)).toEqual(["dkp:hourly_role.created", "timers:hourly_role.start", "timers:hourly_role.stop", "dkp:dkp.hourly_role_paid", "dkp:hourly_role.disabled"]);
    // Past the max time, the session closes at the limit.
    await setHourlyRoleEnabled(db, officer, on, role.id, true);
    await startRole(db, b, on, { role: "Logistics" });
    await backdate(3 * H);
    const closed = await closeOverdueRoles(db, on);
    expect(closed.map((c) => [c.memberId, c.ms, c.amount])).toEqual([[B, 2 * H, 24]]);
  });

  it("per mob: own rate, limits and instructions, off for one mob, and the mob's raid signs its holders out", async () => {
    const { role } = await saveHourlyRole(db, officer, on, { name: "Puller", perHour: 6, maxHours: null, maxCount: 2, mobOverride: true, requiresMob: true, windowOnly: false, instructions: "Pull {mob}." });
    await saveMobHourlyRoleValues(db, officer, on, ids.vox!, [mobValues(role.id, { perHour: 30, maxCount: 1, instructions: "Vox needs a monk." })]);
    // Not a spawn window role: any raid mob, any time.
    expect((await suggestRoleMobs(db, "Puller", "")).mobs.map((m) => m.name)).toEqual(["Ixi", "Vox", "Zladen"]);
    const onVox = await startRole(db, a, on, { role: "Puller", mob: "Vox" });
    expect(onVox).toMatchObject({ instructions: "Vox needs a monk.", terms: { perHour: 30, maxCount: 1 } });
    // Max in role counts per mob: Vox is full at 1, Ixi still has room.
    await expect(startRole(db, b, on, { role: "Puller", mob: "Vox" })).rejects.toThrow(/Puller on Vox is full/);
    expect(await startRole(db, b, on, { role: "Puller", mob: "Ixi" })).toMatchObject({ instructions: "Pull Ixi.", terms: { perHour: 6, maxCount: 2 } });
    // A pop only ends spawn window roles.
    expect((await popMob(db, officer, on, "Vox", false)).trackingClosed).toEqual([]);
    // Switching the role off for Ixi signs out the person there, and nobody else.
    await backdate(60 * 60_000);
    await saveMobHourlyRoleValues(db, officer, on, ids.ixi!, [mobValues(role.id, { disabled: true })]);
    expect((await suggestRoleHolders(db, "")).map((h) => h.memberId)).toEqual([A]);
    await expect(startRole(db, b, on, { role: "Puller", mob: "Ixi" })).rejects.toThrow(/switched off for Ixi/);
    expect((await suggestRoleMobs(db, "Puller", "")).mobs.map((m) => m.name)).toEqual(["Vox", "Zladen"]);
    // A raid for another mob leaves Ann alone; a raid for Vox signs her out.
    await startTracking(db, b, on, "Zladen");
    const [other, voxRaid, test] = await db
      .insert(events)
      .values([
        { title: "Ixi raid", startAt: new Date(), mobId: ids.ixi },
        { title: "Vox raid", startAt: new Date(), mobId: ids.vox },
        { title: "Vox test", startAt: new Date(), mobId: ids.vox, testMode: true },
      ])
      .returning();
    await startEvent(db, other!.id, "UTC", on);
    await startEvent(db, test!.id, "UTC", on);
    expect((await suggestRoleHolders(db, "")).map((h) => h.memberId)).toEqual([A, B]);
    await startEvent(db, voxRaid!.id, "UTC", on);
    expect((await suggestRoleHolders(db, "")).map((h) => [h.memberId, h.roleName])).toEqual([[B, "Tracking"]]);
    const sessions = await db.select().from(trackingSessions).orderBy(trackingSessions.id);
    expect(sessions.map((x) => [x.closedReason, x.dkpPaid])).toEqual([["raid_started", 30], ["role_disabled", 6], [null, null]]);
    await db.delete(events).where(inArray(events.id, [other!.id, voxRaid!.id, test!.id]));
  });

  it("board lists events in the next 7 days, leaving test events out", async () => {
    const soon = new Date(Date.now() + 2 * 86_400_000);
    await db.insert(events).values([
      { title: "Raid night", startAt: soon },
      { title: "Test raid", startAt: soon, testMode: true },
      { title: "Far away", startAt: new Date(Date.now() + 9 * 86_400_000) },
    ]);
    const board = await loadTimerBoard(db);
    expect(board.events.map((e) => e.title)).toEqual(["Raid night"]);
    expect((await loadTimerBoard(db, { includeTests: true })).events).toHaveLength(2);
    expect(eventLines(board)[0]).toContain("**Raid night**");
    await db.delete(events).where(eq(events.title, "Raid night"));
  });

  it("board drops a raid once it's stopped, but keeps running and paused ones", async () => {
    const started = new Date(Date.now() - 2 * H);
    const rows = await db
      .insert(events)
      .values([
        { title: "Running raid", startAt: started, status: "live" },
        { title: "Paused raid", startAt: started, status: "live", checksPausedAt: new Date() },
        { title: "Stopped raid", startAt: started, status: "live", endedAt: new Date() },
      ])
      .returning();
    const board = await loadTimerBoard(db);
    expect(board.events.map((e) => e.title).sort()).toEqual(["Paused raid", "Running raid"]);
    await db.delete(events).where(inArray(events.id, rows.map((r) => r.id)));
  });

  describe("earthquake", () => {
    const get = async (id: number) => (await db.select().from(mobs).where(eq(mobs.id, id)))[0]!;

    it("members and above; flags world mobs, leaves real timers and already popped mobs alone; a repeat within 30s is ignored", async () => {
      await expect(startEarthquake(db, actorFor("300000000000000009", ["applicant"], "Al"), on)).rejects.toThrow(/Only members/);
      await popMob(db, a, on, "Vox", false);
      const before = await get(ids.zladen!);
      // Members and above call it.
      const r = await startEarthquake(db, a, on);
      expect(r).toMatchObject({ debounced: false, count: 2 });
      expect(await get(ids.zladen!)).toMatchObject({ quakeUp: true, lastDeathAt: before.lastDeathAt, isUp: false });
      // Vox was already up: its kill is a normal one.
      expect(await get(ids.vox!)).toMatchObject({ quakeUp: false, isUp: true });
      expect(await startEarthquake(db, officer, on)).toMatchObject({ debounced: true });
      const board = await loadTimerBoard(db);
      const z = board.timers.find((t) => t.mob.id === ids.zladen)!;
      expect(z).toMatchObject({ quake: true, status: "in_window" });
      expect(timerLines(board).find((l) => l.includes("Zladen"))).toMatch(/Earthquake spawn up.*timer unchanged: \*\*In window/);
      // Popped first, then earthquake spawns.
      expect(board.timers.map((t) => t.mob.name)).toEqual(["Vox", "Ixi", "Zladen"]);
    });

    it("the first /tod uses the spawn up without moving the timer; more reports of the same kill change nothing", async () => {
      await startTracking(db, a, on, "Zladen");
      await startEarthquake(db, officer, on);
      const before = await get(ids.zladen!);
      const pop = await popMob(db, b, on, "Zladen", true);
      expect(pop).toMatchObject({ earthquake: true, trackingClosed: [] });
      expect(pop.event).toMatchObject({ title: "Zladen (Earthquake)", earthquake: true });
      // Five people report the same death at once: one earthquake kill, four repeats.
      const reports = await Promise.all([a, b, officer, a, b].map((who) => recordTod(db, who, on, "Zladen")));
      expect(reports.filter((x) => x.earthquake && !x.repeat)).toHaveLength(1);
      expect(reports.filter((x) => x.repeat)).toHaveLength(4);
      const after = await get(ids.zladen!);
      expect(after).toMatchObject({ quakeUp: false, isUp: false, lastDeathAt: before.lastDeathAt });
      expect(after.quakeKilledAt).not.toBeNull();
      // The real window is open: a report 30 minutes on is the same kill, one 2 hours on is a real death.
      expect(isQuakeRepeat(after, new Date(after.quakeKilledAt!.getTime() + 0.5 * H))).toBe(true);
      expect(isQuakeRepeat(after, new Date(after.quakeKilledAt!.getTime() + 2 * H))).toBe(false);
      // Called up again: the next death is real.
      await popMob(db, a, on, "Zladen", false);
      const real = await recordTod(db, a, on, "Zladen");
      expect(real).toMatchObject({ earthquake: false, repeat: false });
      expect((await get(ids.zladen!)).lastDeathAt!.getTime()).toBeGreaterThan(before.lastDeathAt!.getTime());
    });

    it("before the real window opens every later report is the same kill; a death from before the earthquake is real", async () => {
      await startEarthquake(db, officer, on);
      const before = await get(ids.ixi!);
      expect((await recordTod(db, a, on, "Ixi")).earthquake).toBe(true);
      const after = await get(ids.ixi!);
      expect(isQuakeRepeat(after, new Date(Date.now() + 5 * H))).toBe(true);
      expect(after.lastDeathAt).toEqual(before.lastDeathAt);
      // Zladen died for real 20 minutes ago, before the earthquake: the timer moves and the spawn stays.
      const r = await recordTod(db, a, on, "Zladen", 20);
      expect(r.earthquake).toBe(false);
      expect(await get(ids.zladen!)).toMatchObject({ quakeUp: true });
      expect(Date.now() - (await get(ids.zladen!)).lastDeathAt!.getTime()).toBeLessThan(21 * 60_000);
    });

    it("Edit timer sets the real timer and keeps the spawn; a raid's first item uses the spawn up", async () => {
      await startEarthquake(db, officer, on);
      const at = new Date(Date.now() - 3 * H);
      await setMobTod(db, a, on, ids.zladen!, at);
      expect(await get(ids.zladen!)).toMatchObject({ quakeUp: true, lastDeathAt: at });
      const { event } = await popMob(db, a, on, "Zladen", true);
      expect(await inferTod(db, event!, "item")).not.toBeNull();
      expect(await get(ids.zladen!)).toMatchObject({ quakeUp: false, isUp: false, lastDeathAt: at });
    });

    it("a raid on an earthquake spawn infers no time of death when it closes, however it was opened; a normal raid still does", async () => {
      const TZ = "America/Chicago";
      const later = new Date(Date.now() + 30 * H);
      const evRow = async (id: number) => (await db.select().from(events).where(eq(events.id, id)))[0]!;
      const scheduled = async (mobId: number) => (await db.insert(events).values({ title: "Raid", mobId, startAt: new Date(), createdBy: OFFICER }).returning())[0]!;
      // Running before the earthquake on a mob that wasn't up yet.
      const early = await scheduled(ids.ixi!);
      await startEvent(db, early.id, TZ);
      await startEarthquake(db, officer, on);
      const before = { z: await get(ids.zladen!), i: await get(ids.ixi!) };
      expect((await evRow(early.id)).earthquake).toBe(true);
      // Opened by /pop after the earthquake, and never given a time of death.
      const popped = (await popMob(db, a, on, "Zladen", true)).event!;
      // The close runs a day later, after an unclaimed spawn would have lapsed.
      expect(await inferTod(db, popped, "close", later)).toBeNull();
      expect(await inferTod(db, early, "close", later)).toBeNull();
      expect(await evRow(popped.id)).toMatchObject({ todAt: null, earthquake: true });
      expect(await get(ids.zladen!)).toMatchObject({ lastDeathAt: before.z.lastDeathAt, quakeUp: false, isUp: false });
      expect(await get(ids.ixi!)).toMatchObject({ lastDeathAt: before.i.lastDeathAt, quakeUp: false });
      // A raid made on the website that starts while the spawn is up.
      await db.update(mobs).set({ quakeUp: true, quakeKilledAt: null }).where(eq(mobs.id, ids.ixi!));
      const web = await scheduled(ids.ixi!);
      await startEvent(db, web.id, TZ);
      expect((await evRow(web.id)).earthquake).toBe(true);
      expect(await inferTod(db, web, "close", later)).toBeNull();
      expect((await get(ids.ixi!)).lastDeathAt).toEqual(before.i.lastDeathAt);
      // No earthquake: the close still sets a rough time of death and moves the timer.
      await db.update(mobs).set({ quakeUp: false, quakeAt: null, quakeKilledAt: null, isUp: false });
      const normal = await scheduled(ids.zladen!);
      await startEvent(db, normal.id, TZ);
      expect((await evRow(normal.id)).earthquake).toBe(false);
      const at = new Date();
      expect(await inferTod(db, normal, "close", at)).toEqual(at);
      expect((await get(ids.zladen!)).lastDeathAt).toEqual(at);
    });

    it("officers switch a kill either way and end the earthquake; a second batphone for a mob within 30s is ignored", async () => {
      await startEarthquake(db, officer, on);
      const before = await get(ids.zladen!);
      await recordTod(db, a, on, "Zladen");
      await expect(switchEarthquakeKill(db, a, on, ids.zladen!, "normal")).rejects.toThrow(/Only officers/);
      await switchEarthquakeKill(db, officer, on, ids.zladen!, "normal");
      const normal = await get(ids.zladen!);
      expect(normal.quakeKilledAt).toBeNull();
      expect(normal.lastDeathAt!.getTime()).toBeGreaterThan(before.lastDeathAt!.getTime());
      await switchEarthquakeKill(db, officer, on, ids.zladen!, "earthquake");
      expect(await get(ids.zladen!)).toMatchObject({ lastDeathAt: before.lastDeathAt, quakeKilledAt: normal.lastDeathAt });
      expect((await endEarthquake(db, officer, on)).count).toBe(2);
      expect((await recordTod(db, a, on, "Vox")).earthquake).toBe(false);
      // A kill reported before the officer ran /earthquake: the timer moved, and the mob is flagged as up.
      await db.update(mobs).set({ batphoneAt: null, quakeAt: null, quakeKilledAt: null, quakeUp: false });
      await db.execute(sql`update settings set updated_at = now() - interval '1 minute' where key = 'earthquake'`);
      const old = await get(ids.ixi!);
      await recordTod(db, a, on, "Ixi", 5);
      await startEarthquake(db, officer, on);
      expect(await get(ids.ixi!)).toMatchObject({ quakeUp: true });
      await switchEarthquakeKill(db, officer, on, ids.ixi!, "earthquake");
      expect(await get(ids.ixi!)).toMatchObject({ quakeUp: false, lastDeathAt: old.lastDeathAt });
      // Two /pop batphones for one mob at the same moment: one raid, one batphone.
      const [p1, p2] = await Promise.all([popMob(db, a, on, "Ixi", true), popMob(db, b, on, "Ixi", true)]);
      expect([p1.existing, p2.existing].filter(Boolean)).toHaveLength(1);
      expect(await db.select().from(events).where(eq(events.mobId, ids.ixi!))).toHaveLength(1);
    });
  });
});
