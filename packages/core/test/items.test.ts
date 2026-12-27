import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { auditLog, items, type Db } from "@tn/db";
import { eq } from "drizzle-orm";
import { listItems, lookupItems, parseMirahezeItem, parseMmWikiItem, recordLootItems, saveItemInfo } from "../src/index";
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

// Trimmed from the real Dust Devil page on the Miraheze wiki (Dec 2026).
const MIRAHEZE_ITEM = `<div class="mw-parser-output"><div class="item-box"><div class="item-title-frame"><span class="item-title">Dust Devil</span></div><div class="item-box-inner"><div class="item-details"><div class="item-stats"><div class="item-stat-row">MAGIC &#8195; NODROP</div><div class="item-stat-row">Slot: RANGE</div><div class="item-stat-bold">Weapon DMG: 32 &#8195; ATK Delay: 37 &#8195; Skill: ARC</div><div class="item-stat-row"><b>AC: 41</b></div><div class="item-stat-row">STA: +4 DEX: +9</div><div class="item-stat-row">Effect: <br /><a href="/wiki/Jagged_Cut?action=edit&amp;redlink=1" class="new">Jagged Cut</a> (Chance On Hit. Level: 55)</div><div class="item-stat-row">Weight: 10.0 &#8195; Size: SMALL</div><div class="item-stat-row">Class: ARC FTR RNG ROG SHD</div></div></div></div></div><div class="item-data-container"><h2 id="Notes">Notes</h2><div class="legacy-section">Dust Devil ratio is 0.8649.</div></div></div>`;

const MIRAHEZE_INFOBOX = `<table class="infobox"><tr><th colspan="2">Old Item</th></tr><tr><th>Slot</th><td>Feet</td></tr><tr><th>AC</th><td>12</td></tr></table><h2>Notes</h2>`;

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

  it("reads the item box on Miraheze, splitting lines that hold several stats", () => {
    const info = parseMirahezeItem(MIRAHEZE_ITEM);
    expect(info.slot).toBe("RANGE");
    expect(info.flags).toEqual(["MAGIC", "NODROP"]);
    expect(info.stats.map((s) => `${s.label}: ${s.value}`)).toEqual([
      "Slot: RANGE",
      "Weapon DMG: 32",
      "ATK Delay: 37",
      "Skill: ARC",
      "AC: 41",
      "STA: +4",
      "DEX: +9",
      "Effect: Jagged Cut (Chance On Hit. Level: 55)",
      "Weight: 10.0",
      "Size: SMALL",
      "Class: ARC FTR RNG ROG SHD",
    ]);
    expect(info.usableClasses).toEqual(["ARC", "FTR", "RNG", "ROG", "SHD"]);
  });

  it("splits a slot that runs into the required level", () => {
    const info = parseMirahezeItem(`<div class="item-stat-row">Slot: SHOULDERSREQUIRED LEVEL: 49</div>`);
    expect(info.stats).toEqual([
      { label: "Slot", value: "SHOULDERS" },
      { label: "Required Level", value: "49" },
    ]);
  });

  it("falls back to infobox rows on older Miraheze pages", () => {
    const info = parseMirahezeItem(MIRAHEZE_INFOBOX);
    expect(info.stats.map((s) => `${s.label}: ${s.value}`)).toEqual(["Slot: Feet", "AC: 12"]);
  });
});

const officer = actorFor("300000000000000001", ["officer"], "Olive");
let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("item list", () => {
  it("stops starting item page reads once its time budget is spent", async () => {
    // These addresses aren't wiki pages, so each read fails at once without leaving the machine.
    const list = [{ wikiUrl: "https://example.invalid/a" }, { wikiUrl: "https://example.invalid/b" }, { wikiUrl: "https://example.invalid/c" }];
    expect(await lookupItems(list, 2, 0)).toEqual([]);
    const all = await lookupItems(list, 2);
    expect(all.map((r) => "error" in r.result)).toEqual([true, true, true]);
  });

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
