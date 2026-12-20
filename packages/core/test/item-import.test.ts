import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, itemImports, items, type Db } from "@tn/db";
import {
  addMob,
  applyImportPage,
  bucketQuery,
  droppersFromRow,
  dueItemImport,
  failImportPage,
  getMob,
  IMPORT_PAGE_SIZE,
  itemInfoFromRow,
  listMobs,
  mobDrops,
  nextImportQuery,
  saveItemInfo,
  startItemImport,
  stopItemImport,
  currentItemImport,
  gameLinkCounts,
} from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb } from "./helpers";

// Rows as the Miraheze wiki's Bucket API returns them (Dec 2026).
const CHAIN = { page_name: "Chain of the Construct", ac: 12, class: ["ALL"], haste: 20, magic: true, nodrop: true, race: ["ALL"], size: "SMALL", slot: ["WAIST"], str: 8, weight: 0.25 };
const DAGGER = { page_name: "Albury's Arming Dagger", class: ["ARC", "BRD"], delay: 20, dex: 7, dmg: 9, hp: 10, magic: true, race: ["ALL"], slot: ["PRIMARY", "SECONDARY"], sta: 2 };

describe("reading the wiki's item database", () => {
  it("turns an item row into slot, flags, stats and classes", () => {
    expect(itemInfoFromRow(CHAIN)).toEqual({
      slot: "WAIST",
      flags: ["MAGIC", "NODROP"],
      stats: [
        { label: "Slot", value: "WAIST" },
        { label: "AC", value: "12" },
        { label: "STR", value: "+8" },
        { label: "Haste", value: "20%" },
        { label: "Weight", value: "0.25" },
        { label: "Size", value: "SMALL" },
        { label: "Class", value: "ALL" },
        { label: "Race", value: "ALL" },
      ],
      usableClasses: ["ALL"],
      gameLinkId: null,
    });
    expect(itemInfoFromRow({ ...CHAIN, item_link_id: "30A7FE570B46F6EE855EBCD8" }).gameLinkId).toBe("30a7fe570b46f6ee855ebcd8");
    expect(itemInfoFromRow({ ...CHAIN, item_link_id: "not an id" }).gameLinkId).toBeNull();
    const dagger = itemInfoFromRow(DAGGER);
    expect(dagger.slot).toBe("PRIMARY SECONDARY");
    expect(dagger.stats.slice(1, 6)).toEqual([
      { label: "DMG", value: "9" },
      { label: "Delay", value: "20" },
      { label: "HP", value: "+10" },
      { label: "STA", value: "+2" },
      { label: "DEX", value: "+7" },
    ]);
  });

  it("gives droppers a zone only when the item drops in one zone", () => {
    expect(droppersFromRow({ page_name: "Amulet of Loyalty", item_drop_mobs: ["Lady Elana Torvald"], item_drop_zones: ["Fallen Pass"] })).toEqual([
      { name: "Lady Elana Torvald", url: "https://monstersandmemories.miraheze.org/wiki/Lady_Elana_Torvald", zone: { name: "Fallen Pass", url: "https://monstersandmemories.miraheze.org/wiki/Fallen_Pass" } },
    ]);
    const two = droppersFromRow({ page_name: "x", item_drop_mobs: ["A", "a", "Ga'Duuz"], item_drop_zones: ["One", "Two"] });
    expect(two.map((d) => [d.name, d.zone])).toEqual([["A", null], ["Ga'Duuz", null]]);
    expect(two[1]!.url).toBe("https://monstersandmemories.miraheze.org/wiki/Ga'Duuz");
    expect(droppersFromRow({ page_name: "x" })).toEqual([]);
    expect(droppersFromRow({ page_name: "x", item_drop_mobs: Array.from({ length: 40 }, (_, i) => `m${i}`) })).toHaveLength(25);
  });

  it("builds the same paged query the wiki's ItemSearch makes", () => {
    expect(bucketQuery("items", ["page_name", "slot"], 100)).toBe("bucket('items').select('page_name','slot').orderBy('page_name','asc').limit(50).offset(100).run()");
  });
});

const officer = actorFor("300000000000000001", ["officer"], "Olive");
const member = actorFor("300000000000000002", ["member"], "Ann");
const page = (n: number, make: (i: number) => Record<string, unknown>) => Array.from({ length: n }, (_, i) => make(i));

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

async function due() {
  await db.update(itemImports).set({ nextAt: new Date(0) });
  return (await dueItemImport(db))!;
}

describe("the one-time item import", () => {
  it("a links-only pass fills in game link IDs, keeping the ones items have", async () => {
    await db.insert(items).values([{ name: "Chain of the Construct" }, { name: "Mirage", gameLinkId: "aaaaaaaaaaaaaaaaaaaaaaaa" }, { name: "No Id" }]);
    await startItemImport(db, officer, "links");
    let job = (await dueItemImport(db))!;
    expect(job.phase).toBe("links");
    expect(nextImportQuery(job)).toBe("bucket('items').select('page_name','item_link_id').orderBy('page_name','asc').limit(50).offset(0).run()");
    await applyImportPage(db, job, [
      { page_name: "chain of the construct", item_link_id: "12331F1850EE94625029BC27" },
      { page_name: "Mirage", item_link_id: "bbbbbbbbbbbbbbbbbbbbbbbb" },
      { page_name: "No Id" },
      { page_name: "Unknown Item", item_link_id: "cccccccccccccccccccccccc" },
    ]);
    const byName = Object.fromEntries((await db.select().from(items)).map((i) => [i.name, i.gameLinkId]));
    expect(byName).toEqual({ "Chain of the Construct": "12331f1850ee94625029bc27", Mirage: "aaaaaaaaaaaaaaaaaaaaaaaa", "No Id": null });
    job = (await currentItemImport(db))!;
    expect(job).toMatchObject({ phase: "links", itemsRead: 4, itemsAdded: 1 });
    expect(job.doneAt).not.toBeNull();
    const finished = (await db.select().from(auditLog).where(eq(auditLog.action, "item.import_finished")))[0]!;
    expect(finished.summary).toBe("Filling in item game links from the Miraheze wiki finished: 4 items read, 1 game link added");
    expect(await gameLinkCounts(db)).toEqual({ total: 3, linked: 2 });
  });

  it("officers start and stop it; one runs at a time", async () => {
    await expect(startItemImport(db, member)).rejects.toThrow(/Only officers/);
    await startItemImport(db, officer);
    await expect(startItemImport(db, officer)).rejects.toThrow(/already running/);
    await stopItemImport(db, officer);
    await expect(stopItemImport(db, officer)).rejects.toThrow(/No item import/);
    expect((await currentItemImport(db))!.lastError).toBe("Stopped by Olive");
    await startItemImport(db, officer);
    const actions = (await db.select().from(auditLog).where(eq(auditLog.entityType, "item_import"))).map((a) => a.action);
    expect(actions).toEqual(["item.import_started", "item.import_stopped", "item.import_started"]);
    expect(await dueItemImport(await guildDb(2))).toBeUndefined();
  });

  it("reads items page by page, then drop sources, then finishes", async () => {
    // An item already read from its own page keeps those stats.
    const [kept] = await db.insert(items).values({ name: "Chain of the Construct", wikiUrl: "https://monstersandmemories.wiki/items/chain-of-the-construct" }).returning();
    await saveItemInfo(db, kept!.id, { info: { slot: "WAIST", flags: [], stats: [{ label: "AC", value: "12" }], usableClasses: [] } });
    const raid = await addMob(db, officer, { name: "Bone Construct" });

    await startItemImport(db, officer);
    let job = (await dueItemImport(db))!;
    expect(nextImportQuery(job)).toContain("bucket('items')");
    await applyImportPage(db, job, page(IMPORT_PAGE_SIZE, (i) => ({ page_name: `Item ${String(i).padStart(2, "0")}`, slot: ["EAR"], ac: 1 })));
    expect(await dueItemImport(db)).toBeUndefined(); // waits before the next request
    job = await due();
    expect(job).toMatchObject({ phase: "items", offset: 50, itemsRead: 50, itemsAdded: 50 });
    await applyImportPage(db, job, [{ ...CHAIN, item_link_id: "12331f1850ee94625029bc27" }, DAGGER]);
    job = await due();
    expect(job).toMatchObject({ phase: "drops", offset: 0, itemsRead: 52, itemsAdded: 51 });
    expect(nextImportQuery(job)).toContain("bucket('itemsinformation')");

    const [chain] = await db.select().from(items).where(eq(items.id, kept!.id));
    expect(chain!.stats).toEqual([{ label: "AC", value: "12" }]);
    expect(chain!.gameLinkId).toBe("12331f1850ee94625029bc27");
    expect(chain!.wikiUrl).toBe("https://monstersandmemories.wiki/items/chain-of-the-construct");
    const [dagger] = await db.select().from(items).where(eq(items.name, "Albury's Arming Dagger"));
    expect(dagger).toMatchObject({ slot: "PRIMARY SECONDARY", flags: ["MAGIC"], wikiUrl: "https://monstersandmemories.miraheze.org/wiki/Albury's_Arming_Dagger" });

    await applyImportPage(db, job, [
      { page_name: "Chain of the Construct", item_drop_mobs: ["Bone Construct"], item_drop_zones: ["Tomb of the Last Wyrmsbane"] },
      { page_name: "Chain of the Construct" },
      { page_name: "Albury's Arming Dagger", item_drop_mobs: ["A goblin", "A kobold"], item_drop_zones: ["Night Harbor", "Glass Flats"] },
      { page_name: "Not In The List", item_drop_mobs: ["Someone"] },
    ]);
    const done = (await currentItemImport(db))!;
    expect(done).toMatchObject({ phase: "done", mobsAdded: 2 });
    expect(done.doneAt).not.toBeNull();
    expect((await getMob(db, raid.id))!).toMatchObject({ kind: "raid", zoneName: "Tomb of the Last Wyrmsbane" });
    expect((await listMobs(db, { kind: "general" })).map((m) => [m.name, m.zoneName])).toEqual([["A goblin", null], ["A kobold", null]]);
    expect((await mobDrops(db)).get(raid.id)!.map((i) => i.name)).toEqual(["Chain of the Construct"]);
    const finished = (await db.select().from(auditLog).where(eq(auditLog.action, "item.import_finished")))[0]!;
    expect(finished.summary).toBe("Item import from the Miraheze wiki finished: 52 items read, 51 new, 2 new general mobs");
  });

  it("backs off after a failed request and gives up after several in a row", async () => {
    await startItemImport(db, officer);
    let job = (await dueItemImport(db))!;
    await failImportPage(db, job, "The wiki is busy right now.");
    const row = (await currentItemImport(db))!;
    expect(row.nextAt.getTime()).toBeGreaterThan(Date.now() + 4 * 60_000);
    for (let i = 0; i < 5; i++) {
      job = await due();
      await failImportPage(db, job, "The wiki answered 503.");
    }
    const gaveUp = (await currentItemImport(db))!;
    expect(gaveUp.doneAt).not.toBeNull();
    expect(gaveUp.lastError).toBe("Gave up: The wiki answered 503.");
    // It can be run again.
    await startItemImport(db, officer);
  });
});
