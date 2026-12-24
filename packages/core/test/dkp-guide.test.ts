import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eventTemplates, eventTypePayouts, mobPayoutValues, mobs, type Db } from "@tn/db";
import { dkpGuideValues, ensureFixedPayoutTypes, listPayoutTypes } from "../src/index";
import { setupDb, teardownDb } from "./helpers";

let db: Db;
beforeEach(async () => {
  db = await setupDb();
  await db.delete(eventTypePayouts);
  await db.delete(eventTemplates);
  await db.delete(mobs);
});
afterAll(teardownDb);

describe("DKP guide values", () => {
  it("is empty before officers set anything", async () => {
    expect(await dkpGuideValues(db)).toEqual({ columns: [], eventTypes: [], mobTables: [], tracking: [] });
  });

  it("shows each type's amounts, and each raid mob's own value or the type's", async () => {
    await ensureFixedPayoutTypes(db);
    const p = Object.fromEntries((await listPayoutTypes(db)).map((x) => [x.trigger, x.id])) as Record<string, number>;
    const [raid] = await db.insert(eventTemplates).values({ name: "World Mob Raid", mobSpecific: true }).returning();
    const [meeting] = await db.insert(eventTemplates).values({ name: "Guild Meeting" }).returning();
    await db.insert(eventTemplates).values({ name: "Retired", active: false });
    await db.insert(eventTypePayouts).values([
      { eventTypeId: raid!.id, payoutTypeId: p.kill!, amount: 10 },
      { eventTypeId: raid!.id, payoutTypeId: p.tod!, amount: 2 },
      { eventTypeId: raid!.id, payoutTypeId: p.no_kill!, amount: null },
      { eventTypeId: meeting!.id, payoutTypeId: p.on_time!, amount: 1 },
    ]);
    const [fixed] = await db.insert(mobs).values({ name: "Zladen", respawnMinutes: 600, trackingPerHour: 9 }).returning();
    const [window] = await db.insert(mobs).values({ name: "Duuz", respawnMinutes: 600, varianceMinutes: 240, trackingPerHour: 6 }).returning();
    await db.insert(mobs).values([{ name: "Goblin", kind: "general" }, { name: "Gone", active: false }]);
    await db.insert(mobPayoutValues).values({ mobId: fixed!.id, eventTypeId: raid!.id, payoutTypeId: p.kill!, amount: 25 });
    // Every value set to 0: a mob that pays nothing isn't listed.
    const [free] = await db.insert(mobs).values({ name: "Freebie", respawnMinutes: 600 }).returning();
    await db.insert(mobPayoutValues).values({ mobId: free!.id, eventTypeId: raid!.id, payoutTypeId: p.kill!, amount: 0 });

    const v = await dkpGuideValues(db);
    expect(v.columns.map((c) => c.name)).toEqual(["On time", "Kill", "Time of death"]); // No kill pays nothing anywhere
    expect(v.eventTypes.map((t) => [t.name, t.mobSpecific])).toEqual([["Guild Meeting", false], ["World Mob Raid", true]]);
    expect(v.eventTypes[1]!.amounts[p.kill!]).toBe(10);
    expect(v.mobTables).toHaveLength(1);
    expect(v.mobTables[0]!.columns.map((c) => c.name)).toEqual(["Kill", "Time of death"]);
    const [duuz, zladen] = v.mobTables[0]!.mobs;
    expect(v.mobTables[0]!.mobs.map((m) => m.name)).toEqual(["Duuz", "Zladen"]);
    expect(duuz!.amounts[p.kill!]).toEqual({ amount: 10, own: false });
    expect(duuz!.amounts[p.tod!]).toEqual({ amount: 2, own: false });
    expect(zladen!.amounts[p.kill!]).toEqual({ amount: 25, own: true });
    expect(zladen!.amounts[p.tod!]).toBeUndefined(); // no spawn variance, so it can't pay
    expect(v.tracking).toEqual([{ id: window!.id, name: "Duuz", perHour: 6 }]);
  });
});
