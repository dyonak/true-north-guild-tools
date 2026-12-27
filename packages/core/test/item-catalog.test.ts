import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { auditLog, eventLoot, events, items, mobItems, type Db } from "@tn/db";
import {
  addMob,
  applyItemRescan,
  deleteItem,
  itemUsage,
  itemUsageText,
  itemRescanUrl,
  formatDrop,
  gameLink,
  getItem,
  itemClassCodes,
  itemDrops,
  itemRaceCodes,
  itemSiteLinks,
  itemStatNumbers,
  linkDroppers,
  listItemRows,
  mmWikiGameLinkId,
  mmWikiSlug,
  mnmDbSlug,
  parseGameLinkId,
  saveItemInfo,
} from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb } from "./helpers";

describe("item list helpers", () => {
  it("reads class and race codes from either wiki's wording", () => {
    expect(itemClassCodes({ usableClasses: ["Fighter", "Shadow Knight"], stats: [] })).toEqual(["FTR", "SHD"]);
    expect(itemClassCodes({ usableClasses: ["ARC", "BRD"], stats: [] })).toEqual(["ARC", "BRD"]);
    expect(itemClassCodes({ usableClasses: [], stats: [{ label: "Class", value: "FTR INQ PAL" }] })).toEqual(["FTR", "INQ", "PAL"]);
    expect(itemClassCodes({ usableClasses: ["ALL"], stats: [] })).toBe("all");
    expect(itemClassCodes({ usableClasses: null, stats: [] })).toEqual([]);
    expect(itemRaceCodes({ stats: [{ label: "Race", value: "ALL" }] })).toBe("all");
    expect(itemRaceCodes({ stats: [{ label: "Race", value: "HUM ELF DEF" }] })).toEqual(["HUM", "ELF", "DEF"]);
    expect(itemRaceCodes({ stats: [{ label: "Races", value: "Wood Elf, Var'nai" }] })).toEqual(["ELF", "VRN"]);
  });

  it("turns stats into numbers for sorting, whatever the wiki calls them", () => {
    expect(
      itemStatNumbers([
        { label: "Weapon DMG", value: "32" },
        { label: "ATK Delay", value: "37" },
        { label: "STR", value: "+18" },
        { label: "SV Fire", value: "-5" },
        { label: "Haste", value: "20%" },
        { label: "Weight", value: "14.0" },
        { label: "Class", value: "ALL" },
      ]),
    ).toEqual({ dmg: 32, delay: 37, str: 18, fr: -5, haste: 20 });
  });

  it("builds and reads the game's chat link", () => {
    expect(gameLink("Mirage", "30A7FE570B46F6EE855EBCD8")).toBe('<a href="item|30a7fe570b46f6ee855ebcd8">[Mirage]</a>');
    expect(parseGameLinkId('<a link="item|befad0738412063bd8fe5bd7|x">[Thing]</a>')).toBe("befad0738412063bd8fe5bd7");
    expect(parseGameLinkId('<a href="item|befad0738412063bd8fe5bd7">[Thing]</a>')).toBe("befad0738412063bd8fe5bd7");
    expect(parseGameLinkId(" BEFAD0738412063BD8FE5BD7 ")).toBe("befad0738412063bd8fe5bd7");
    expect(parseGameLinkId("[Thing]")).toBeNull();
    expect(formatDrop({ name: "Thrallmaster Zladen", zone: "Fallen Pass" })).toBe("Thrallmaster Zladen (Fallen Pass)");
    expect(formatDrop({ name: "A rat", zone: null })).toBe("A rat");
  });

  it("builds each item site's address from the name", () => {
    expect(mmWikiSlug("Aashir's Journal (Restored)")).toBe("aashirs-journal-restored");
    expect(mmWikiSlug("'For Sale' Notice")).toBe("for-sale-notice");
    expect(mmWikiSlug("Scroll: Polar Alignment: North")).toBe("scroll-polar-alignment-north");
    expect(mnmDbSlug("Scroll: Polar Alignment: North")).toBe("scroll_polar_alignment_north");
    expect(itemSiteLinks({ name: "Ail'trist Bonemeal" })).toEqual([
      { label: "Miraheze Wiki", url: "https://monstersandmemories.miraheze.org/wiki/Ail'trist_Bonemeal" },
      { label: "MnM Wiki", url: "https://monstersandmemories.wiki/items/ailtrist-bonemeal" },
      { label: "MnM DB", url: "https://mnm-db.com/#/item/ail_trist_bonemeal" },
    ]);
    // A stored wiki link is kept for its own wiki.
    const links = itemSiteLinks({ name: "Mirage", wikiUrl: "https://monstersandmemories.wiki/items/mirage-2" });
    expect(links[1]!.url).toBe("https://monstersandmemories.wiki/items/mirage-2");
    expect(links[0]!.url).toBe("https://monstersandmemories.miraheze.org/wiki/Mirage");
  });

  it("finds the item's own link ID in a monstersandmemories.wiki page", () => {
    const page = `<script>window.__d = "{\\"item\\":{\\"id\\":\\"mirage\\",\\"item_name\\":\\"Mirage\\",\\"item_link_id\\":\\"30a7fe570b46f6ee855ebcd8\\"},\\"similar\\":[{\\"item\\":{\\"id\\":\\"x\\",\\"item_link_id\\":\\"ffffffffffffffffffffffff\\"}}]}"</script>`;
    expect(mmWikiGameLinkId(page)).toBe("30a7fe570b46f6ee855ebcd8");
    expect(mmWikiGameLinkId(`{"item":{"id":"y","item_link_id":""},"other":{"item_link_id":"ffffffffffffffffffffffff"}}`)).toBeNull();
  });
});

const officer = actorFor("300000000000000001", ["officer"], "Olive");
const member = actorFor("300000000000000002", ["member"], "Ann");
const leader = actorFor("900000000000000001", ["member"], "Lee"); // a Guild Leader in the test settings

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("the Items tab and item pages", () => {
  it("lists every item with codes and stat numbers", async () => {
    const [a] = await db.insert(items).values({ name: "zebra hide" }).returning();
    const [b] = await db.insert(items).values({ name: "Amber Ring" }).returning();
    await saveItemInfo(db, b!.id, {
      info: { slot: "FINGER", flags: ["MAGIC"], stats: [{ label: "AC", value: "3" }, { label: "Class", value: "ALL" }, { label: "Race", value: "HUM GNM" }], usableClasses: ["ALL"] },
    });
    const rows = await listItemRows(db);
    expect(rows.map((r) => r.name)).toEqual(["Amber Ring", "zebra hide"]);
    expect(rows[0]).toMatchObject({ id: b!.id, slot: "FINGER", flags: ["MAGIC"], classes: "all", races: ["HUM", "GNM"], n: { ac: 3 } });
    expect(rows[1]).toMatchObject({ id: a!.id, classes: [], races: [], n: {}, stats: [] });
  });

  it("lists droppers with zones, raid mobs first, plus older drop names", async () => {
    const [item] = await db.insert(items).values({ name: "Amulet of Loyalty", dropSources: ["Old Name"] }).returning();
    await linkDroppers(db, item!.id, [
      { name: "A goblin", url: "https://monstersandmemories.miraheze.org/wiki/A_goblin", zone: null },
      { name: "Thrallmaster Zladen", url: "https://monstersandmemories.miraheze.org/wiki/Thrallmaster_Zladen", zone: { name: "Fallen Pass", url: "https://x.test/zone" } },
    ]);
    const raid = await addMob(db, officer, { name: "Lady Elana Torvald" });
    await db.insert(mobItems).values({ mobId: raid.id, itemId: item!.id });
    const fresh = (await getItem(db, item!.id))!;
    const drops = await itemDrops(db, fresh);
    expect(drops.map((d) => [d.name, d.zone, d.raid])).toEqual([
      ["Lady Elana Torvald", null, true],
      ["A goblin", null, false],
      ["Thrallmaster Zladen", "Fallen Pass", false],
      ["Old Name", null, false],
    ]);
    // Another guild's mobs stay out; it sees only the item's drop names.
    expect((await itemDrops(await guildDb(2), fresh)).map((d) => [d.name, d.mobId])).toEqual([["Old Name", null], ["A goblin", null], ["Thrallmaster Zladen", null]]);
  });
});

describe("rescanning an item", () => {
  it("officers replace stats, update the game link and link new droppers", async () => {
    const [item] = await db.insert(items).values({ name: "Mirage", wikiUrl: "https://monstersandmemories.wiki/items/mirage", gameLinkId: "aaaaaaaaaaaaaaaaaaaaaaaa" }).returning();
    await saveItemInfo(db, item!.id, { info: { slot: "PRIMARY", flags: [], stats: [{ label: "STR", value: "+10" }], usableClasses: [] } });
    const page = {
      name: "Mirage",
      isItem: true,
      info: { slot: "PRIMARY", flags: ["MAGIC"], stats: [{ label: "STR", value: "+18" }], usableClasses: ["Fighter"], gameLinkId: "30a7fe570b46f6ee855ebcd8" },
      drops: [{ name: "Thrallmaster Zladen", url: "https://monstersandmemories.wiki/npcs/thrallmaster-zladen", zone: { name: "Fallen Pass", url: "https://x.test/z" } }],
    };
    await expect(applyItemRescan(db, member, item!.id, page)).rejects.toThrow(/Only Guild Leaders and Guild Admins/);
    await expect(applyItemRescan(db, officer, item!.id, page)).rejects.toThrow(/Only Guild Leaders and Guild Admins/);
    await expect(applyItemRescan(db, leader, item!.id, { ...page, isItem: false })).rejects.toThrow(/didn't have item details/);
    const r = await applyItemRescan(db, leader, item!.id, page);
    expect(r).toMatchObject({ stats: 1, droppers: 1, mobsAdded: 1 });
    const fresh = (await getItem(db, item!.id))!;
    expect(fresh).toMatchObject({ flags: ["MAGIC"], stats: [{ label: "STR", value: "+18" }], gameLinkId: "30a7fe570b46f6ee855ebcd8" });
    expect((await itemDrops(db, fresh)).map(formatDrop)).toEqual(["Thrallmaster Zladen (Fallen Pass)"]);
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "item.rescanned"));
    expect(audit!.summary).toBe("Lee rescanned Mirage from the wiki (1 stat, 1 dropper, 1 new general mob)");
    expect(itemRescanUrl({ name: "No Link", wikiUrl: null })).toBe("https://monstersandmemories.miraheze.org/wiki/No_Link");
  });
});

describe("deleting an item", () => {
  it("Guild Leaders delete it; loot records stay by name with their DKP", async () => {
    const [item] = await db.insert(items).values({ name: "Mirage" }).returning();
    const mob = await addMob(db, officer, { name: "Lady Elana Torvald" });
    await db.insert(mobItems).values({ mobId: mob.id, itemId: item!.id });
    const [ev] = await db.insert(events).values({ title: "Raid night", startAt: new Date() }).returning();
    await db.insert(eventLoot).values({ eventId: ev!.id, itemId: item!.id, name: "Mirage", characterName: "Rhaegar", cost: 40 });
    expect(await itemUsage(db, item!.id)).toEqual({ loot: 1, gearSlots: 0, droppers: 1 });
    expect(itemUsageText({ loot: 1, gearSlots: 2, droppers: 0 })).toBe("It is used in 1 raid loot record (kept, with the name and DKP unchanged), 2 gear set slots (emptied).");
    expect(itemUsageText({ loot: 0, gearSlots: 0, droppers: 0 })).toBe("It isn't used anywhere.");

    await expect(deleteItem(db, member, item!.id)).rejects.toThrow(/Only Guild Leaders and Guild Admins/);
    await expect(deleteItem(db, officer, item!.id)).rejects.toThrow(/Only Guild Leaders and Guild Admins/);
    await deleteItem(db, leader, item!.id);
    expect(await getItem(db, item!.id)).toBeUndefined();
    expect(await db.select().from(mobItems)).toHaveLength(0);
    const [loot] = await db.select().from(eventLoot);
    expect(loot).toMatchObject({ itemId: null, name: "Mirage", characterName: "Rhaegar", cost: 40 });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.action, "item.deleted"));
    expect(audit!.summary).toBe("Lee deleted Mirage from the item list");
    await expect(deleteItem(db, leader, item!.id)).rejects.toThrow(/isn't on the item list/);
  });
});
