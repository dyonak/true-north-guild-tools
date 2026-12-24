import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, dkpLedger, members, type Db } from "@tn/db";
import { getGuildById } from "@tn/db";
import { guildSettingsSchema, type GuildSettings } from "@tn/config";
import { allBalances, decayBoundaryAfter, decayFor, decayProtectedFrom, decayStatus, memberTransactions, runDueDecay, saveGuildSettings, simulateDecay } from "../src/index";
import { actorFor, platformTestDb, setupDb, teardownDb, testSettings } from "./helpers";

const A = "300000000000000003";
const B = "300000000000000004";
const TZ = "America/Chicago";
type Decay = GuildSettings["dkp"]["decay"];

const base: Decay = { enabled: true, period: "monthly", percent: 5, protectRecent: false, protectLength: 3, protectUnit: "months", floorEnabled: false, floor: 100, since: "2026-01-15T12:00:00.000Z" };
const guild = (decay: Partial<Decay> = {}, over: Record<string, unknown> = {}) => ({
  settings: guildSettingsSchema.parse({ ...testSettings, features: { dkp: "everyone" }, dkp: { spending: "pooled", decay: { ...base, ...decay } }, ...over }),
  timezone: TZ,
});

let db: Db;
const give = (memberId: string, amount: number, at: string, reason: "manual" | "item_purchase" = "manual") =>
  db.insert(dkpLedger).values({ memberId, amount, reason, label: reason === "manual" ? "Adjustment" : "Sword", createdAt: new Date(at) });
const balance = async (memberId: string) => (await allBalances(db)).byMember.get(memberId)?.balance ?? 0;
const decays = () => db.select().from(dkpLedger).where(eq(dkpLedger.reason, "decay")).orderBy(dkpLedger.id);

beforeEach(async () => {
  db = await setupDb();
  for (const [id, name] of [[A, "Ann"], [B, "Bo"]] as const) await db.insert(members).values({ discordId: id, displayName: name, username: name.toLowerCase(), roles: ["member"] });
});
afterAll(teardownDb);

describe("decay arithmetic", () => {
  it("takes the percent, rounded to the nearest whole DKP", () => {
    expect(decayFor(500, 0, base).amount).toBe(25);
    expect(decayFor(250, 0, base).amount).toBe(13);
    expect(decayFor(9, 0, base).amount).toBe(0);
    expect(decayFor(8, 0, { ...base, percent: 12.5 }).amount).toBe(1);
    expect(decayFor(0, 0, base).amount).toBe(0);
    expect(decayFor(-40, 0, base).amount).toBe(0);
  });

  it("leaves recently earned DKP alone, up to the whole balance", () => {
    const d = { ...base, protectRecent: true };
    expect(decayFor(500, 120, d)).toEqual({ amount: 19, protectedAmount: 120, floored: false });
    // Spending used the older DKP first: everything left is recent.
    expect(decayFor(80, 120, d).amount).toBe(0);
    // Off: the recent amount is ignored.
    expect(decayFor(500, 120, base).amount).toBe(25);
  });

  it("stops at the floor, counting protected DKP toward it", () => {
    const d = { ...base, floorEnabled: true, floor: 250 };
    expect(decayFor(250, 0, d).amount).toBe(0);
    expect(decayFor(200, 0, d).amount).toBe(0);
    expect(decayFor(255, 0, d)).toEqual({ amount: 5, protectedAmount: 0, floored: true });
    expect(decayFor(500, 0, d).amount).toBe(25);
    expect(decayFor(260, 200, { ...d, protectRecent: true }).amount).toBe(3);
  });
});

describe("decay example (the Settings charts)", () => {
  const rules = { period: "monthly", percent: 5, protectRecent: false, protectLength: 6, protectUnit: "months", floorEnabled: false, floor: 250 } as const;
  const active = { start: 300, perWeek: 30, earnMonths: 24, months: 24 };
  const at = (p: { balance: number }[], m: number) => p[m]!.balance;

  it("earns weekly and reads the balance at each month's end", () => {
    const p = simulateDecay(active, null);
    expect(p).toHaveLength(25);
    expect([at(p, 0), at(p, 6), at(p, 12), at(p, 24)]).toEqual([300, 1080, 1860, 3420]);
    // Stops earning after six months.
    expect(at(simulateDecay({ ...active, perWeek: 10, earnMonths: 6 }, null), 24)).toBe(560);
  });

  it("decays with the bot's arithmetic, protection and floor", () => {
    const plain = simulateDecay(active, rules);
    expect(at(plain, 1)).toBe(399); // 300 + 4 weeks of 30, less 5% of 420
    const kept = simulateDecay(active, { ...rules, protectRecent: true });
    expect(kept[12]!.protectedAmount).toBe(780); // 26 weeks of 30
    expect(at(kept, 24)).toBeGreaterThan(at(plain, 24));
    // Old DKP only: with the floor it settles on the floor; without, it keeps falling.
    const idle = { start: 300, perWeek: 0, earnMonths: 0, months: 24 };
    expect(at(simulateDecay(idle, { ...rules, floorEnabled: true }), 24)).toBe(250);
    expect(at(simulateDecay(idle, rules), 24)).toBeLessThan(100);
    // Weekly decay bites about four times as often.
    expect(at(simulateDecay(idle, { ...rules, period: "weekly" }), 24)).toBeLessThan(at(simulateDecay(idle, rules), 24));
  });
});

describe("decay periods", () => {
  it("ends weeks at the start of Monday and months on the 1st, guild time", () => {
    // Wednesday Dec 23, 2026, 11:00 Chicago.
    const now = new Date("2026-12-23T17:00:00Z");
    expect(decayBoundaryAfter(now, "weekly", TZ).toISOString()).toBe("2026-12-28T06:00:00.000Z");
    expect(decayBoundaryAfter(now, "monthly", TZ).toISOString()).toBe("2027-01-01T06:00:00.000Z");
    // Exactly on a boundary, the next one is a full period later.
    expect(decayBoundaryAfter(new Date("2026-12-28T06:00:00Z"), "weekly", TZ).toISOString()).toBe("2027-01-04T06:00:00.000Z");
    // Across the spring clock change the boundary is still local midnight.
    expect(decayBoundaryAfter(new Date("2027-03-10T12:00:00Z"), "weekly", TZ).toISOString()).toBe("2027-03-15T05:00:00.000Z");
  });

  it("measures the protected stretch back from the boundary", () => {
    const b = new Date("2027-01-01T06:00:00Z");
    expect(decayProtectedFrom(b, 3, "months", TZ).toISOString()).toBe("2026-10-01T05:00:00.000Z");
    expect(decayProtectedFrom(b, 2, "weeks", TZ).toISOString()).toBe("2026-12-18T06:00:00.000Z");
    // A weekly boundary on the 31st, one month back, lands on the last day of the shorter month.
    expect(decayProtectedFrom(new Date("2027-05-31T05:00:00Z"), 1, "months", TZ).toISOString()).toBe("2027-04-30T05:00:00.000Z");
  });
});

describe("running decay", () => {
  it("does nothing while off, and never reaches back before it was turned on", async () => {
    await give(A, 500, "2025-06-01T00:00:00Z");
    expect(await runDueDecay(db, guild({ enabled: false }), new Date("2026-06-01T12:00:00Z"))).toEqual([]);
    // Turned on Jan 15: the month that ended Jan 1 is never decayed, and nothing is due until Feb 1.
    expect(await runDueDecay(db, guild(), new Date("2026-01-31T12:00:00Z"))).toEqual([]);
    expect(await decays()).toEqual([]);
    expect(await balance(A)).toBe(500);
  });

  it("decays each member once per period, even when asked again", async () => {
    await give(A, 500, "2025-06-01T00:00:00Z");
    await give(B, 9, "2025-06-01T00:00:00Z");
    const now = new Date("2026-02-01T06:05:00Z");
    const done = await runDueDecay(db, guild(), now);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ total: 25, members: 1 });
    expect(await runDueDecay(db, guild(), now)).toEqual([]);
    expect(await runDueDecay(db, guild(), new Date("2026-02-20T00:00:00Z"))).toEqual([]);
    const rows = await decays();
    expect(rows.map((r) => [r.memberId, r.amount, r.characterId, r.label])).toEqual([[A, -25, null, "DKP Decay"]]);
    // Dated at the boundary, not when the bot got to it.
    expect(rows[0]!.createdAt.toISOString()).toBe("2026-02-01T06:00:00.000Z");
    expect(await balance(A)).toBe(475);
    expect(await balance(B)).toBe(9);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, "dkp.decay"));
    expect(audits).toHaveLength(1);
    expect(audits[0]!.summary).toMatch(/25 DKP taken from 1 member/);
    const tx = await memberTransactions(db, guild().settings, A, { page: 1 });
    expect(tx.rows[0]).toMatchObject({ source: "decay", type: "DKP Decay", amount: -25 });
  });

  it("makes up periods missed while offline, each as of its own moment", async () => {
    await give(A, 1000, "2025-06-01T00:00:00Z");
    // Earned after the February boundary: not part of February's decay.
    await give(A, 200, "2026-02-10T00:00:00Z");
    const done = await runDueDecay(db, guild(), new Date("2026-04-02T00:00:00Z"));
    expect(done.map((d) => d.total)).toEqual([50, 58, 55]); // 1000 → 950, then 1150 → 1092 → 1037
    expect(await balance(A)).toBe(1037);
    expect((await decayStatus(db, guild(), new Date("2026-04-02T00:00:00Z"))).last?.toISOString()).toBe("2026-04-01T05:00:00.000Z");
    expect((await decayStatus(db, guild(), new Date("2026-04-02T00:00:00Z"))).next.toISOString()).toBe("2026-05-01T05:00:00.000Z");
  });

  it("protects recently earned DKP, with spending using the oldest first", async () => {
    const g = guild({ protectRecent: true, protectLength: 3, protectUnit: "months" });
    await give(A, 400, "2025-06-01T00:00:00Z");
    await give(A, 100, "2026-01-10T00:00:00Z");
    // Bo's old DKP is all spent: what's left is recent.
    await give(B, 300, "2025-06-01T00:00:00Z");
    await give(B, 100, "2026-01-10T00:00:00Z");
    await give(B, -320, "2026-01-20T00:00:00Z", "item_purchase");
    await runDueDecay(db, g, new Date("2026-02-01T07:00:00Z"));
    const rows = await decays();
    expect(rows.map((r) => [r.memberId, r.amount])).toEqual([[A, -20]]);
    expect(rows[0]!.note).toBe("5% monthly decay of 400 DKP · 100 earned in the last 3 months protected");
    expect(await balance(B)).toBe(80);
  });

  it("holds at the floor", async () => {
    const g = guild({ floorEnabled: true, floor: 250 });
    await give(A, 255, "2025-06-01T00:00:00Z");
    await give(B, 250, "2025-06-01T00:00:00Z");
    await runDueDecay(db, g, new Date("2026-03-01T07:00:00Z"));
    expect(await balance(A)).toBe(250);
    expect(await balance(B)).toBe(250);
    expect((await decays()).map((r) => r.note)).toEqual(["5% monthly decay of 255 DKP · stopped at the floor of 250"]);
  });

  it("decays each character on its own when spending is per character", async () => {
    const g = guild({}, { dkp: { spending: "character", decay: base } });
    const { characters } = await import("@tn/db");
    const [c1] = await db.insert(characters).values({ memberId: A, name: "Annmain", className: "Fighter", level: 50 }).returning();
    const [c2] = await db.insert(characters).values({ memberId: A, name: "Annalt", className: "Cleric", level: 20 }).returning();
    await db.insert(dkpLedger).values([
      { memberId: A, characterId: c1!.id, amount: 400, reason: "manual", createdAt: new Date("2025-06-01T00:00:00Z") },
      { memberId: A, characterId: c2!.id, amount: 100, reason: "manual", createdAt: new Date("2025-06-01T00:00:00Z") },
    ]);
    await runDueDecay(db, g, new Date("2026-02-01T07:00:00Z"));
    expect((await decays()).map((r) => [r.characterId, r.amount]).sort()).toEqual([[c1!.id, -20], [c2!.id, -5]].sort());
  });

  it("lets a period pass without decay while the DKP feature is off", async () => {
    await give(A, 500, "2025-06-01T00:00:00Z");
    expect(await runDueDecay(db, guild({}, { features: { dkp: "off" } }), new Date("2026-02-01T07:00:00Z"))).toEqual([]);
    // Back on: February isn't made up, March decays as usual.
    expect(await runDueDecay(db, guild(), new Date("2026-02-02T07:00:00Z"))).toEqual([]);
    expect((await runDueDecay(db, guild(), new Date("2026-03-01T07:00:00Z"))).map((d) => d.total)).toEqual([25]);
  });
});

describe("decay settings", () => {
  it("is off by default, and stamps when it was turned on", async () => {
    const pdb = platformTestDb();
    const g0 = (await getGuildById(pdb, 1))!;
    expect(g0.settings.dkp.decay).toMatchObject({ enabled: false, period: "monthly", percent: 5, protectRecent: false, floorEnabled: false });
    expect(g0.settings.dkp.decay.since).toBeUndefined();
    const leader = actorFor("900000000000000001", []);
    const save = async (decay: Partial<Decay>) => {
      const g = (await getGuildById(pdb, 1))!;
      const s = g.settings;
      await saveGuildSettings(pdb, leader, g, { timezone: g.timezone, roles: s.roles, channels: s.channels, features: s.features, events: s.events, guildLeaders: s.guildLeaders, guildAdmins: s.guildAdmins, dkp: { ...s.dkp, decay: { ...s.dkp.decay, ...decay } } });
      return (await getGuildById(pdb, 1))!.settings.dkp.decay;
    };
    const on = await save({ enabled: true, percent: 2.5, period: "weekly" });
    expect(on.since).toBeTruthy();
    // Changing the percent keeps the clock; changing the period restarts it; off clears it.
    await new Promise((r) => setTimeout(r, 5));
    expect((await save({ percent: 3 })).since).toBe(on.since);
    expect((await save({ period: "monthly" })).since).not.toBe(on.since);
    expect((await save({ enabled: false })).since).toBeUndefined();
    await expect(save({ enabled: true, percent: 0 })).rejects.toThrow(/percent/);
    await expect(save({ enabled: true, percent: 1.234 })).rejects.toThrow(/two decimals/);
    await expect(saveGuildSettings(pdb, actorFor("300000000000000001", ["officer"]), g0, { timezone: g0.timezone, roles: g0.settings.roles, channels: g0.settings.channels, features: g0.settings.features, events: g0.settings.events, guildLeaders: g0.settings.guildLeaders, guildAdmins: g0.settings.guildAdmins })).rejects.toThrow(/Only Guild Leaders/);
  });
});
