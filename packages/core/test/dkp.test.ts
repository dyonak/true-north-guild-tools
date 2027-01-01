import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { auditLog, dkpLedger, eventReviewDms, events, eventTemplates, eventTypePayouts, members, mobPayoutValues, mobs, payoutTypes, type Db } from "@tn/db";
import { guildSettingsSchema } from "@tn/config";
import {
  adjustDkp,
  attendanceReview,
  claimReviewDms,
  finishedReviewBatches,
  finishReviewDm,
  queueAttendanceReviews,
  reportReviewBatch,
  REVIEW_RECLAIM_MS,
  REVIEW_RESPONSIBILITY,
  reviewMessage,
  applyDkpStart,
  saveGuildSettings,
  formatDate,
  memberActivity,
  addEventLoot,
  duplicateLootAlert,
  earlierSameLoot,
  allAttendance,
  allBalances,
  adjustForEvent,
  archiveWithAwards,
  deleteCheckpoint,
  eventKills,
  nextEventStep,
  timedTickCount,
  attendanceWorth,
  autoCloseEvent,
  awardManual,
  createCharacter,
  createEvent,
  currentValues,
  popMob,
  recordNoKill,
  setSingleOutcome,
  rollingAttendance,
  setRollingAttendance,
  singleAward,
  controlRaid,
  deleteEvent,
  ensureStarterPayoutTypes,
  eventDkp,
  eventView,
  getEvent,
  listPayoutTypes,
  memberDkp,
  memberTransactions,
  pendingKills,
  purgeDeletedEvent,
  recordKill,
  recordKillVoice,
  recordTick,
  recordTod,
  removeEventLoot,
  removeKill,
  reverseManual,
  saveEventTypePayouts,
  saveMobPayoutValues,
  hasSpawnWindow,
  listHourlyRoleMobValues,
  listHourlyRoles,
  saveMobHourlyRoleValues,
  bonusChecks,
  setCheckBonus,
  setSignup,
  setTickAttendance,
  settleEvent,
  spendable,
  startEvent,
  TRANSACTIONS_PER_PAGE,
  type Actor,
  type Transaction,
  type EventInput,
} from "../src/index";
import { getGuildById } from "@tn/db";
import { actorFor, platformTestDb, setupDb, teardownDb, testSettings } from "./helpers";

const OFFICER = "300000000000000001";
const A = "300000000000000003";
const B = "300000000000000004";
const TZ = "America/Chicago";

const on = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" } }), timezone: TZ };
/** DKP still being tested by officers: item costs are optional until it opens to Everyone. */
const testing = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "officers" } }), timezone: TZ };
const off = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "off" } }), timezone: TZ };
const perChar = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" }, dkp: { spending: "character" } }), timezone: TZ };

let db: Db;
const officer = actorFor(OFFICER, ["officer"], "Olive");
const a = actorFor(A, ["member"], "Ann");
const b = actorFor(B, ["member"], "Bo");
const ids: Record<string, number> = {};

function input(over: Partial<EventInput> = {}): EventInput {
  return { typeId: null, title: "Zladen Raid", description: null, voiceChannelId: null, roleSlots: [], signupCap: null, groupOverrides: {}, startAt: new Date(Date.now() + 3600_000), ...over };
}

async function ledger() {
  return db.select().from(dkpLedger).orderBy(dkpLedger.id);
}

/** Sets up Kill 10 / Hourly 2 / On time 1 on a "World Mob Raid" type, with Zladen's kill worth 25. */
async function values() {
  await ensureStarterPayoutTypes(db);
  const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
  const [type] = await db.insert(eventTemplates).values({ name: "World Mob Raid", mobSpecific: true }).returning();
  ids.type = type!.id;
  await saveEventTypePayouts(db, officer, on, type!.id, [
    { payoutTypeId: p.Kill!, amount: 10 },
    { payoutTypeId: p.Hourly!, amount: 2 },
    { payoutTypeId: p["On time"]!, amount: 1 },
  ]);
  await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: type!.id, payoutTypeId: p.Kill!, amount: 25 }]);
  return p;
}

/** Runs fn as if the event were archived (points count only then), then puts its status back. */
async function asArchived<T>(eventId: number, fn: () => Promise<T>): Promise<T> {
  const { events } = await import("@tn/db");
  const [ev] = await db.select({ status: events.status }).from(events).where(eq(events.id, eventId));
  await db.update(events).set({ status: "archived" }).where(eq(events.id, eventId));
  try {
    return await fn();
  } finally {
    await db.update(events).set({ status: ev!.status }).where(eq(events.id, eventId));
  }
}

/** A running event. `signups` answer Going before it starts, since signups close at the start. */
async function liveEvent(over: Partial<EventInput> = {}, signups: [Actor, number][] = []) {
  const ev = await createEvent(db, officer, on, input({ typeId: ids.type ?? null, mobId: ids.zladen, ...over }));
  for (const [who, characterId] of signups) await setSignup(db, who, on, ev.id, "going", characterId);
  await db.update((await import("@tn/db")).events).set({ startAt: new Date(Date.now() - 60_000) }).where(eq((await import("@tn/db")).events.id, ev.id));
  await startEvent(db, ev.id, TZ);
  return (await getEvent(db, ev.id))!;
}

beforeEach(async () => {
  db = await setupDb();
  for (const [id, name] of [
    [OFFICER, "Olive"],
    [A, "Ann"],
    [B, "Bo"],
  ] as const) {
    await db.insert(members).values({ discordId: id, displayName: name, username: name.toLowerCase(), roles: ["member"] });
  }
  ids.annLow = (await createCharacter(db, a, { name: "Annalt", className: "Cleric", level: 20 })).id;
  ids.annMain = (await createCharacter(db, a, { name: "Annmain", className: "Fighter", level: 50 })).id;
  ids.bo = (await createCharacter(db, b, { name: "Bodru", className: "Druid", level: 45 })).id;
  const [z] = await db.insert(mobs).values({ name: "Zladen", respawnMinutes: 600 }).returning();
  ids.zladen = z!.id;
  const [g] = await db.insert(mobs).values({ name: "Goblin", kind: "general" }).returning();
  ids.goblin = g!.id;
});
afterAll(teardownDb);

describe("values", () => {
  it("has the fixed payouts, once each, and retires older custom ones (moving their values)", async () => {
    await ensureStarterPayoutTypes(db);
    await ensureStarterPayoutTypes(db);
    expect((await listPayoutTypes(db)).map((p) => p.name)).toEqual(["On time", "Hourly", "Kill", "No Kill"]);
    // An older guild with a custom payout of its own: it's retired and its values move over.
    const [camp] = await db.insert(payoutTypes).values({ name: "Camp hour", trigger: "hourly", sortOrder: 9 }).returning();
    await db.update(payoutTypes).set({ active: false }).where(eq(payoutTypes.name, "Hourly"));
    const [type] = await db.insert(eventTemplates).values({ name: "Camp" }).returning();
    await db.insert(eventTypePayouts).values({ eventTypeId: type!.id, payoutTypeId: camp!.id, amount: 4 });
    await ensureStarterPayoutTypes(db);
    const list = await listPayoutTypes(db);
    expect(list.map((p) => p.name)).toEqual(["On time", "Hourly", "Kill", "No Kill"]);
    const hourly = list.find((p) => p.trigger === "hourly")!;
    expect(hourly.id).toBe(camp!.id); // the active one is kept, under the fixed name
    expect((await db.select().from(eventTypePayouts).where(eq(eventTypePayouts.eventTypeId, type!.id))).map((r) => [r.payoutTypeId, r.amount])).toEqual([[camp!.id, 4]]);
  });

  it("keeps mob values to raid mobs and to payouts that apply to the event type", async () => {
    const p = await values();
    await expect(saveMobPayoutValues(db, officer, on, ids.goblin!, [])).rejects.toThrow(/raid mobs/);
    // Removing Kill from the event type drops Zladen's kill value too.
    await saveEventTypePayouts(db, officer, on, ids.type!, [{ payoutTypeId: p.Hourly!, amount: 2 }]);
    await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: ids.type!, payoutTypeId: p.Kill!, amount: 99 }]);
    const left = await db.execute(sql`select count(*)::int as n from mob_payout_values`);
    expect((left as unknown as { n: number }[])[0]!.n).toBe(0);
    // Event types that aren't mob specific take no mob values, and their events pay the type's amount.
    const [farm] = await db.insert(eventTemplates).values({ name: "Item Farming" }).returning();
    await saveEventTypePayouts(db, officer, on, farm!.id, [{ payoutTypeId: p.Kill!, amount: 4 }]);
    await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: farm!.id, payoutTypeId: p.Kill!, amount: 50 }]);
    const left2 = await db.execute(sql`select count(*)::int as n from mob_payout_values`);
    expect((left2 as unknown as { n: number }[])[0]!.n).toBe(0);
  });
});

describe("mob values", () => {
  it("follows the event type's amount unless the mob is given a different one", async () => {
    const p = await values(); // Zladen's kill is 25, the type's is 10
    const z = () => db.select().from(mobPayoutValues).where(eq(mobPayoutValues.mobId, ids.zladen!));
    expect((await z()).map((r) => r.amount)).toEqual([25]);
    // Saving the default (10) or blank puts it back on the event type's amount.
    await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: ids.type!, payoutTypeId: p.Kill!, amount: 10 }, { eventTypeId: ids.type!, payoutTypeId: p.Hourly!, amount: 2 }]);
    expect(await z()).toHaveLength(0);
  });
});

describe("hourly role values per mob", () => {
  it("spawn window roles are editable only on raid mobs with a variance, with an audit entry per value", async () => {
    const tracking = (await listHourlyRoles(db)).find((r) => r.name === "Tracking")!;
    const set = (actor: typeof officer, mobId: number, perHour: number | null) => saveMobHourlyRoleValues(db, actor, on, mobId, [{ roleId: tracking.id, perHour, maxHours: null, maxCount: null, instructions: null, disabled: false }]);
    const [noVar] = await db.select().from(mobs).where(eq(mobs.id, ids.zladen!));
    expect(hasSpawnWindow(noVar!)).toBe(false);
    await expect(set(officer, ids.zladen!, 6)).rejects.toThrow(/variance/);
    await db.update(mobs).set({ varianceMinutes: 60 }).where(eq(mobs.id, ids.zladen!));
    await expect(set(a, ids.zladen!, 6)).rejects.toThrow();
    expect((await set(officer, ids.zladen!, 6)).changed).toBe(1);
    expect((await set(officer, ids.zladen!, 6)).changed).toBe(0);
    expect((await listHourlyRoleMobValues(db)).map((v) => [v.mobId, v.perHour])).toEqual([[ids.zladen, 6]]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.action, "mob_hourly_role.changed"));
    expect(rows.map((r) => r.summary)).toEqual(["Olive changed Zladen's Tracking value: DKP per hour role default → 6"]);
    // Cleared again, the mob follows the role and its row is gone.
    expect((await set(officer, ids.zladen!, null)).changed).toBe(1);
    expect(await listHourlyRoleMobValues(db)).toEqual([]);
    await db.update(mobs).set({ varianceMinutes: 30 }).where(eq(mobs.id, ids.goblin!));
    await expect(set(officer, ids.goblin!, 6)).rejects.toThrow(/variance/);
  });
});

describe("event awards", () => {
  it("pays the final check of an ended raid like any hourly one", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A], 1);
    const now = new Date(ev.startAt.getTime() + 31 * 60_000);
    expect((await controlRaid(db, officer, on, ev.id, "end", now)).final).toEqual({ idx: 1, label: "Hour 1" });
    const [final] = await pendingKills(db, ev.id);
    await recordKillVoice(db, final!.id, [A], false);
    await settleEvent(db, on, ev.id);
    expect((await ledger()).map((r) => r.label)).toEqual(["On time", "Hourly: Hour 1"]);
    // Nothing more comes after it.
    expect(nextEventStep({ ...(await getEvent(db, ev.id))!, channelId: "1", panelMessageId: "2", threadId: "3" }, { events: on.settings.events }, 2, new Date(ev.startAt.getTime() + 125 * 60_000))?.kind).not.toBe("tick");
  });

  it("pays On time, hourly and kills to the character attending, and only the difference when attendance changes", async () => {
    await values();
    const ev = await liveEvent({}, [[b, ids.bo!]]);
    await recordTick(db, ev.id, 0, [A, B], 2);
    await settleEvent(db, on, ev.id);
    // Ann has no signup: her highest-level character gets it.
    let rows = await ledger();
    expect(rows.map((r) => [r.characterId, r.amount, r.label])).toEqual([
      [ids.annMain, 1, "On time"],
      [ids.bo, 1, "On time"],
    ]);
    // Values change after the start: this event keeps its snapshot.
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
    await saveEventTypePayouts(db, officer, on, ids.type!, [
      { payoutTypeId: p.Kill!, amount: 1000 },
      { payoutTypeId: p.Hourly!, amount: 2 },
      { payoutTypeId: p["On time"]!, amount: 1 },
    ]);
    const kill = await recordKill(db, officer, on, ev);
    expect(kill.mobName).toBe("Zladen");
    await settleEvent(db, on, ev.id);
    expect((await ledger()).length).toBe(2); // voice not read yet
    await recordKillVoice(db, kill.tick.id, [A], false);
    await settleEvent(db, on, ev.id);
    rows = await ledger();
    expect(rows.at(-1)).toMatchObject({ characterId: ids.annMain, amount: 25, label: "Kill: Zladen" });
    // Running it again writes nothing.
    expect((await settleEvent(db, on, ev.id))!.written).toBe(0);
    // Bo adds himself to the kill; Ann removes herself from On time.
    const ticks = (await db.query.eventTicks.findMany({ where: (t, { eq }) => eq(t.eventId, ev.id) })).sort((x, y) => x.idx - y.idx);
    await setTickAttendance(db, b, on, ev.id, B, ticks.map((t) => t.id));
    await setTickAttendance(db, a, on, ev.id, A, [kill.tick.id]);
    await settleEvent(db, on, ev.id);
    const bal = await asArchived(ev.id, () => allBalances(db));
    expect(bal.byCharacter.get(ids.annMain!)!.balance).toBe(25);
    expect(bal.byCharacter.get(ids.bo!)!.balance).toBe(26);
    expect((await ledger()).filter((r) => r.amount < 0)).toHaveLength(1);
  });

  /** Each member's total from the attendance grid's numbers, the way the event page adds them up. */
  async function gridTotals(eventId: number) {
    const view = (await eventView(db, eventId))!;
    const w = (await attendanceWorth(db, view.event))!;
    const out: Record<string, number> = { ...w.hand };
    for (const t of view.ticks) for (const p of t.attendees) out[p.memberId] = (out[p.memberId] ?? 0) + w.ticks[t.id]!;
    for (const id of new Set(view.ticks.flatMap((t) => t.attendees.map((p) => p.memberId)))) out[id] = out[id]! + w.everyone.reduce((n, e) => n + e.amount, 0);
    return Object.fromEntries(Object.entries(out).filter(([, n]) => n));
  }
  async function pageTotals(eventId: number) {
    const out: Record<string, number> = {};
    for (const t of (await eventDkp(db, (await getEvent(db, eventId))!)).totals) out[t.memberId] = (out[t.memberId] ?? 0) + t.total;
    return Object.fromEntries(Object.entries(out).filter(([, n]) => n));
  }

  it("locks its values when it starts; each week of a weekly raid locks its own", async () => {
    const p = await values();
    const week1 = await liveEvent({ title: "Weekly", repeatWeekly: true });
    await recordTick(db, week1.id, 0, [A], 1);
    await recordKill(db, officer, on, week1, "Zladen");
    const [k1] = await pendingKills(db, week1.id);
    await recordKillVoice(db, k1!.id, [A], false);
    // Values change while it waits to archive: On time 1 → 4, Zladen's kill 25 → 40.
    await saveEventTypePayouts(db, officer, on, ids.type!, [
      { payoutTypeId: p.Kill!, amount: 10 },
      { payoutTypeId: p.Hourly!, amount: 2 },
      { payoutTypeId: p["On time"]!, amount: 4 },
    ]);
    await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: ids.type!, payoutTypeId: p.Kill!, amount: 40 }]);
    await autoCloseEvent(db, week1.id);
    await archiveWithAwards(db, on, week1.id);
    expect((await allBalances(db)).byMember.get(A)!.balance).toBe(26);
    // Next week's raid was made when this one started; it takes the values at its own start.
    const [week2] = await db.select().from(events).where(and(eq(events.seriesId, week1.seriesId!), eq(events.status, "scheduled")));
    await db.update(events).set({ startAt: new Date(Date.now() - 60_000) }).where(eq(events.id, week2!.id));
    await startEvent(db, week2!.id, TZ);
    await recordTick(db, week2!.id, 0, [A], 1);
    await autoCloseEvent(db, week2!.id);
    await archiveWithAwards(db, on, week2!.id);
    expect((await allBalances(db)).byMember.get(A)!.balance).toBe(30);
  });

  it("attendance grid values add up to the event's awards, before and after archiving", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B], 2);
    const h1 = await recordTick(db, ev.id, 1, [B], 1);
    const kill = await recordKill(db, officer, on, ev);
    await recordKillVoice(db, kill.tick.id, [A], false);
    await setCheckBonus(db, officer, on, ev.id, "all", { kind: "multiplier", value: 1.5, why: "Good raid" });
    await setCheckBonus(db, officer, on, ev.id, "1", { kind: "flat", value: 5, why: "Good raid" });
    await awardManual(db, officer, on, ev.id, { payoutTypeId: null, amount: 4, memberIds: [B] });
    const w = (await attendanceWorth(db, (await getEvent(db, ev.id))!))!;
    expect(w.ticks[h1!.tick.id]).toBe(2 + 5);
    expect(w.ticks[kill.tick.id]).toBe(38);
    expect(await gridTotals(ev.id)).toEqual({ [A]: 2 + 38, [B]: 2 + 7 + 4 });
    expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
    expect(w.recorded).toBeNull();
    await archiveWithAwards(db, on, ev.id);
    expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
    // The audit feed gets one line per character with their total, not one per checkpoint.
    const auto = await db.select().from(dkpLedger).where(and(eq(dkpLedger.eventId, ev.id), eq(dkpLedger.reason, "payout")));
    expect(auto.length).toBeGreaterThan(2);
    const totalOf = (m: string) => auto.filter((r) => r.memberId === m).reduce((n, r) => n + r.amount, 0);
    const said = (await db.select().from(auditLog).where(eq(auditLog.action, "dkp.award"))).map((r) => r.summary).sort();
    const when = formatDate(ev.startAt, TZ);
    expect(said).toEqual([`${ev.title} (${when}): +${totalOf(A)} to Annmain`, `${ev.title} (${when}): +${totalOf(B)} to Bodru`].sort());
    // Archived: the amounts written, per member and checkpoint.
    const [t0] = (await eventView(db, ev.id))!.ticks;
    expect((await attendanceWorth(db, (await getEvent(db, ev.id))!))!.recorded).toEqual({ [A]: { [t0!.id]: 2, [kill.tick.id]: 38 }, [B]: { [t0!.id]: 2, [h1!.tick.id]: 7 } });
  });

  it("attendance grid has no values when none were paid", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A], 1);
    expect(await gridTotals(ev.id)).toEqual({ [A]: 1 });
    await autoCloseEvent(db, ev.id);
    expect(await gridTotals(ev.id)).toEqual({ [A]: 1 });
    expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
    await archiveWithAwards(db, off, ev.id);
    expect(await attendanceWorth(db, (await getEvent(db, ev.id))!)).toBeNull();
  });

  it("a deleted checkpoint takes its attendance and points with it, and the bot doesn't take it again", async () => {
    await values();
    const ev = await liveEvent();
    await db.update(events).set({ startAt: new Date(Date.now() - 90 * 60_000), channelId: "1", panelMessageId: "1", threadId: "1" }).where(eq(events.id, ev.id));
    const t0 = await recordTick(db, ev.id, 0, [A], 1);
    const t1 = await recordTick(db, ev.id, 1, [A, B], 2);
    await setCheckBonus(db, officer, on, ev.id, "1", { kind: "flat", value: 5, why: "Good raid" });
    await expect(deleteCheckpoint(db, a, on, t1!.tick.id)).rejects.toThrow(/officers/);
    await deleteCheckpoint(db, officer, on, t1!.tick.id);
    expect(await gridTotals(ev.id)).toEqual({ [A]: 1 });
    let now = (await getEvent(db, ev.id))!;
    expect(now.bonuses).toEqual({});
    const next = async () => nextEventStep(now, on.settings, timedTickCount((await eventView(db, ev.id))!.ticks, now));
    expect((await next())?.kind).not.toBe("tick"); // Hour 2 isn't due yet, and Hour 1 stays gone
    expect((await bonusChecks(db, now)).map((c) => c.idx).slice(0, 2)).toEqual([0, 2]);
    await db.update(events).set({ startAt: new Date(Date.now() - 125 * 60_000) }).where(eq(events.id, ev.id));
    now = (await getEvent(db, ev.id))!;
    expect(await next()).toMatchObject({ kind: "tick", idx: 2 });
    await archiveWithAwards(db, on, ev.id);
    await expect(deleteCheckpoint(db, officer, on, t0!.tick.id)).rejects.toThrow(/over/);
  });

  it("a deleted No Kill checkpoint takes its points with it", async () => {
    await values();
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
    await saveEventTypePayouts(db, officer, on, ids.type!, [{ payoutTypeId: p["No Kill"]!, amount: 7 }, { payoutTypeId: p["On time"]!, amount: 1 }]);
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A], 1);
    const miss = await recordNoKill(db, officer, on, ev);
    await recordKillVoice(db, miss.tick.id, [A], false);
    expect(await pageTotals(ev.id)).toEqual({ [A]: 8 });
    expect(await gridTotals(ev.id)).toEqual({ [A]: 8 });
    await deleteCheckpoint(db, officer, on, miss.tick.id);
    expect(await pageTotals(ev.id)).toEqual({ [A]: 1 });
    expect(await gridTotals(ev.id)).toEqual({ [A]: 1 });
  });

  it("remembers who was changed by hand, and by whom", async () => {
    await values();
    const ev = await liveEvent();
    const t = (await recordTick(db, ev.id, 0, [A], 1))!.tick.id;
    const tick = async () => (await eventView(db, ev.id))!.ticks[0]!;
    const sources = async () => (await tick()).attendees.map((x) => [x.memberId, x.source]);
    await setTickAttendance(db, a, on, ev.id, A, [], [t]);
    expect((await tick()).takenOff).toEqual({ [A]: "self" });
    // Back on: as the bot recorded it.
    await setTickAttendance(db, a, on, ev.id, A, [t], [t]);
    expect((await tick()).takenOff).toEqual({});
    expect(await sources()).toEqual([[A, "voice"]]);
    await setTickAttendance(db, officer, on, ev.id, A, [], [t]);
    expect((await tick()).takenOff).toEqual({ [A]: "officer" });
    // Added by hand, then taken off again: nothing left to note.
    await setTickAttendance(db, b, on, ev.id, B, [t], [t]);
    expect(await sources()).toEqual([[B, "self"]]);
    await setTickAttendance(db, b, on, ev.id, B, [], [t]);
    expect((await tick()).takenOff).toEqual({ [A]: "officer" });
  });

  it("records a kill only where one pays", async () => {
    await values();
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
    const ev = await liveEvent();
    expect(await eventKills(db, ev)).toMatchObject({ pays: true });
    // This mob's kill is worth nothing for the type.
    await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: ids.type!, payoutTypeId: p.Kill!, amount: 0 }]);
    const zero = await liveEvent();
    expect(await eventKills(db, zero)).toMatchObject({ pays: false });
    await expect(recordKill(db, officer, on, zero)).rejects.toThrow(/configured DKP payout/);
    // The type has no Kill payout.
    await saveEventTypePayouts(db, officer, on, ids.type!, [{ payoutTypeId: p["On time"]!, amount: 1 }]);
    const none = await liveEvent();
    expect(await eventKills(db, none)).toEqual({ pays: false, mobs: [] });
    await expect(recordKill(db, officer, on, none)).rejects.toThrow(/configured DKP payout/);
    expect((await eventView(db, none.id))!.ticks).toHaveLength(0);
  });

  it("awards individuals as adjustments that count right away, justified by the channel name", async () => {
    await values();
    const ev = await liveEvent({}, [[a, ids.annLow!]]);
    await expect(adjustForEvent(db, a, on, ev.id, [B], 5, "Scouting")).rejects.toThrow(/officers/i);
    await expect(adjustForEvent(db, officer, on, ev.id, [B], 5, "  ")).rejects.toThrow(/justification/);
    const r = await adjustForEvent(db, officer, on, ev.id, [A, B, B], -5, " Left  early ");
    expect(r).toMatchObject({ count: 2, amount: -5 });
    expect(r.justification).toMatch(/^[a-z]{3}-\d+-zladen-raid: Left early$/);
    expect((await ledger()).map((x) => [x.memberId, x.characterId, x.amount, x.label, x.note, x.eventId, x.forEventId])).toEqual([
      [A, ids.annLow, -5, "Adjustment", r.justification, null, ev.id],
      [B, ids.bo, -5, "Adjustment", r.justification, null, ev.id],
    ]);
    expect((await allBalances(db)).byMember.get(B)!.balance).toBe(-5);
    // The event's page lists each one with who gave it, and removing one gives the DKP back right away.
    const listed = (await eventDkp(db, ev)).manual;
    expect(listed.map((m) => [m.memberName, m.amount, m.note, m.byName, m.reversed])).toEqual(expect.arrayContaining([["Bo", -5, r.justification, officer.name, false]]));
    expect(listed).toHaveLength(2);
    await reverseManual(db, officer, on, listed.find((m) => m.memberName === "Bo")!.id);
    expect((await eventDkp(db, ev)).manual.filter((m) => !m.reversed)).toHaveLength(1);
    expect((await allBalances(db)).byMember.get(B)!.balance).toBe(0);
  });

  it("a single checkpoint can be changed without touching ones the page didn't show", async () => {
    await values();
    const ev = await liveEvent();
    const t0 = await recordTick(db, ev.id, 0, [], 0);
    await recordTick(db, ev.id, 1, [A], 1);
    const mine = async () => (await eventView(db, ev.id))!.ticks.filter((t) => t.attendees.some((p) => p.memberId === A)).map((t) => t.idx);
    await setTickAttendance(db, a, on, ev.id, A, [t0!.tick.id], [t0!.tick.id]);
    expect(await mine()).toEqual([0, 1]);
    await setTickAttendance(db, a, on, ev.id, A, [], [t0!.tick.id]);
    expect(await mine()).toEqual([1]);
    await expect(setTickAttendance(db, a, on, ev.id, A, [999999], [999999])).rejects.toThrow(/no longer/);
    await archiveWithAwards(db, on, ev.id);
    await expect(setTickAttendance(db, a, on, ev.id, A, [t0!.tick.id], [t0!.tick.id])).rejects.toThrow(/over/);
  });

  it("an hourly raid that started with the old No kill still pays it at close, untouched by check bonuses", async () => {
    const p = await values();
    const ev = await liveEvent();
    // Its values were locked in before No kill was retired.
    const [old] = await db.insert(payoutTypes).values({ name: "No kill (old)", trigger: "no_kill", active: false }).returning();
    const snap = await currentValues(db, ids.type!);
    await db.update(events).set({ payoutRule: { ...snap, payouts: [...snap.payouts, { id: old!.id, name: "No kill", trigger: "no_kill", recipients: "voice", amount: 3 }] } }).where(eq(events.id, ev.id));
    await recordTick(db, ev.id, 0, [A], 1);
    await setCheckBonus(db, officer, on, ev.id, "all", { kind: "multiplier", value: 2, why: "Good raid" });
    await autoCloseEvent(db, ev.id);
    await settleEvent(db, on, ev.id);
    // On time 1×2, No kill 3.
    expect((await asArchived(ev.id, () => allBalances(db))).byMember.get(A)!.balance).toBe(5);
    void p;
  });

  describe("single award raids", () => {
    /** A batphone raid for Zladen whose type pays Kill 10 (Zladen 25) and No Kill 4; On time is set too but can't pay. */
    async function batphoneRaid() {
      await ensureStarterPayoutTypes(db);
      const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
      const ev = (await popMob(db, officer, on, "Zladen", true)).event!;
      expect(ev.singleAward).toBe(true);
      await saveEventTypePayouts(db, officer, on, ev.templateId!, [
        { payoutTypeId: p.Kill!, amount: 10 },
        { payoutTypeId: p["No Kill"]!, amount: 4 },
        { payoutTypeId: p["On time"]!, amount: 1 },
        { payoutTypeId: p.Hourly!, amount: 2 },
      ]);
      await saveMobPayoutValues(db, officer, on, ids.zladen!, [{ eventTypeId: ev.templateId!, payoutTypeId: p.Kill!, amount: 25 }]);
      await startEvent(db, ev.id, TZ);
      return (await getEvent(db, ev.id))!;
    }
    const balance = async (eventId: number, who: string) => (await asArchived(eventId, () => allBalances(db))).byMember.get(who)?.balance ?? 0;

    it("counts an item recorded again for the same person, and words the alert", async () => {
      const ev = await batphoneRaid();
      const first = await addEventLoot(db, a, on, ev.id, "Robe", "Annmain", undefined, 10);
      expect(await earlierSameLoot(db, first.loot)).toBe(0);
      expect(duplicateLootAlert(first.loot, 0)).toBeNull();
      // Someone else's item of the same name is not a repeat.
      const other = await addEventLoot(db, a, on, ev.id, "Robe", "Bodru", undefined, 10);
      expect(await earlierSameLoot(db, other.loot)).toBe(0);
      const second = await addEventLoot(db, b, on, ev.id, "robe", "Annmain", undefined, 10);
      expect(await earlierSameLoot(db, second.loot)).toBe(1);
      const alert = duplicateLootAlert(second.loot, 1)!;
      expect(alert.ping).toEqual([A, B]);
      expect(alert.text).toContain(`<@${A}> <@${B}> **${second.loot.name}** is now recorded twice for Annmain`);
      expect(alert.text).toContain("/event item delete");
      // The winner entering their own repeat is pinged once.
      const third = await addEventLoot(db, a, on, ev.id, "Robe", "Annmain", undefined, 10);
      expect(await earlierSameLoot(db, third.loot)).toBe(2);
      expect(duplicateLootAlert(third.loot, 2)).toMatchObject({ ping: [A] });
      expect(duplicateLootAlert(third.loot, 2)!.text).toContain("3 times");
    });

    it("pays Kill or No Kill once to everyone on the rolling attendance, as it's marked, and can be switched", async () => {
      const ev = await batphoneRaid();
      await recordTick(db, ev.id, 0, [A], 1);
      // Nothing is decided while it runs, and an item decides nothing.
      expect(await singleAward(db, ev, await currentValues(db, ev.templateId))).toMatchObject({ outcome: "open", awards: [], ifKill: 25, ifNoKill: 4 });
      const loot = await addEventLoot(db, officer, testing, ev.id, "Robe", "Annmain");
      expect(loot.todRecorded).toBe(false);
      expect(await gridTotals(ev.id)).toEqual({});
      expect((await getEvent(db, ev.id))!.endedAt).toBeNull();
      // Any applicant or member can mark it; someone outside the guild can't.
      await expect(setSingleOutcome(db, actorFor("999999999999999999", [], "Stranger"), on, ev, "kill")).rejects.toThrow(/applicants and members/);
      await expect(recordKill(db, officer, on, ev)).rejects.toThrow(/Kill or No Kill/);
      // Kill: voice is read once more (Bo joined late) and the raid ends.
      expect(await setSingleOutcome(db, actorFor(A, ["applicant"], "Ann"), on, ev, "kill")).toMatchObject({ changed: true, read: true, word: "Kill", from: null });
      const [read] = await pendingKills(db, ev.id);
      await recordKillVoice(db, read!.id, [B], false);
      let now = (await getEvent(db, ev.id))!;
      expect(now).toMatchObject({ outcome: "kill" });
      expect(now.endedAt).not.toBeNull();
      expect(rollingAttendance((await eventView(db, ev.id))!.ticks).map((x) => x.memberId).sort()).toEqual([A, B]);
      expect(await gridTotals(ev.id)).toEqual({ [A]: 25, [B]: 25 });
      expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
      expect(await setSingleOutcome(db, officer, on, now, "kill")).toMatchObject({ changed: false });
      await settleEvent(db, on, ev.id);
      expect([await balance(ev.id, A), await balance(ev.id, B)]).toEqual([25, 25]);
      expect((await ledger()).filter((r) => r.reason === "payout").map((r) => r.label)).toEqual(["Kill", "Kill"]);
      // Pressed by mistake: No Kill switches it, with no second voice read, also after the close.
      expect(await setSingleOutcome(db, officer, on, now, "no_kill")).toMatchObject({ changed: true, read: false, word: "No Kill", from: "Kill" });
      expect(await gridTotals(ev.id)).toEqual({ [A]: 4, [B]: 4 });
      await autoCloseEvent(db, ev.id);
      now = (await getEvent(db, ev.id))!;
      await setSingleOutcome(db, officer, on, now, "kill");
      await settleEvent(db, on, ev.id);
      expect([await balance(ev.id, A), await balance(ev.id, B)]).toEqual([25, 25]);
      expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
    });

    it("pays No Kill to everyone when it closes without being marked", async () => {
      const ev = await batphoneRaid();
      await recordTick(db, ev.id, 0, [A], 1);
      // Zladen has no spawn variance; a single award raid takes its time of death anyway.
      const tod = await recordTod(db, b, on, "Zladen");
      expect(tod.todRecorded).toBe(true);
      const [t] = await pendingKills(db, ev.id);
      await recordKillVoice(db, t!.id, [A, B], false);
      expect(await gridTotals(ev.id)).toEqual({}); // still open: an item can come until it closes
      await setCheckBonus(db, officer, on, ev.id, "all", { kind: "multiplier", value: 2, why: "Good raid" });
      expect(await bonusChecks(db, (await getEvent(db, ev.id))!)).toEqual([]);
      await autoCloseEvent(db, ev.id);
      expect(await gridTotals(ev.id)).toEqual({ [A]: 8, [B]: 8 });
      await setCheckBonus(db, officer, on, ev.id, "all", { kind: "flat", value: 5, why: "Good raid" });
      expect(await gridTotals(ev.id)).toEqual({ [A]: 9, [B]: 9 });
      expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
      expect((await archiveWithAwards(db, on, ev.id))!.written).toBe(4);
      expect((await allBalances(db)).byMember.get(B)!.balance).toBe(9);
      const rec = (await attendanceWorth(db, (await getEvent(db, ev.id))!))!.recorded!;
      expect(Object.values(rec[A]!).reduce((n, x) => n + x, 0)).toBe(9);
    });

    it("members go on or off the one attendance list, and it stops reading voice after the death", async () => {
      const ev = await batphoneRaid();
      await db.update(events).set({ channelId: "1", panelMessageId: "1", threadId: "1", todNoteAt: new Date() }).where(eq(events.id, ev.id));
      await recordTick(db, ev.id, 0, [A], 1);
      await setRollingAttendance(db, b, on, ev.id, B, true);
      await setRollingAttendance(db, b, on, ev.id, B, true); // already there: nothing changes
      expect(rollingAttendance((await eventView(db, ev.id))!.ticks).map((x) => [x.memberId, x.source])).toEqual([[A, "voice"], [B, "self"]]);
      await recordTod(db, b, on, "Zladen");
      const [t] = await pendingKills(db, ev.id);
      await recordKillVoice(db, t!.id, [A, B], false);
      // Off means off every voice read; back on restores what the bot found.
      await setRollingAttendance(db, a, on, ev.id, A, false);
      expect(rollingAttendance((await eventView(db, ev.id))!.ticks).map((x) => x.memberId)).toEqual([B]);
      await setRollingAttendance(db, a, on, ev.id, A, true);
      expect(rollingAttendance((await eventView(db, ev.id))!.ticks).map((x) => [x.memberId, x.source])).toEqual([[A, "voice"], [B, "voice"]]);
      await expect(setRollingAttendance(db, a, on, ev.id, B, false)).rejects.toThrow(/officers/);
      // The death was recorded half an hour in; two hours in, the raid takes no hourly check.
      expect((await getEvent(db, ev.id))!.endedAt).not.toBeNull();
      await db.update(events).set({ startAt: new Date(Date.now() - 125 * 60_000), endedAt: new Date(Date.now() - 95 * 60_000) }).where(eq(events.id, ev.id));
      const now = (await getEvent(db, ev.id))!;
      expect(nextEventStep(now, on.settings, timedTickCount((await eventView(db, ev.id))!.ticks, now))?.kind).not.toBe("tick");
    });

    it("a raid that started with only the old No kill value still pays it as No Kill", async () => {
      const ev = await batphoneRaid();
      const [old] = await db.insert(payoutTypes).values({ name: "No kill (old)", trigger: "no_kill", active: false }).returning();
      const snap = await currentValues(db, ev.templateId);
      await db.update(events).set({ payoutRule: { ...snap, payouts: [...snap.payouts.filter((x) => x.trigger !== "tod"), { id: old!.id, name: "No kill", trigger: "no_kill", recipients: "voice", amount: 3 }] } }).where(eq(events.id, ev.id));
      await recordTick(db, ev.id, 0, [A], 1);
      await autoCloseEvent(db, ev.id);
      await settleEvent(db, on, ev.id);
      expect(await balance(ev.id, A)).toBe(3);
      expect((await ledger()).map((r) => r.label)).toEqual(["No Kill"]);
    });

    it("moves old No kill values to No Kill for single award types only", async () => {
      await ensureStarterPayoutTypes(db);
      const [single] = await db.insert(eventTemplates).values({ name: "Single Raid Event", singleAward: true }).returning();
      const [hourly] = await db.insert(eventTemplates).values({ name: "Hourly Raid" }).returning();
      const [old] = await db.insert(payoutTypes).values({ name: "Old no kill", trigger: "no_kill", sortOrder: 3 }).returning();
      await db.insert(eventTypePayouts).values([{ eventTypeId: single!.id, payoutTypeId: old!.id, amount: 6 }, { eventTypeId: hourly!.id, payoutTypeId: old!.id, amount: 6 }]);
      await ensureStarterPayoutTypes(db);
      const list = await listPayoutTypes(db);
      expect(list.map((x) => x.name)).toEqual(["On time", "Hourly", "Kill", "No Kill"]);
      const noKill = list.find((x) => x.trigger === "tod")!.id;
      const rows = await db.select().from(eventTypePayouts).where(eq(eventTypePayouts.payoutTypeId, noKill));
      expect(rows.map((r) => [r.eventTypeId, r.amount])).toEqual([[single!.id, 6]]);
    });
  });

  it("puts bonuses on one check or all of them, one per check", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B], 2);
    await recordTick(db, ev.id, 1, [A], 1);
    const kill = await recordKill(db, officer, on, ev);
    await recordKillVoice(db, kill.tick.id, [A, B], false);
    const totals = async () => Object.fromEntries((await eventDkp(db, (await getEvent(db, ev.id))!)).totals.map((t) => [t.memberId, t.total]));
    expect(await totals()).toEqual({ [A]: 1 + 2 + 25, [B]: 1 + 25 });

    // Flat on all pays at every check, also ones taken later.
    const all = await setCheckBonus(db, officer, on, ev.id, "all", { kind: "flat", value: 5, why: "Good raid" });
    expect(all.lines.map((l) => [l.name, l.base, l.pays])).toEqual(expect.arrayContaining([["On time", 1, 6], ["Hourly", 2, 7], ["Kill", 25, 30]]));
    await recordTick(db, ev.id, 2, [B], 1);
    expect(await totals()).toEqual({ [A]: 28 + 15, [B]: 26 + 2 + 15 });

    // A check's own bonus replaces the one on all checks; a label works as well as a key.
    const one = await setCheckBonus(db, officer, on, ev.id, "Hour 1", { kind: "multiplier", value: 1.3, why: "Good raid" });
    expect(one).toMatchObject({ label: "Hour 1", check: { base: 2, pays: 3, people: 1 } });
    expect(await totals()).toEqual({ [A]: 28 + 10 + 1, [B]: 43 });
    const checks = await bonusChecks(db, (await getEvent(db, ev.id))!);
    expect(checks.find((c) => c.label === "Hour 3")).toMatchObject({ people: null, bonus: null });
    expect(checks.find((c) => c.label === "Hour 1")!.bonus).toMatchObject({ kind: "multiplier", value: 1.3 });

    // The Remove Bonus button of an older message leaves a newer bonus alone.
    await expect(setCheckBonus(db, officer, on, ev.id, "1", null, { kind: "flat", value: 9 })).rejects.toThrow(/already changed/);
    // Removing it falls back to the one on all checks.
    expect((await setCheckBonus(db, officer, on, ev.id, "1", null)).check).toMatchObject({ pays: 7, inherited: { kind: "flat", value: 5 } });
    await expect(setCheckBonus(db, officer, on, ev.id, "1", null)).rejects.toThrow(/no bonus on Hour 1/);

    // A removed kill takes its bonus with it, so the next kill starts clean.
    await setCheckBonus(db, officer, on, ev.id, "100", { kind: "flat", value: 9, why: "Good raid" });
    await removeKill(db, officer, on, kill.tick.id);
    expect((await getEvent(db, ev.id))!.bonuses).toEqual({ all: { kind: "flat", value: 5, why: "Good raid", by: officer.discordId, byName: officer.name, at: expect.any(String) } });

    await archiveWithAwards(db, on, ev.id);
    expect((await allBalances(db)).byMember.get(B)!.balance).toBe(1 + 2 + 10);
    expect((await ledger()).filter((r) => r.label === "Bonus: On time")).toHaveLength(2);
    await expect(setCheckBonus(db, officer, on, ev.id, "all", null)).rejects.toThrow(/archived/);
  });

  it("limits check bonuses to officers and valid values", async () => {
    await values();
    const ev = await liveEvent();
    const flat = { kind: "flat" as const, value: 5, why: "Good raid" };
    await expect(setCheckBonus(db, a, on, ev.id, "all", flat)).rejects.toThrow(/Only officers/);
    // Being the event's creator isn't enough.
    await db.update(events).set({ createdBy: A }).where(eq(events.id, ev.id));
    await expect(setCheckBonus(db, a, on, ev.id, "all", flat)).rejects.toThrow(/Only officers/);
    await expect(setCheckBonus(db, officer, off, ev.id, "all", flat)).rejects.toThrow(/isn't turned on/);
    await expect(setCheckBonus(db, officer, on, ev.id, "nope", flat)).rejects.toThrow(/Pick an attendance check/);
    await expect(setCheckBonus(db, officer, on, ev.id, "all", { kind: "flat", value: 5 })).rejects.toThrow(/justification/);
    await expect(setCheckBonus(db, officer, on, ev.id, "all", { kind: "flat", value: 5, why: "   " })).rejects.toThrow(/justification/);
    await expect(setCheckBonus(db, officer, on, ev.id, "all", { kind: "multiplier", value: 11, why: "Good raid" })).rejects.toThrow(/at most 10/);
    await expect(setCheckBonus(db, officer, on, ev.id, "all", { kind: "flat", value: 0, why: "Good raid" })).rejects.toThrow(/at least 1/);
  });

  it("records kills only from /event kill (not /tod or items), and takes a removed kill back", async () => {
    await values();
    const ev = await liveEvent();
    // Zladen has no variance: /tod and the first item record nothing on the event.
    expect((await recordTod(db, a, on, "Zladen")).todRecorded).toBe(false);
    expect((await addEventLoot(db, officer, testing, ev.id, "Robe", "Bodru")).todRecorded).toBe(false);
    expect(await pendingKills(db, ev.id)).toHaveLength(0);
    expect((await getEvent(db, ev.id))!.todAt).toBeNull();
    const kill = await recordKill(db, officer, on, ev);
    const [k] = await pendingKills(db, ev.id);
    expect(k!.id).toBe(kill.tick.id);
    await recordKillVoice(db, k!.id, [A, B], false);
    await settleEvent(db, on, ev.id);
    expect((await asArchived(ev.id, () => allBalances(db))).byMember.get(B)!.balance).toBe(25);
    await expect(removeKill(db, a, on, k!.id)).rejects.toThrow(/officers/);
    await removeKill(db, officer, on, k!.id);
    await settleEvent(db, on, ev.id);
    expect((await asArchived(ev.id, () => allBalances(db))).byMember.get(B)?.balance ?? 0).toBe(0);
    // A second kill of another raid mob on the same event.
    const [other] = await db.insert(mobs).values({ name: "Vex" }).returning();
    const k2 = await recordKill(db, officer, on, ev, "Vex");
    expect(k2.tick.idx).toBe(100); // the removed kill freed its number
    expect(k2.tick.mobId).toBe(other!.id);
    await expect(recordKill(db, officer, on, ev, "Goblin")).rejects.toThrow(/no mob called/);
  });

  it("pays No Kill for each failed attempt recorded by an officer, next to kills, and never from /tod or items", async () => {
    await values();
    await db.update(mobs).set({ varianceMinutes: 60 }).where(eq(mobs.id, ids.zladen!));
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
    await saveEventTypePayouts(db, officer, on, ids.type!, [{ payoutTypeId: p["No Kill"]!, amount: 7 }, { payoutTypeId: p["On time"]!, amount: 1 }, { payoutTypeId: p.Kill!, amount: 10 }]);
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B], 2);
    const preview = async () => (await eventDkp(db, (await getEvent(db, ev.id))!)).totals.map((t) => [t.characterName, t.total]);
    // A time of death or an item takes no checkpoint and pays nothing.
    expect((await recordTod(db, b, on, "Zladen")).todRecorded).toBe(false);
    const loot = await addEventLoot(db, officer, testing, ev.id, "Robe", "Bodru");
    expect(loot.todRecorded).toBe(false);
    expect(await pendingKills(db, ev.id)).toEqual([]);
    expect(await preview()).toEqual([["Annmain", 1], ["Bodru", 1]]);
    // Two failed attempts, then the kill: each pays whoever is in voice then.
    await expect(recordNoKill(db, a, on, ev)).rejects.toThrow(/officers/);
    const first = await recordNoKill(db, officer, on, ev);
    expect(first.tick).toMatchObject({ kind: "nokill", idx: 200 });
    expect(await preview()).toEqual([["Annmain", 1], ["Bodru", 1]]); // voice not read yet
    await recordKillVoice(db, first.tick.id, [B], false);
    const second = await recordNoKill(db, officer, on, ev);
    await recordKillVoice(db, second.tick.id, [A, B], false);
    expect((await eventView(db, ev.id))!.ticks.map((t) => t.label)).toEqual(["On time", "No Kill 1", "No Kill 2"]);
    const kill = await recordKill(db, officer, on, ev);
    await recordKillVoice(db, kill.tick.id, [A], false);
    expect(await preview()).toEqual([["Annmain", 1 + 7 + 25], ["Bodru", 1 + 7 + 7]]);
    expect(await gridTotals(ev.id)).toEqual(await pageTotals(ev.id));
    await settleEvent(db, on, ev.id);
    expect((await ledger()).filter((r) => r.memberId === B).map((r) => r.label).sort()).toEqual(["No Kill 1", "No Kill 2", "On time"]);
    // Where No Kill has no value, none is recorded.
    await saveEventTypePayouts(db, officer, on, ids.type!, [{ payoutTypeId: p.Kill!, amount: 10 }]);
    const other = await liveEvent({ title: "Another" });
    await expect(recordNoKill(db, officer, on, other)).rejects.toThrow(/No Kill DKP value/);
  });

  it("sets the time of death from the first item for a mob with variance, without a checkpoint", async () => {
    await values();
    await db.update(mobs).set({ varianceMinutes: 60 }).where(eq(mobs.id, ids.zladen!));
    const ev = await liveEvent();
    const loot = await addEventLoot(db, officer, testing, ev.id, "Robe", "Bodru");
    expect(loot.todSet).not.toBeNull();
    expect(loot.todRecorded).toBe(false);
    expect(await pendingKills(db, ev.id)).toEqual([]);
  });

  it("does nothing while the feature is off", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A], 1);
    await settleEvent(db, off, ev.id);
    expect(await ledger()).toHaveLength(0);
    expect((await getEvent(db, ev.id))!.payoutDirtyAt).toBeNull();
    await expect(addEventLoot(db, officer, off, ev.id, "Robe", "Bodru", undefined, 10)).rejects.toThrow(/costs can't be recorded/);
    // Once DKP is open to everyone, no item goes in without a cost of at least 1.
    await expect(addEventLoot(db, officer, on, ev.id, "Robe", "Bodru")).rejects.toThrow(/needs its cost/);
    await expect(addEventLoot(db, officer, on, ev.id, "Robe", "Bodru", undefined, 0)).rejects.toThrow(/from 1 to/);
    expect((await addEventLoot(db, officer, testing, ev.id, "Robe", "Bodru", undefined, 0)).loot.cost).toBe(0);
  });
});

describe("items, hand awards and balances", () => {
  it("charges item costs to the winner, refunds deleted items, and pools or splits balances", async () => {
    await values();
    const ev = await liveEvent();
    await awardManual(db, officer, on, ev.id, { payoutTypeId: null, amount: 40, memberIds: [A] });
    const loot = await addEventLoot(db, officer, on, ev.id, "Robe", "Annalt", undefined, 15);
    const bal = await asArchived(ev.id, () => allBalances(db));
    expect(bal.byMember.get(A)).toEqual({ earned: 40, spent: 15, balance: 25 });
    expect(spendable(on.settings, bal, A, ids.annLow!)).toBe(25);
    expect(spendable(perChar.settings, bal, A, ids.annLow!)).toBe(-15);
    expect(spendable(perChar.settings, bal, A, ids.annMain!)).toBe(40);
    const page = await asArchived(ev.id, () => memberTransactions(db, on.settings, A));
    expect(page.rows.map((r) => [r.source, r.type, r.amount, r.characterName, r.pendingUntil])).toEqual([
      ["item_purchase", "Robe", -15, "Annalt", null],
      ["officer", "Award", 40, "Annmain", null],
    ]);
    await removeEventLoot(db, officer, on, loot.loot.id);
    expect((await asArchived(ev.id, () => allBalances(db))).byMember.get(A)).toEqual({ earned: 40, spent: 0, balance: 40 });
    const manual = (await eventDkp(db, (await getEvent(db, ev.id))!)).manual[0]!;
    await reverseManual(db, officer, on, manual.id);
    await expect(reverseManual(db, officer, on, manual.id)).rejects.toThrow(/already/);
    expect((await asArchived(ev.id, () => allBalances(db))).byMember.get(A)!.balance).toBe(0);
    await expect(awardManual(db, a, on, ev.id, { payoutTypeId: null, amount: 5, memberIds: [A] })).rejects.toThrow(/officers/);
  });

  it("counts points only once the event is archived, with one audit entry per change", async () => {
    await values();
    const audits = async (action: string) => (await db.select().from(auditLog).where(eq(auditLog.action, action))).length;
    // Three event type values and one mob value: one entry each.
    expect(await audits("event_type_payouts.changed")).toBe(3);
    expect(await audits("mob_payouts.changed")).toBe(1);
    const ev = await liveEvent({}, [[b, ids.bo!]]);
    await recordTick(db, ev.id, 0, [A, B], 2);
    await awardManual(db, officer, on, ev.id, { payoutTypeId: null, amount: 5, memberIds: "attendees" });
    expect(await audits("dkp.manual")).toBe(2);
    await addEventLoot(db, officer, on, ev.id, "Robe", "Bodru", undefined, 3);
    // Nothing counts yet: not the hand award, the item, or the On time award.
    let bal = await allBalances(db);
    expect(bal.byMember.get(A)).toBeUndefined();
    expect(bal.byMember.get(B)).toBeUndefined();
    expect((await memberDkp(db, B)).total.balance).toBe(0);
    expect(await ledger()).toHaveLength(3); // the hand awards and the item, no automatic awards yet
    // The event page shows what it comes to so far.
    const page = await eventDkp(db, (await getEvent(db, ev.id))!);
    expect(page.pending).toBe(true);
    expect(page.totals.map((t) => [t.characterName, t.total, t.spent])).toEqual([
      ["Annmain", 6, 0],
      ["Bodru", 6, 3],
    ]);
    await autoCloseEvent(db, ev.id);
    // On time for both.
    expect((await archiveWithAwards(db, on, ev.id))!.written).toBe(2);
    expect((await getEvent(db, ev.id))!.status).toBe("archived");
    expect(await audits("dkp.award")).toBe(2);
    bal = await allBalances(db);
    expect(bal.byMember.get(A)!.balance).toBe(6);
    expect(bal.byMember.get(B)).toEqual({ earned: 6, spent: 3, balance: 3 });
    const after = await eventDkp(db, (await getEvent(db, ev.id))!);
    expect(after.pending).toBe(false);
    expect(after.totals.find((t) => t.characterName === "Bodru")).toMatchObject({ total: 6, spent: 3 });
  });

  it("takes an event's points back when it's deleted, and the ledger stays append-only", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B], 2);
    await settleEvent(db, on, ev.id);
    await addEventLoot(db, officer, on, ev.id, "Robe", "Bodru", undefined, 7);
    await deleteEvent(db, officer, on, ev.id);
    await purgeDeletedEvent(db, ev.id);
    const bal = await allBalances(db);
    expect(bal.byMember.get(A)!.balance).toBe(0);
    expect(bal.byMember.get(B)!.balance).toBe(0);
    const [row] = await ledger();
    await expect(db.update(dkpLedger).set({ amount: 999 }).where(eq(dkpLedger.id, row!.id))).rejects.toThrow();
    await expect(db.delete(dkpLedger).where(eq(dkpLedger.id, row!.id))).rejects.toThrow();
  });

  it("lets officers adjust a character's or member's points with a reason", async () => {
    await expect(adjustDkp(db, a, on, "Annmain", 5, "nice")).rejects.toThrow(/officers/);
    await expect(adjustDkp(db, officer, off, "Annmain", 5, "nice")).rejects.toThrow(/turned on/);
    await expect(adjustDkp(db, officer, on, "Annmain", 5, "  ")).rejects.toThrow(/reason/);
    await expect(adjustDkp(db, officer, on, "Nobody", 5, "x")).rejects.toThrow(/no character or member/);
    const r = await adjustDkp(db, officer, on, "Annalt", -10, "Left early");
    expect(r).toMatchObject({ characterId: ids.annLow, amount: -10, balance: -10 });
    // A member's name goes to their highest-level character.
    const m = await adjustDkp(db, officer, on, "Ann", 30, "Officer bonus");
    expect(m.characterId).toBe(ids.annMain);
    expect(m.balance).toBe(20);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "dkp.adjust"));
    expect(audit[0]!.summary).toContain("Left early");
  });

  it("lists every transaction, pending ones included, and keeps them the same once archived", async () => {
    await values();
    const ev = await liveEvent({}, [[a, ids.annLow!]]);
    await recordTick(db, ev.id, 0, [A, B], 2);
    await recordTick(db, ev.id, 1, [A], 1);
    await setCheckBonus(db, officer, on, ev.id, "0", { kind: "flat", value: 4, why: "Good raid" });
    await setCheckBonus(db, officer, on, ev.id, "1", { kind: "multiplier", value: 2, why: "Good raid" });
    await addEventLoot(db, officer, on, ev.id, "Robe", "Annalt", undefined, 3);
    await adjustDkp(db, officer, on, "Annalt", -10, "Left early");
    await autoCloseEvent(db, ev.id);
    const shape = (rows: Transaction[]) => rows.map((r) => [r.type, r.source, r.multiplier, r.amount, r.characterName, r.event?.id ?? null]).sort((x, y) => String(x).localeCompare(String(y)));
    const before = await memberTransactions(db, on.settings, A);
    expect(shape(before.rows)).toEqual(
      shape([
        { type: "On time", source: "attendance", multiplier: null, amount: 1, characterName: "Annalt", event: { id: ev.id } },
        { type: "On time", source: "bonus", multiplier: null, amount: 4, characterName: "Annalt", event: { id: ev.id } },
        { type: "Hourly: Hour 1", source: "attendance", multiplier: 2, amount: 4, characterName: "Annalt", event: { id: ev.id } },
        { type: "Robe", source: "item_purchase", multiplier: null, amount: -3, characterName: "Annalt", event: { id: ev.id } },
        { type: "Adjustment", source: "officer", multiplier: null, amount: -10, characterName: "Annalt", event: null },
      ] as unknown as Transaction[]),
    );
    // Only the adjustment counts already; the rest waits for the event's archive.
    const archiveAt = ev.startAt.getTime() + on.settings.events.archiveDays * 86_400_000;
    for (const r of before.rows) expect(r.pendingUntil?.getTime() ?? null).toBe(r.event ? archiveAt : null);
    expect((await memberTransactions(db, on.settings, B)).rows.map((r) => r.type)).toEqual(["On time", "On time"]);

    const when = (rows: Transaction[]) => rows.map((r) => `${r.at.toISOString()} ${r.type} ${r.source}`).sort();
    await archiveWithAwards(db, on, ev.id);
    const after = await memberTransactions(db, on.settings, A);
    expect(shape(after.rows)).toEqual(shape(before.rows));
    expect(when(after.rows)).toEqual(when(before.rows));
    expect(after.rows.every((r) => r.pendingUntil === null)).toBe(true);
    expect(after.rows.reduce((n, r) => n + r.amount, 0)).toBe((await memberDkp(db, A)).total.balance);
  });

  it("shows at least two weeks of transactions, and pages through all of them", async () => {
    const day = 86_400_000;
    const now = new Date();
    const add = (n: number, daysAgo: number) =>
      db.insert(dkpLedger).values(Array.from({ length: n }, (_, i) => ({ memberId: A, amount: i + 1, reason: "manual" as const, label: "Adjustment", createdAt: new Date(now.getTime() - daysAgo * day - i * 1000) })));
    await add(3, 20);
    // A quiet fortnight still shows the latest few.
    expect((await memberTransactions(db, on.settings, A, { now })).rows).toHaveLength(3);
    await add(60, 13);
    const recent = await memberTransactions(db, on.settings, A, { now });
    expect(recent.rows).toHaveLength(60);
    expect(recent.total).toBe(63);
    const p1 = await memberTransactions(db, on.settings, A, { page: 1, now });
    const p2 = await memberTransactions(db, on.settings, A, { page: 2, now });
    expect([p1.rows.length, p2.rows.length]).toEqual([TRANSACTIONS_PER_PAGE, 63 - TRANSACTIONS_PER_PAGE]);
    expect(new Set([...p1.rows, ...p2.rows].map((r) => r.key)).size).toBe(63);
    // Past the end gives the last page.
    expect((await memberTransactions(db, on.settings, A, { page: 9, now })).page).toBe(2);
  });

  it("works out 30-day attendance, recent events and recent items", async () => {
    await values();
    const ev1 = await liveEvent({ title: "One" });
    await recordTick(db, ev1.id, 0, [A], 1);
    await addEventLoot(db, officer, on, ev1.id, "Robe", "Annalt", undefined, 3);
    await liveEvent({ title: "Two" });
    const act = await memberActivity(db, A);
    expect(act).toMatchObject({ total: 2, attended: 1, percent: 50 });
    // The roster's figures for everyone match each member's own.
    const all = await allAttendance(db);
    expect(all.total).toBe(2);
    expect(all.byMember.get(A)).toEqual({ attended: 1, percent: 50 });
    const other = await memberActivity(db, B);
    expect(all.byMember.get(B)?.percent ?? 0).toBe(other.percent);
    expect(act.recentEvents.map((e) => e.title)).toEqual(["One"]);
    expect(act.recentLoot[0]).toMatchObject({ name: "Robe", characterName: "Annalt", cost: 3 });
  });
});

describe("the start of DKP", () => {
  const started = (startAt: Date) => ({ settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", dkp: "everyone" }, dkp: { startAt: startAt.toISOString() } }), timezone: TZ });
  const balance = async (memberId: string) => (await allBalances(db)).byMember.get(memberId)?.balance ?? 0;

  it("zeroes balances and pending DKP, and only events that start afterwards pay", async () => {
    await values();
    // Archived while DKP was being tested: On time 1 each, already counting.
    const old = await liveEvent({ title: "Old Raid" });
    await recordTick(db, old.id, 0, [A, B], 2);
    await autoCloseEvent(db, old.id);
    await archiveWithAwards(db, on, old.id);
    // Held but not archived yet: pending awards and an item cost.
    const held = await liveEvent({ title: "Held Raid" });
    await recordTick(db, held.id, 0, [A, B], 2);
    await addEventLoot(db, officer, on, held.id, "Robe", "Bodru", undefined, 3);
    // Earned outside events.
    await adjustDkp(db, officer, on, "Annmain", 7, "testing");
    // Already on the calendar, starting after DKP does.
    const later = await createEvent(db, officer, on, input({ typeId: ids.type, mobId: ids.zladen, title: "Later Raid" }));
    expect(await balance(A)).toBe(8);
    expect(await balance(B)).toBe(1);
    expect((await memberTransactions(db, on.settings, A)).rows.some((r) => r.pendingUntil)).toBe(true);

    const at = new Date();
    const g = started(at);
    expect(await applyDkpStart(db, on)).toBeNull(); // no start time yet
    expect(await applyDkpStart(db, g)).toMatchObject({ events: 2, members: 1 });
    expect(await applyDkpStart(db, g)).toBeNull(); // once only
    expect(await balance(A)).toBe(0);
    expect(await balance(B)).toBe(0);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "dkp.started")))).toHaveLength(1);

    // Earlier events show and pay nothing, also when they archive later.
    const heldNow = (await getEvent(db, held.id))!;
    expect(heldNow.beforeDkpStart).toBe(true);
    expect((await eventDkp(db, heldNow)).totals).toEqual([]);
    expect(await attendanceWorth(db, heldNow)).toBeNull();
    await autoCloseEvent(db, held.id);
    expect(await archiveWithAwards(db, g, held.id)).toBeNull();
    expect(await balance(A)).toBe(0);
    expect(await balance(B)).toBe(0);
    // The history keeps only what was outside events, and the row that cancelled it.
    const tx = (await memberTransactions(db, g.settings, A)).rows;
    expect(tx.map((r) => [r.type, r.amount]).sort()).toEqual([["Adjustment", 7], ["DKP start", -7]].sort());
    expect((await memberTransactions(db, g.settings, B)).rows).toEqual([]);

    // The raid that starts after it pays as usual.
    expect((await getEvent(db, later.id))!.beforeDkpStart).toBe(false);
    await startEvent(db, later.id, TZ);
    await recordTick(db, later.id, 0, [A], 1);
    await autoCloseEvent(db, later.id);
    expect((await archiveWithAwards(db, g, later.id))!.written).toBe(1);
    expect(await balance(A)).toBe(1);
    // And so does anything given by hand from then on.
    await adjustDkp(db, officer, g, "Bodru", 4, "welcome");
    expect(await balance(B)).toBe(4);
  });

  it("is stamped the first time DKP goes to Everyone, and never again", async () => {
    const pdb = platformTestDb();
    const leader = actorFor("900000000000000001", []);
    const save = async (dkp: "off" | "officers" | "everyone") => {
      const g = (await getGuildById(pdb, 1))!;
      const s = g.settings;
      await saveGuildSettings(pdb, leader, g, { timezone: g.timezone, roles: s.roles, channels: s.channels, features: { ...s.features, dkp }, events: s.events, guildLeaders: s.guildLeaders, guildAdmins: s.guildAdmins, dkp: { spending: "pooled", decay: s.dkp.decay } });
      return (await getGuildById(pdb, 1))!.settings.dkp.startAt;
    };
    expect(await save("officers")).toBeUndefined();
    const first = await save("everyone");
    expect(first).toBeTruthy();
    await new Promise((r) => setTimeout(r, 5));
    expect(await save("officers")).toBe(first);
    expect(await save("everyone")).toBe(first);
  });
});

describe("attendance overview DMs", () => {
  const C = "300000000000000005";

  it("queues everyone on any attendance at the close warning, only with DKP on for Everyone", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B], 2);
    await recordTick(db, ev.id, 1, [A], 1);
    // DKP off or still in testing: nobody is sent anything.
    expect(await queueAttendanceReviews(db, off, ev)).toBe(0);
    expect(await queueAttendanceReviews(db, testing, ev)).toBe(0);
    expect(await db.select().from(eventReviewDms)).toHaveLength(0);
    // A raid from before DKP started pays nothing, so there is nothing to check.
    expect(await queueAttendanceReviews(db, on, { ...ev, beforeDkpStart: true })).toBe(0);
    expect(await queueAttendanceReviews(db, on, ev)).toBe(2);
    // Running it again (a retry after a restart) queues nobody twice.
    expect(await queueAttendanceReviews(db, on, ev)).toBe(0);
    expect((await db.select().from(eventReviewDms)).map((r) => [r.memberId, r.state]).sort()).toEqual([
      [A, "pending"],
      [B, "pending"],
    ]);
    // A test event: its creator only, like its close warning.
    const test = await liveEvent({ title: "Test Raid" });
    await recordTick(db, test.id, 0, [A, OFFICER], 2);
    expect(await queueAttendanceReviews(db, on, { ...test, testMode: true })).toBe(1);
    expect((await db.select().from(eventReviewDms).where(eq(eventReviewDms.eventId, test.id))).map((r) => r.memberId)).toEqual([OFFICER]);
  });

  it("shows each check, what it's worth, the total and the member's own items", async () => {
    await values();
    const ev = await liveEvent({}, [[a, ids.annMain!]]);
    await recordTick(db, ev.id, 0, [A, B], 2);
    await recordTick(db, ev.id, 1, [B], 1);
    await recordKill(db, officer, on, ev, "Zladen");
    const [kill] = await pendingKills(db, ev.id);
    await recordKillVoice(db, kill!.id, [A, B], false);
    await addEventLoot(db, officer, on, ev.id, "Robe of Sand", "Annmain", undefined, 30);
    await addEventLoot(db, officer, on, ev.id, "Bo's Staff", "Bodru", undefined, 5);
    const fresh = (await getEvent(db, ev.id))!;
    const r = (await attendanceReview(db, on.settings, fresh, A))!;
    expect(r.character).toBe("Annmain");
    expect(r.checks).toEqual([
      { label: "On time", on: true, worth: 1 },
      { label: "Hour 1", on: false, worth: 2 },
      { label: "Kill 1: Zladen", on: true, worth: 25 },
    ]);
    expect(r.total).toBe(26);
    expect(r.loot).toEqual([{ name: "Robe of Sand", url: null, characterName: "Annmain", cost: 30 }]);
    expect(r.itemsOpen).toBe(true);
    // The total matches what the event page shows as pending.
    expect((await eventDkp(db, fresh)).totals.find((t) => t.memberId === A)?.total).toBe(26);
    // Someone who isn't on any attendance has no overview.
    await db.insert(members).values({ discordId: C, displayName: "Cy", username: "cy", roles: ["member"] });
    expect(await attendanceReview(db, on.settings, fresh, C)).toBeNull();

    const text = reviewMessage(r, { guildName: "True North", eventUrl: "https://tn.example/schedule/1" });
    expect(text).toContain("Your attendance at Zladen Raid");
    expect(text).toContain("✅ On time: 1 DKP");
    expect(text).toContain("▫️ Hour 1: not on it (2 DKP)");
    expect(text).toContain("✅ Kill 1: Zladen: 25 DKP");
    expect(text).toContain("**Total: 26 DKP**");
    expect(text).toContain("💰 Robe of Sand → Annmain for 30 DKP");
    expect(text).not.toContain("Bo's Staff");
    expect(text).toContain("**Fix My Attendance**");
    expect(text).toContain("**Add Missed Item**");
    expect(text.trimEnd().endsWith(REVIEW_RESPONSIBILITY)).toBe(true);
    expect(text).toContain("It is your responsibility to ensure the accuracy of your DKP data");
    expect(text).toContain("may lead to DKP docks or other interventions by our leadership team");
    expect(text.length).toBeLessThanOrEqual(2000);
    // Once the raid has closed, items are locked: the overview says so instead of offering the button.
    expect(reviewMessage({ ...r, itemsOpen: false }, { guildName: "True North" })).toContain("loot is already locked for this raid and attendance will be locked");
    // The opening says when loot and attendance lock, from the raid's own times (3 hours and 14 days by default).
    const unix = (d: Date) => Math.floor(d.getTime() / 1000);
    expect(text).toContain(`loot will be locked for this raid <t:${unix(r.closeAt)}:R> and attendance will be locked <t:${unix(r.archiveAt)}:R>, at which time the raid will be archived.`);
    expect(r.archiveAt.getTime() - fresh.startAt.getTime()).toBe(on.settings.events.archiveDays * 86_400_000);
    expect(text).not.toContain("raid closes");
    // A very long raid still fits in one Discord message, with the instructions and the warning intact.
    const long = reviewMessage({ ...r, checks: Array.from({ length: 60 }, (_, i) => ({ label: `Kill ${i + 1}: A Mob With A Long Name`, on: true, worth: 100 })) }, { guildName: "True North", eventUrl: "https://tn.example/schedule/1" });
    expect(long.length).toBeLessThanOrEqual(2000);
    expect(long.trimEnd().endsWith(REVIEW_RESPONSIBILITY)).toBe(true);
  });

  it("a single award raid shows one line and what Kill or No Kill would pay", async () => {
    await ensureStarterPayoutTypes(db);
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.name, x.id]));
    const [single] = await db.insert(eventTemplates).values({ name: "Single Raid Event", singleAward: true }).returning();
    await saveEventTypePayouts(db, officer, on, single!.id, [
      { payoutTypeId: p.Kill!, amount: 25 },
      { payoutTypeId: p["No Kill"]!, amount: 4 },
    ]);
    const ev = await liveEvent({ typeId: single!.id, mobId: null });
    await recordTick(db, ev.id, 0, [A], 1);
    const open = (await attendanceReview(db, on.settings, (await getEvent(db, ev.id))!, A))!;
    expect(open).toMatchObject({ single: true, checks: [], open: { ifKill: 25, ifNoKill: 4 } });
    expect(reviewMessage(open, { guildName: "" })).toContain("Kill pays 25 DKP, No Kill pays 4 DKP");
    await setSingleOutcome(db, officer, on, (await getEvent(db, ev.id))!, "kill");
    const killed = (await attendanceReview(db, on.settings, (await getEvent(db, ev.id))!, A))!;
    expect(killed).toMatchObject({ open: null, total: 25 });
    expect(reviewMessage(killed, { guildName: "" })).toContain("**Total: 25 DKP**");
  });

  it("sends each once, retries what was cut off, and sums the event up in one audit entry", async () => {
    await values();
    const ev = await liveEvent();
    await recordTick(db, ev.id, 0, [A, B, OFFICER], 3);
    await queueAttendanceReviews(db, on, ev);
    const t0 = new Date();
    const first = await claimReviewDms(db, 2, t0);
    expect(first).toHaveLength(2);
    // Taken rows aren't handed out again, and nothing is summed up while any are still out.
    const second = await claimReviewDms(db, 5, t0);
    expect(second).toHaveLength(1);
    expect(await claimReviewDms(db, 5, t0)).toHaveLength(0);
    expect(await finishedReviewBatches(db)).toEqual([]);
    await finishReviewDm(db, ev.id, first[0]!.memberId, "sent");
    await finishReviewDm(db, ev.id, first[1]!.memberId, "closed");
    // Discord was unreachable: back in the queue.
    await finishReviewDm(db, ev.id, second[0]!.memberId, "retry");
    const again = await claimReviewDms(db, 5, t0);
    expect(again).toEqual(second);
    // The bot restarted mid-send: the row is taken again a few minutes later.
    expect(await claimReviewDms(db, 5, new Date(t0.getTime() + REVIEW_RECLAIM_MS - 1000))).toHaveLength(0);
    expect(await claimReviewDms(db, 5, new Date(t0.getTime() + REVIEW_RECLAIM_MS + 1000))).toEqual(second);
    await finishReviewDm(db, ev.id, second[0]!.memberId, "sent");
    const [batch] = await finishedReviewBatches(db);
    expect(batch).toMatchObject({ eventId: ev.id, sent: 2, failed: 0, skipped: 0, closed: [first[1]!.memberId] });
    expect(await reportReviewBatch(db, ev, batch!)).toBe(true);
    expect(await reportReviewBatch(db, ev, batch!)).toBe(false);
    expect(await finishedReviewBatches(db)).toEqual([]);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "event.attendance_review"));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.summary).toBe("Attendance overview DMs for Zladen Raid: 2 sent, 1 with DMs closed (pinged in the event channel instead)");
    expect(audits[0]!.type).toBe("dkp");
  });
});
