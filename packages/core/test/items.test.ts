import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, items, type Db } from "@tn/db";
import { eq } from "drizzle-orm";
import { listItems, parseMirahezeItem, parseMmWikiItem, recordLootItems, saveItemInfo } from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb } from "./helpers";

// Shaped like the Mirage page on monstersandmemories.wiki (Dec 2026).
const MMWIKI_ITEM = `<h1>Mirage</h1><div><span>Mirage</span><span>✕</span></div>
<div aria-label="Mirage details" role="group"><img alt="Icon not yet available"/><div><div class="flags">MAGIC NODROP</div>
<div><span>Slot: <!-- -->PRIMARY</span><span>Required Level: <!-- -->49</span></div>
<div><div><span>Weapon DMG: 32</span><span>ATK Delay: 37</span></div><span>Skill: SLA</span></div>
<div title="Weapon damage ÷ attack delay. Higher is better.">DMG Ratio: 0.86</div>
<div><span>STR: +18</span><span>AGI: +6</span><span>WIS: +14</span></div>
<div><span>Weight:</span> <span>14.0</span><span>Size: SMALL</span></div><div>Class: FTR INQ PAL RNG SHD</div><div>Race: ALL</div></div></div>
<button aria-label="Close Mirage">x</button>
<aside aria-label="Mirage: quick facts"><h2>Quick Facts</h2><dl><div><dt>Who can use it</dt><dd>Fighter, Inquisitor, Paladin, Ranger, Shadow Knight</dd></div></dl></aside>
<h2>Where it comes from</h2><p>Note: this is not a stat.</p>`;

const MIRAHEZE_ITEM = `<table class="infobox"><tr><th colspan="2">Dust Devil</th></tr><tr><th>Slot</th><td>Feet</td></tr><tr><th>AC</th><td>12</td></tr><tr><th>Class</th><td>ALL</td></tr></table>
<div class="item-stats">MAGIC<br/>AGI: +5<br/>HP: +20</div><h2>Notes</h2><p>Drops: often, when lucky.</p>`;

describe("item page parsing", () => {
  it("reads the stat card on monstersandmemories.wiki", () => {
    const info = parseMmWikiItem(MMWIKI_ITEM);
    expect(info.slot).toBe("PRIMARY");
    expect(info.flags).toEqual(["MAGIC", "NODROP"]);
    expect(info.stats.map((s) => `${s.label}: ${s.value}`)).toEqual([
      "Slot: PRIMARY",
      "Required Level: 49",
      "Weapon DMG: 32",
      "ATK Delay: 37",
      "Skill: SLA",
      "DMG Ratio: 0.86",
      "STR: +18",
      "AGI: +6",
      "WIS: +14",
      "Weight: 14.0",
      "Size: SMALL",
      "Class: FTR INQ PAL RNG SHD",
      "Race: ALL",
    ]);
    expect(info.usableClasses).toEqual(["Fighter", "Inquisitor", "Paladin", "Ranger", "Shadow Knight"]);
  });

  it("returns no stats when the page has no stat card", () => {
    expect(parseMmWikiItem("<h1>x</h1>").stats).toEqual([]);
  });

  it("reads infobox rows and stat lines on Miraheze, not the article text", () => {
    const info = parseMirahezeItem(MIRAHEZE_ITEM);
    expect(info.slot).toBe("Feet");
    expect(info.stats.map((s) => `${s.label}: ${s.value}`)).toEqual(["Slot: Feet", "AC: 12", "Class: ALL", "AGI: +5", "HP: +20"]);
    expect(info.flags).toEqual([]);
  });
});

const officer = actorFor("300000000000000001", ["officer"], "Olive");
let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("item list", () => {
  it("adds loot to the shared item list once and remembers every mob that drops it", async () => {
    const loot = [
      { name: "Mirage", url: "https://monstersandmemories.wiki/items/mirage", section: "Notable Loot" },
      { name: "Dust Devil", url: "https://monstersandmemories.wiki/items/dust-devil-glass-flats", section: "Notable Loot" },
    ];
    const toRead = await recordLootItems(db, officer, "Lord Ga'Duuz", loot);
    expect(toRead.map((t) => t.name)).toEqual(["Mirage", "Dust Devil"]);
    await saveItemInfo(db, toRead[0]!.id, { info: parseMmWikiItem(MMWIKI_ITEM) });
    await saveItemInfo(db, toRead[1]!.id, { error: "The wiki answered 503." });

    // Read again: only the item without stats needs reading, unless refreshing.
    expect((await recordLootItems(db, officer, "Lord Ga'Duuz", loot)).map((t) => t.name)).toEqual(["Dust Devil"]);
    expect(await recordLootItems(db, officer, "Lord Ga'Duuz", loot, { refresh: true })).toHaveLength(2);
    await recordLootItems(db, officer, "Sand Giant", [loot[0]!]);

    const list = await listItems(db);
    const mirage = list.find((i) => i.name === "Mirage")!;
    expect(mirage.dropSources).toEqual(["Lord Ga'Duuz", "Sand Giant"]);
    expect(mirage.slot).toBe("PRIMARY");
    expect(list.find((i) => i.name === "Dust Devil")!.statsError).toBe("The wiki answered 503.");

    // Items are shared: another guild sees them too.
    expect(await listItems(await guildDb(2))).toHaveLength(2);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "item.added"));
    expect(audit).toHaveLength(1);
    expect(audit[0]!.summary).toContain("2 items");
  });

  it("only officers add items", async () => {
    await expect(recordLootItems(db, actorFor("300000000000000002", ["member"]), "X", [])).rejects.toThrow(/Only officers/);
    expect(await db.select().from(items)).toHaveLength(0);
  });
});
