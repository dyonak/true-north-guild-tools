import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { guildSettingsSchema } from "@tn/config";
import { auditLog, itemIcons, itemImports, items, type Db } from "@tn/db";
import {
  applyImportPage,
  computeAccess,
  createCharacter,
  createGearSet,
  deleteGearSet,
  dueItemImport,
  failIcon,
  featureEnabled,
  featureInTesting,
  gearStatNumbers,
  gearTotals,
  getGearSet,
  getItemIcon,
  iconCounts,
  iconFileUrl,
  itemInfoFromRow,
  listGearSetTags,
  nextIconToFetch,
  nextImportQuery,
  PermissionError,
  renameGearSet,
  resolveRoleMap,
  saveIcon,
  saveItemInfo,
  setGearSlot,
  slotFits,
  startIconImportOnce,
  startItemImport,
  suggestGearItems,
  syncMember,
  listCatalog,
} from "../src/index";
import { actorFor, guildDb, ROLE_IDS, setupDb, teardownDb, testSettings } from "./helpers";

const roleMap = resolveRoleMap(testSettings, [
  { id: ROLE_IDS.member, name: "Member" },
  { id: ROLE_IDS.officer, name: "Officer" },
]);
const ALICE = "300000000000000001";
const BOB = "300000000000000002";
const OFFICER = "300000000000000003";
const alice = actorFor(ALICE, ["member"], "Alice");
const bob = actorFor(BOB, ["member"], "Bob");
const officer = actorFor(OFFICER, ["officer"], "Olga");

// Rows as the Miraheze wiki's Bucket API returns them (Dec 2026).
const ROWS = {
  plate: { page_name: "Wyrmsbane Plate Breastplate", slot: ["CHEST"], class: ["CLR", "FTR", "INQ", "PAL", "SHD"], race: ["ALL"], icon_id: "Itemicon0023AA", ac: 22, hp: 15, mana: 5, str: 2 },
  robe: { page_name: "Wyrmsbane Cloth Robe", slot: ["CHEST"], class: ["ELE", "ENC", "NEC", "WIZ"], race: ["ALL"], icon_id: "Itemicon0021AA", ac: 9, hp: 5, int: 2 },
  scarab: { page_name: "Scarab Breastplate", slot: ["CHEST"], class: ["ARC", "BRD", "FTR"], race: ["ALL"], icon_id: "Itemicon0023AB", ac: 5, hp: 10 },
  elfRing: { page_name: "Lamplighter's Ring", slot: ["FINGER"], class: ["ALL"], race: ["ELF", "HFL"], icon_id: "Itemicon0098AA", hp: 5, dex: 1 },
  band: { page_name: "Band of Sivah", slot: ["FINGER"], class: ["ALL"], race: ["ALL"], icon_id: "Itemicon0098AA", hp: 10, cha: 5, cr: -4, cor: 3, er: 5, hr: 2 },
  kukri: { page_name: "Kukri of Blazing Flames", slot: ["PRIMARY", "SECONDARY"], class: ["FTR", "ROG"], race: ["ALL"], hp: 75, str: 8, fr: 10 },
};

let db: Db;
let fighter: number;
let ids: Record<keyof typeof ROWS, number>;

beforeEach(async () => {
  db = await setupDb();
  for (const [id, name, role] of [[ALICE, "Alice", ROLE_IDS.member], [BOB, "Bob", ROLE_IDS.member], [OFFICER, "Olga", ROLE_IDS.officer]] as const) {
    await syncMember(db, { discordId: id, username: name.toLowerCase(), displayName: name, roleIds: [role] }, roleMap, "daily_sync");
  }
  const catalog = await listCatalog(db);
  const classId = catalog.classes.find((c) => c.name === "Fighter")!.id;
  const raceId = catalog.races.find((r) => r.name === "Human")!.id;
  fighter = (await createCharacter(db, alice, { name: "Rhaegar", level: 42, classId, raceId })).id;
  ids = {} as typeof ids;
  for (const [key, row] of Object.entries(ROWS)) {
    const [item] = await db.insert(items).values({ name: row.page_name }).returning();
    await saveItemInfo(db, item!.id, { info: itemInfoFromRow(row) });
    ids[key as keyof typeof ROWS] = item!.id;
  }
});
afterAll(teardownDb);

describe("gear set arithmetic", () => {
  it("adds up stats and resistances whatever the wiki calls them", () => {
    const band = gearStatNumbers(itemInfoFromRow(ROWS.band).stats);
    expect(band).toEqual({ hp: 10, cha: 5, cold: -4, corr: 3, elec: 5, holy: 2 });
    expect(gearStatNumbers([{ label: "Armor Class", value: "12" }, { label: "Save vs Magic", value: "+3" }, { label: "Endurance", value: "+7" }, { label: "Weight", value: "2" }])).toEqual({ ac: 12, mag: 3, end: 7 });
    const totals = gearTotals([band, gearStatNumbers(itemInfoFromRow(ROWS.plate).stats), null, undefined]);
    expect(totals).toMatchObject({ hp: 25, mana: 5, ac: 22, str: 2, cha: 5, cold: -4, end: 0, fire: 0 });
  });

  it("knows which slots an item fits", () => {
    expect(slotFits("PRIMARY SECONDARY", "secondary")).toBe(true);
    expect(slotFits("PRIMARY SECONDARY", "range")).toBe(false);
    expect(slotFits("Finger", "finger2")).toBe(true);
    expect(slotFits("EAR", "ear1") && slotFits("EAR", "ear2")).toBe(true);
    expect(slotFits(null, "chest")).toBe(false);
  });
});

describe("gear sets", () => {
  it("every character has a Default set that has no row until it's edited", async () => {
    expect((await listGearSetTags(db, [fighter])).get(fighter)).toEqual([{ id: null, name: "Default", isDefault: true, itemCount: 0 }]);
    const empty = (await getGearSet(db, fighter, null))!;
    expect(empty.set.id).toBeNull();
    expect(empty.slots).toEqual({});
    expect(empty.character).toMatchObject({ name: "Rhaegar", className: "Fighter", raceName: "Human", level: 42 });

    const { setId, item } = await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.plate });
    expect(item).toMatchObject({ name: "Wyrmsbane Plate Breastplate", icon: null, n: { ac: 22, hp: 15, mana: 5, str: 2 }, summary: "HP 15 · Mana 5 · AC 22 · STR 2" });
    // Editing "the default" again lands in the same set.
    expect((await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "finger1", itemId: ids.band })).setId).toBe(setId);
    const view = (await getGearSet(db, fighter, null))!;
    expect(view.set).toEqual({ id: setId, name: "Default", isDefault: true, itemCount: 2 });
    expect(Object.keys(view.slots).sort()).toEqual(["chest", "finger1"]);
    expect(await getGearSet(db, fighter, 9999)).toBeUndefined();
    expect(await getGearSet(db, 9999, null)).toBeUndefined();
  });

  it("only takes items that fit the slot and the character's class and race", async () => {
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "head", itemId: ids.plate })).rejects.toThrow(/doesn't go in the Head slot/);
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.robe })).rejects.toThrow(/can't be used by Human Fighter/);
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "finger1", itemId: ids.elfRing })).rejects.toThrow(/can't be used/);
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "pocket", itemId: ids.plate })).rejects.toThrow(/Unknown gear slot/);
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: 9999 })).rejects.toThrow(/isn't on the item list/);
    // Nothing was stored, so the Default set still has no row.
    expect((await listGearSetTags(db, [fighter])).get(fighter)![0]!.id).toBeNull();
    // A two-slot weapon goes in either hand.
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "primary", itemId: ids.kukri });
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "secondary", itemId: ids.kukri });
  });

  it("suggests matching items for a slot, names that start with the text first", async () => {
    expect((await suggestGearItems(db, fighter, "chest", "")).map((i) => i.name)).toEqual(["Scarab Breastplate", "Wyrmsbane Plate Breastplate"]);
    expect((await suggestGearItems(db, fighter, "chest", "breast")).map((i) => i.name)).toEqual(["Scarab Breastplate", "Wyrmsbane Plate Breastplate"]);
    expect((await suggestGearItems(db, fighter, "chest", "wyrm")).map((i) => i.name)).toEqual(["Wyrmsbane Plate Breastplate"]);
    expect((await suggestGearItems(db, fighter, "finger2", "")).map((i) => i.name)).toEqual(["Band of Sivah"]);
    expect((await suggestGearItems(db, fighter, "secondary", "100%_")).length).toBe(0);
    expect((await suggestGearItems(db, fighter, "secondary", "kuk")).map((i) => i.name)).toEqual(["Kukri of Blazing Flames"]);
    expect(await suggestGearItems(db, fighter, "shirt", "")).toEqual([]);
  });

  it("the player and officers can change a set; other members can't", async () => {
    await expect(setGearSlot(db, bob, { characterId: fighter, setId: null, slot: "chest", itemId: ids.plate })).rejects.toBeInstanceOf(PermissionError);
    await expect(createGearSet(db, bob, { characterId: fighter, name: "Mine now", copyDefault: false })).rejects.toBeInstanceOf(PermissionError);
    await setGearSlot(db, officer, { characterId: fighter, setId: null, slot: "chest", itemId: ids.plate });
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.scarab });
    // Putting the same item in again changes nothing.
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.scarab });
    expect((await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: null })).item).toBeNull();
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: null });
    // Only the Default set getting its first item is recorded, not each slot change after it.
    const log = await db.select().from(auditLog).where(eq(auditLog.entityType, "gear_set")).orderBy(auditLog.id);
    expect(log.map((a) => [a.type, a.action, a.summary])).toEqual([["roster", "gear_set.created", "Olga started the Default gear set of Rhaegar (Alice)"]]);
    // Emptied again, the Default set counts as nothing to look at.
    expect((await listGearSetTags(db, [fighter])).get(fighter)![0]).toMatchObject({ isDefault: true, itemCount: 0 });
  });

  it("adds named sets, empty or starting from the Default set", async () => {
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.plate });
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "finger1", itemId: ids.band });
    const fire = await createGearSet(db, alice, { characterId: fighter, name: "  Fire   resist ", copyDefault: true });
    expect(fire.name).toBe("Fire resist");
    const empty = await createGearSet(db, alice, { characterId: fighter, name: "Tanking", copyDefault: false });
    expect((await listGearSetTags(db, [fighter])).get(fighter)!.map((s) => [s.name, s.itemCount])).toEqual([["Default", 2], ["Fire resist", 2], ["Tanking", 0]]);
    // The copy is its own set: changing it leaves the Default set alone.
    await setGearSlot(db, alice, { characterId: fighter, setId: fire.id, slot: "chest", itemId: ids.scarab });
    expect((await getGearSet(db, fighter, null))!.slots.chest!.name).toBe("Wyrmsbane Plate Breastplate");
    expect((await getGearSet(db, fighter, fire.id))!.slots.chest!.name).toBe("Scarab Breastplate");

    await expect(createGearSet(db, alice, { characterId: fighter, name: "fire RESIST", copyDefault: false })).rejects.toThrow(/already has a gear set named/);
    await expect(createGearSet(db, alice, { characterId: fighter, name: "default", copyDefault: false })).rejects.toThrow(/Pick another name/);
    await expect(createGearSet(db, alice, { characterId: fighter, name: " ", copyDefault: false })).rejects.toThrow(/Give the gear set a name/);
    await expect(createGearSet(db, alice, { characterId: fighter, name: "x".repeat(41), copyDefault: false })).rejects.toThrow(/up to 40/);

    expect((await renameGearSet(db, alice, { characterId: fighter, setId: empty.id, name: "Main tank" })).name).toBe("Main tank");
    await expect(renameGearSet(db, alice, { characterId: fighter, setId: empty.id, name: "Fire Resist" })).rejects.toThrow(/already has/);
    const def = (await getGearSet(db, fighter, null))!.set.id!;
    await expect(renameGearSet(db, alice, { characterId: fighter, setId: def, name: "Other" })).rejects.toThrow(/can't be renamed or removed/);
    await expect(deleteGearSet(db, alice, { characterId: fighter, setId: def })).rejects.toThrow(/can't be renamed or removed/);
    await expect(deleteGearSet(db, bob, { characterId: fighter, setId: fire.id })).rejects.toBeInstanceOf(PermissionError);
    await deleteGearSet(db, alice, { characterId: fighter, setId: fire.id });
    expect((await listGearSetTags(db, [fighter])).get(fighter)!.map((s) => s.name)).toEqual(["Default", "Main tank"]);
    await expect(setGearSlot(db, alice, { characterId: fighter, setId: fire.id, slot: "chest", itemId: ids.plate })).rejects.toThrow(/is gone/);
    // Sets being added are recorded; slot changes, renames and removals aren't.
    const log = await db.select().from(auditLog).where(eq(auditLog.entityType, "gear_set")).orderBy(auditLog.id);
    expect(log.map((a) => a.summary)).toEqual([
      "Alice started the Default gear set of Rhaegar",
      "Alice added the gear set Fire resist to Rhaegar (started from the Default set, 2 items)",
      "Alice added the gear set Tanking to Rhaegar",
    ]);
  });

  it("a new set with no Default set yet starts empty, and a character can't have more than 12", async () => {
    const first = await createGearSet(db, alice, { characterId: fighter, name: "Set 1", copyDefault: true });
    expect((await getGearSet(db, fighter, first.id))!.slots).toEqual({});
    for (let i = 2; i <= 11; i++) await createGearSet(db, alice, { characterId: fighter, name: `Set ${i}`, copyDefault: false });
    await expect(createGearSet(db, alice, { characterId: fighter, name: "Set 12", copyDefault: false })).rejects.toThrow(/up to 12 gear sets/);
  });

  it("keeps one guild's gear sets out of another's", async () => {
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "chest", itemId: ids.plate });
    const other = await guildDb(2);
    expect(await getGearSet(other, fighter, null)).toBeUndefined();
    expect((await listGearSetTags(other, [fighter])).get(fighter)).toEqual([{ id: null, name: "Default", isDefault: true, itemCount: 0 }]);
  });
});

describe("the gear sets switch", () => {
  it("starts with Guild Leaders and Guild Admins", () => {
    const settings = guildSettingsSchema.parse(testSettings);
    expect(settings.features.gearSets).toBe("leaders");
    const access = (id: string, roles: ("member" | "officer")[]) => computeAccess(id, roles, testSettings);
    expect(featureEnabled(settings, "gearSets", access("900000000000000001", []))).toBe(true); // Guild Leader
    expect(featureEnabled(settings, "gearSets", access("900000000000000002", []))).toBe(true); // Guild Admin
    expect(featureEnabled(settings, "gearSets", access(OFFICER, ["officer"]))).toBe(false);
    expect(featureEnabled(settings, "gearSets", access(ALICE, ["member"]))).toBe(false);
    expect(featureInTesting(settings, "gearSets")).toBe(true);
    // The level sits between Guild Admins only and Officers for every switch.
    expect(featureEnabled({ features: { ...settings.features, events: "admins" } }, "events", access("900000000000000001", []))).toBe(false);
    expect(featureEnabled({ features: { ...settings.features, events: "leaders" } }, "events", access("900000000000000001", []))).toBe(true);
  });
});

describe("item icons", () => {
  it("builds the wiki's file address from the icon name", () => {
    expect(iconFileUrl("Itemicon0023AB")).toBe("https://static.wikitide.net/monstersandmemorieswiki/2/28/Itemicon0023AB.png");
    expect(iconFileUrl("Game_belt_leather_equipment_5d5d5d")).toBe("https://static.wikitide.net/monstersandmemorieswiki/e/e5/Game_belt_leather_equipment_5d5d5d.png");
  });

  it("reads an icon name from an item row, and nothing odd", () => {
    expect(itemInfoFromRow(ROWS.plate).iconId).toBe("Itemicon0023AA");
    expect(itemInfoFromRow({ ...ROWS.plate, icon_id: "../../etc/passwd" }).iconId).toBeUndefined();
    expect(itemInfoFromRow({ ...ROWS.plate, icon_id: "" }).iconId).toBeUndefined();
    expect(itemInfoFromRow(ROWS.band).stats).toEqual(expect.arrayContaining([{ label: "SV Corruption", value: "+3" }, { label: "SV Electric", value: "+5" }, { label: "SV Holy", value: "+2" }]));
  });

  it("the icon pass fills in icon names and the resistances older imports missed", async () => {
    // An item as an older import left it: no icon name, no corruption/electric/holy.
    const [old] = await db.insert(items).values({ name: "Ring of the Deacon" }).returning();
    await saveItemInfo(db, old!.id, { info: { slot: "FINGER", flags: ["MAGIC"], stats: [{ label: "HP", value: "+5" }, { label: "SV Fire", value: "+2" }], usableClasses: ["ALL"] } });

    expect(await startIconImportOnce(db)).toBe(true);
    expect(await startIconImportOnce(db)).toBe(false);
    const job = (await dueItemImport(db))!;
    expect(job.phase).toBe("icons");
    expect(nextImportQuery(job)).toContain("'page_name','icon_id','cor','er','hr'");
    await applyImportPage(db, job, [
      { page_name: "ring of the deacon", icon_id: "Itemicon0098AA", hr: 4, cor: -2 },
      { page_name: "Band of Sivah", icon_id: "Itemicon0098AA", cor: 3, er: 5, hr: 2 },
      { page_name: "Kukri of Blazing Flames", icon_id: "Itemicon0188AA" },
      { page_name: "Not In The List", icon_id: "Itemicon0001AA" },
    ]);
    const [ring] = await db.select().from(items).where(eq(items.id, old!.id));
    expect(ring!.iconId).toBe("Itemicon0098AA");
    expect(ring!.stats).toEqual([{ label: "HP", value: "+5" }, { label: "SV Fire", value: "+2" }, { label: "SV Corruption", value: "-2" }, { label: "SV Holy", value: "+4" }]);
    // The Band already had them from its own read: nothing doubled.
    const [band] = await db.select().from(items).where(eq(items.id, ids.band));
    expect((band!.stats as { label: string }[]).filter((s) => s.label === "SV Holy")).toHaveLength(1);
    const [done] = await db.select().from(itemImports).where(eq(itemImports.id, job.id));
    expect(done).toMatchObject({ phase: "icons", itemsRead: 4, itemsAdded: 2 });
    expect(done!.doneAt).not.toBeNull();
    const [finished] = await db.select().from(auditLog).where(eq(auditLog.action, "item.import_finished"));
    expect(finished!.summary).toBe("Filling in item icons from the Miraheze wiki finished: 4 items read, 2 given an icon");
    // Having run once, it doesn't start by itself again; a leader can run it again.
    expect(await startIconImportOnce(db)).toBe(false);
    await expect(startItemImport(db, alice, "icons")).rejects.toThrow(/Only officers/);
    await startItemImport(db, officer, "icons");
  });

  it("fetches icons in a gear set first, keeps them, and gives up on missing ones after a few tries", async () => {
    await db.insert(itemIcons).values({ iconId: "Itemicon0188AA" }).onConflictDoNothing();
    await db.update(items).set({ iconId: "Itemicon0188AA" }).where(eq(items.id, ids.kukri));
    expect(await iconCounts(db)).toEqual({ items: 6, named: 6, icons: 5, fetched: 0 });
    // The kukri's icon was listed last, but it's the one somebody is wearing.
    await setGearSlot(db, alice, { characterId: fighter, setId: null, slot: "primary", itemId: ids.kukri });
    expect(await nextIconToFetch(db)).toBe("Itemicon0188AA");
    expect((await getGearSet(db, fighter, null))!.slots.primary!.icon).toBeNull();
    await saveIcon(db, "Itemicon0188AA", { contentType: "image/png", data: Buffer.from("png bytes").toString("base64") });
    expect((await getGearSet(db, fighter, null))!.slots.primary!.icon).toBe("Itemicon0188AA");
    expect((await getItemIcon(db, "Itemicon0188AA"))!.bytes.toString()).toBe("png bytes");
    expect(await getItemIcon(db, "Itemicon0021AA")).toBeUndefined();
    expect(await getItemIcon(db, "nope")).toBeUndefined();

    const next = (await nextIconToFetch(db))!;
    expect(next).not.toBe("Itemicon0188AA");
    await failIcon(db, next, "The wiki answered 404 Not Found.");
    expect(await nextIconToFetch(db)).not.toBe(next); // waits before trying that one again
    for (let i = 0; i < 3; i++) await failIcon(db, next, "The wiki answered 404 Not Found.");
    await db.update(itemIcons).set({ nextAt: new Date(0) }).where(eq(itemIcons.iconId, next));
    const remaining = new Set<string>();
    for (let id = await nextIconToFetch(db); id && !remaining.has(id); id = await nextIconToFetch(db)) {
      remaining.add(id);
      await saveIcon(db, id, { contentType: "image/png", data: "eA==" });
    }
    expect(remaining.has(next)).toBe(false);
    expect(await iconCounts(db)).toMatchObject({ icons: 5, fetched: 4 });
  });
});
