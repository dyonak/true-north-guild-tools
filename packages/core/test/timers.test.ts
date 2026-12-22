import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { auditLog, dkpLedger, events, members, mobs, trackingSessions, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import {
  claimTrackingNotice,
  closeOverdueTracking,
  pendingTrackingNotices,
  trackingNoticeText,
  createCharacter,
  eventLines,
  fitLines,
  formatSpan,
  loadTimerBoard,
  mobTimer,
  popMob,
  recordTod,
  saveMobTracking,
  setMobTod,
  sortTimers,
  startTracking,
  stopTracking,
  suggestTrackableMobs,
  suggestTrackers,
  timerLines,
  trackingPayout,
  type TimerMob,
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

function mob(over: Partial<TimerMob> = {}): TimerMob {
  return { id: 1, name: "M", respawnMinutes: 600, varianceMinutes: 60, lastDeathAt: null, isUp: false, upAt: null, trackingPerHour: null, ...over };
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
    const lines = timerLines({ timers, trackers: [{ sessionId: 1, memberId: A, name: "Ann", mobId: 10, mobName: "Vox", since: ago(0.2) }], now });
    expect(lines[0]).toContain("Window opens <t:");
    expect(lines[0]).toContain(`<t:${Math.floor((now.getTime() + H) / 1000)}:R>`);
    expect(lines[1]).toContain(`**In window** · closes <t:${Math.floor((now.getTime() + 0.5 * H) / 1000)}:R>`);
    expect(lines[2]).toBe(`-# 👁️ Tracking: <@${A}>`);
    expect(fitLines(["a".repeat(30), "b".repeat(30), "c".repeat(30)], "none", 70)).toBe(`${"a".repeat(30)}\n…and 2 more`);
    expect(fitLines([], "none")).toBe("none");
  });

  it("pays per session, rounded down", () => {
    expect(trackingPayout(6, 9 * 60_000)).toBe(0);
    expect(trackingPayout(6, 10 * 60_000)).toBe(1);
    expect(trackingPayout(6, 95 * 60_000)).toBe(9);
    expect(trackingPayout(null, 5 * H)).toBe(0);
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
    await saveMobTracking(db, officer, on, ids.zladen, 6);
  });
  afterAll(teardownDb);

  it("lists only mobs with a variance, and refuses the rest", async () => {
    expect((await suggestTrackableMobs(db, "")).map((m) => m.name)).toEqual(["Ixi", "Zladen"]);
    await expect(startTracking(db, a, on, "Vox")).rejects.toThrow(/no spawn window/);
    await expect(startTracking(db, a, on, "Ixi")).rejects.toThrow(/isn't open yet/);
    await expect(startTracking(db, a, timersOff, "Zladen")).rejects.toThrow(/aren't turned on/);
  });

  it("one mob at a time; stop pays the highest-level character, rounded down", async () => {
    await startTracking(db, a, on, "Zladen");
    await backdate(95 * 60_000);
    await expect(startTracking(db, a, on, "Zladen")).rejects.toThrow(/already tracking Zladen/);
    expect((await suggestTrackers(db, "")).map((t) => t.memberId)).toEqual([A]);
    const r = await stopTracking(db, a, on, null);
    expect(r.amount).toBe(9);
    const [row] = await db.select().from(dkpLedger);
    expect(row).toMatchObject({ memberId: A, characterId: ids.annMain, amount: 9, reason: "tracking", label: "Tracking: Zladen" });
    await expect(stopTracking(db, a, on, null)).rejects.toThrow(/aren't tracking/);
    const audits = await db.select().from(auditLog).where(inArray(auditLog.type, ["dkp", "timers"])).orderBy(auditLog.id);
    expect(audits.map((x) => `${x.type}:${x.action}`).slice(-3)).toEqual(["timers:tracking.start", "timers:tracking.stop", "dkp:dkp.tracking_paid"]);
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
    const notices = await pendingTrackingNotices(db);
    expect(notices).toHaveLength(1);
    expect(trackingNoticeText(notices[0]!, false)).toContain("Your tracking of **Zladen** has stopped: the mob popped.");
    expect(trackingNoticeText(notices[0]!, false)).not.toContain("DKP");
    expect(await claimTrackingNotice(db, notices[0]!.id)).toBe(true);
    expect(await claimTrackingNotice(db, notices[0]!.id)).toBe(false);
    expect(await pendingTrackingNotices(db)).toHaveLength(0);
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
    const closed = await closeOverdueTracking(db, noPoints);
    expect(closed).toHaveLength(1);
    expect(closed[0]!.ms).toBe(12 * H);
    expect(await db.select().from(dkpLedger)).toHaveLength(0);
    const [s] = await db.select().from(trackingSessions);
    expect(s).toMatchObject({ closedReason: "time_limit", dkpPaid: null });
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
});
