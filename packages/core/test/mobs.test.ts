import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { guildSettingsSchema } from "@tn/config";
import { auditLog, events, type Db } from "@tn/db";
import { eq } from "drizzle-orm";
import {
  addMob,
  cleanMobTimer,
  cleanMobWikiUrl,
  mobTimerHours,
  createEvent,
  getMob,
  listMobs,
  parseMirahezeLoot,
  parseMmWikiLoot,
  mirahezeTitle,
  saveEventType,
  saveMobLoot,
  updateMob,
  wikiKind,
  mobLinkOf,
} from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb, testSettings } from "./helpers";

// Trimmed from the real Lord Ga'Duuz pages (Dec 2026).
const MMWIKI_HTML = `<h2><span>Details</span></h2><div><a href="/items/sets">Item Sets</a><a href="/zones/glass-flats">Glass Flats</a></div>
<div><h2 class="x"><span>Notable Loot</span><span></span></h2><div role="group"></div></div><div><div><a class="chip" href="/items/robe-of-shifting-sand" data-discover="true"><svg><use href="#ps-sack"></use></svg>Robe of Shifting Sand</a><a href="/items/dust-devil-glass-flats">Dust Devil</a><a href="/items/mirage">Mirage</a></div><div><table><tbody><tr><td><a href="/items/robe-of-shifting-sand">Robe of Shifting Sand</a></td></tr><tr><td><a href="/items/mirage">Mirage</a></td></tr></tbody></table></div></div>
<div><h2><span>Common Loot</span></h2></div><div><a href="/items/crystalline-hammer">Crystalline Hammer</a><a href="/items/dusty-dragon-scale">Dusty Dragon Scale</a></div>
<h2><span>Faction Standing</span></h2><a href="/factions/sand-giants">Sand Giants</a><a href="/items/not-loot">Not loot</a>`;

const MIRAHEZE_HTML = `<table><tr><th>Lord Ga'Duuz</th></tr><tr><td><a href="/wiki/Glass_Flats" title="Glass Flats">Glass Flats</a></td></tr></table>
<h2 id="Description">Description</h2><div>Enrage timer.</div><h3 id="Known_Loot" class="mob-loot-header mw-html-heading">Known Loot</h3><div class="mob-loot-list"><ul><li><a href="/wiki/Dust_Devil" title="Dust Devil">Dust Devil</a></li><li><a href="/wiki/Robe_of_Shifting_Sand" title="Robe of Shifting Sand">Robe of Shifting Sand</a></li><li><a href="/wiki/Ga%27Duuz%27s_Fang" title="Ga'Duuz's Fang">Ga&#39;Duuz&#39;s Fang</a></li><li><a href="/wiki/File:Icon.png">img</a></li></ul></div><h3 id="Quest_Loot" class="mob-loot-header-quest mw-html-heading">Quest Loot</h3><div class="mob-loot-list-quest"><ul><li>None</li></ul></div><h3 id="Reputation_Lost">Reputation Lost</h3><div><ul><li><a href="/wiki/Sand_Giants">Sand Giants</a></li></ul></div>`;

describe("wiki loot parsing", () => {
  it("reads loot from monstersandmemories.wiki pages, once per item, with sections", () => {
    const loot = parseMmWikiLoot(MMWIKI_HTML);
    expect(loot).toEqual([
      { name: "Robe of Shifting Sand", url: "https://monstersandmemories.wiki/items/robe-of-shifting-sand", section: "Notable Loot" },
      { name: "Dust Devil", url: "https://monstersandmemories.wiki/items/dust-devil-glass-flats", section: "Notable Loot" },
      { name: "Mirage", url: "https://monstersandmemories.wiki/items/mirage", section: "Notable Loot" },
      { name: "Crystalline Hammer", url: "https://monstersandmemories.wiki/items/crystalline-hammer", section: "Common Loot" },
      { name: "Dusty Dragon Scale", url: "https://monstersandmemories.wiki/items/dusty-dragon-scale", section: "Common Loot" },
    ]);
  });

  it("reads loot from Miraheze pages and skips files and non-loot links", () => {
    const loot = parseMirahezeLoot(MIRAHEZE_HTML);
    expect(loot.map((l) => l.name)).toEqual(["Dust Devil", "Robe of Shifting Sand", "Ga'Duuz's Fang"]);
    expect(loot[2]).toEqual({ name: "Ga'Duuz's Fang", url: "https://monstersandmemories.miraheze.org/wiki/Ga%27Duuz%27s_Fang", section: "Known Loot" });
  });

  it("knows the two wikis and their page titles", () => {
    expect(wikiKind("https://monstersandmemories.wiki/npcs/lord-gaduuz")).toBe("mmwiki");
    expect(wikiKind("https://monstersandmemories.miraheze.org/wiki/Lord_Ga%27Duuz")).toBe("miraheze");
    expect(wikiKind("https://example.com/npcs/x")).toBeNull();
    expect(mirahezeTitle("https://monstersandmemories.miraheze.org/wiki/Lord_Ga%27Duuz")).toBe("Lord_Ga'Duuz");
    expect(cleanMobWikiUrl("")).toBeNull();
    expect(() => cleanMobWikiUrl("https://example.com/x")).toThrow(/must be a page on/);
  });
});

const OFFICER = "300000000000000001";
const officer = actorFor(OFFICER, ["officer"], "Olive");
const member = actorFor("300000000000000002", ["member"], "Ann");
const guild = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone" } }), timezone: "America/Chicago" };

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

describe("mobs", () => {
  it("officers add, rename, relink and retire mobs, with audit entries", async () => {
    await expect(addMob(db, member, { name: "Lord Ga'Duuz" })).rejects.toThrow(/Only officers/);
    const mob = await addMob(db, officer, { name: "Lord Ga'Duuz", wikiUrl: "https://monstersandmemories.wiki/npcs/lord-gaduuz" });
    await expect(addMob(db, officer, { name: "lord ga'duuz" })).rejects.toThrow(/already a mob/);
    await saveMobLoot(db, officer, mob.id, { loot: parseMmWikiLoot(MMWIKI_HTML) });
    expect((await getMob(db, mob.id))!.loot).toHaveLength(5);

    const same = await updateMob(db, officer, mob.id, { name: "Lord Ga'Duuz", wikiUrl: "https://monstersandmemories.wiki/npcs/lord-gaduuz" });
    expect(same.linkChanged).toBe(false);
    const moved = await updateMob(db, officer, mob.id, { wikiUrl: "https://monstersandmemories.miraheze.org/wiki/Lord_Ga%27Duuz" });
    expect(moved.linkChanged).toBe(true);
    const cleared = await updateMob(db, officer, mob.id, { wikiUrl: "" });
    expect(cleared.mob.loot).toEqual([]);

    await saveMobLoot(db, officer, mob.id, { error: "The wiki answered 503." });
    expect((await getMob(db, mob.id))!.lootError).toBe("The wiki answered 503.");

    await updateMob(db, officer, mob.id, { active: false });
    expect(await listMobs(db)).toHaveLength(0);
    expect(await listMobs(db, { includeInactive: true })).toHaveLength(1);

    const actions = (await db.select().from(auditLog).where(eq(auditLog.entityType, "mob"))).map((r) => r.action);
    expect(actions).toEqual(["mob.added", "mob.loot_updated", "mob.edited", "mob.edited", "mob.loot_failed", "mob.retired"]);
  });

  it("respawn time and variance are optional hours, stored as minutes", async () => {
    expect(cleanMobTimer({ respawnHours: null, varianceHours: null })).toEqual({ respawnMinutes: null, varianceMinutes: 0 });
    expect(cleanMobTimer({ respawnHours: 72, varianceHours: 12 })).toEqual({ respawnMinutes: 4320, varianceMinutes: 720 });
    expect(cleanMobTimer({ respawnHours: 6.5, varianceHours: null })).toEqual({ respawnMinutes: 390, varianceMinutes: 0 });
    expect(() => cleanMobTimer({ respawnHours: null, varianceHours: 2 })).toThrow(/Set a respawn time/);
    expect(() => cleanMobTimer({ respawnHours: 2, varianceHours: 3 })).toThrow(/can't be longer/);
    expect(() => cleanMobTimer({ respawnHours: 0, varianceHours: null })).toThrow(/more than 0/);

    const mob = await addMob(db, officer, { name: "Lord Ga'Duuz", timer: { respawnHours: 72, varianceHours: 12 } });
    expect(mobTimerHours(mob)).toEqual({ respawn: 72, variance: 12 });
    const { mob: edited } = await updateMob(db, officer, mob.id, { timer: { respawnHours: 24, varianceHours: null } });
    expect(mobTimerHours(edited)).toEqual({ respawn: 24, variance: 0 });
    const { mob: cleared } = await updateMob(db, officer, mob.id, { timer: { respawnHours: null, varianceHours: null } });
    expect(mobTimerHours(cleared)).toBeNull();
    const edits = await db.select().from(auditLog).where(eq(auditLog.action, "mob.edited"));
    expect(edits).toHaveLength(2);
  });

  it("mobs belong to one guild", async () => {
    await addMob(db, officer, { name: "Lord Ga'Duuz" });
    expect(await listMobs(await guildDb(2))).toHaveLength(0);
  });

  it("events are tied to a mob; event types are not", async () => {
    const mob = await addMob(db, officer, { name: "Lord Ga'Duuz" });
    const type = await saveEventType(db, officer, null, { name: "World Mob Raid", description: "Open-world raid targets", mobLink: "optional" });
    expect(type.mobId).toBeNull();
    expect(type.roleSlots).toEqual([]);
    const base = { typeId: type.id, title: "", description: null, voiceChannelId: null, roleSlots: [], signupCap: null, groupOverrides: {}, startAt: new Date(Date.now() + 3600_000) };
    const ev = await createEvent(db, officer, guild, { ...base, mobId: mob.id });
    expect((await db.select().from(events).where(eq(events.id, ev.id)))[0]!.mobId).toBe(mob.id);
    // A blank title takes the type's name.
    expect(ev.title).toBe("World Mob Raid");
    const none = await createEvent(db, officer, guild, base);
    expect(none.mobId).toBeNull();
    await expect(createEvent(db, officer, guild, { ...base, typeId: null })).rejects.toThrow(/title/);
    await expect(createEvent(db, officer, guild, { ...base, mobId: 99999 })).rejects.toThrow(/Mob not found/);
    // Some types must name a mob.
    const boss = await saveEventType(db, officer, null, { name: "Triggered Boss Raid", requiresMob: true });
    expect(boss.requiresMob).toBe(true);
    await expect(createEvent(db, officer, guild, { ...base, typeId: boss.id })).rejects.toThrow(/need a mob/);
    expect((await createEvent(db, officer, guild, { ...base, typeId: boss.id, mobId: mob.id })).mobId).toBe(mob.id);
    // Link to Mob: required makes the type mob specific too; none refuses a mob.
    expect(mobLinkOf(boss)).toBe("required");
    expect(boss.mobSpecific).toBe(true);
    const meeting = await saveEventType(db, officer, null, { name: "Guild Meeting", mobLink: "none" });
    expect(mobLinkOf(meeting)).toBe("none");
    await expect(createEvent(db, officer, guild, { ...base, typeId: meeting.id, mobId: mob.id })).rejects.toThrow(/don't have a mob/);
    expect((await createEvent(db, officer, guild, { ...base, typeId: meeting.id })).mobId).toBeNull();
    const farm = await saveEventType(db, officer, null, { name: "Item Farming", mobLink: "optional" });
    expect(farm).toMatchObject({ requiresMob: false, mobSpecific: true });
    expect((await createEvent(db, officer, guild, { ...base, typeId: farm.id })).mobId).toBeNull();
    expect((await createEvent(db, officer, guild, { ...base, typeId: farm.id, mobId: mob.id })).mobId).toBe(mob.id);
  });
});
