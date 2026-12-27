import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { guildSettingsSchema } from "@tn/config";
import { auditLog, items, members, mobItems, wikiScrapes, zones, type Db } from "@tn/db";
import {
  addEventLoot,
  addMob,
  applyItemScrape,
  applyZoneScrape,
  createCharacter,
  createEvent,
  failScrape,
  startEvent,
  type EventInput,
  getMob,
  historyScanStarted,
  historyScanStatus,
  isMirahezeItemPage,
  itemLinksIn,
  listMobs,
  mobDrops,
  nextHistoryChannel,
  nextScrape,
  parseMirahezeDrops,
  parseMirahezeZone,
  parseMmWikiDrops,
  parseMmWikiZone,
  queueItemLinks,
  queueZoneChecks,
  recordHistoryPage,
  recordLootItems,
  saveMobLoot,
  scrapeQueueStatus,
  startHistoryScan,
  suggestMobs,
  updateMob,
  upgradeMob,
  type WikiItemPage,
} from "../src/index";
import { actorFor, guildDb, setupDb, teardownDb, testSettings } from "./helpers";

// Trimmed from the real pages (Dec 2026): monstersandmemories.wiki/npcs/bone-construct and /items/*.
const MM_NPC = `<nav aria-label="Breadcrumb"><a href="/">Home</a><a href="/npcs">NPCs</a><a style="x" href="/zones/tomb-of-the-last-wyrmsbane" data-discover="true">Tomb of the Last Wyrmsbane</a><span>Bone Construct</span></nav>
<h3>Where</h3><div class="flex"><span class="text-xs">Zone</span><span class="text-xs font-medium"><a class="hover:underline" style="color:hsl(var(--primary))" title="Tomb of the Last Wyrmsbane (zone)" href="/zones/tomb-of-the-last-wyrmsbane" data-discover="true">Tomb of the Last Wyrmsbane</a></span></div>`;

const MM_ITEM_ONE = `<h1 class="text-3xl">Chain of the Construct</h1><a title="Dropped by a raid target: Bone Construct" href="/npcs/bone-construct">Raid drop · <!-- -->Bone Construct</a>
<h3 class="text-xs">Dropped by</h3><div class="overflow-x-auto"><table class="loot-table"><thead><tr><th scope="col"><button type="button">Source</button></th></tr></thead><tbody><tr><td class="lt-item"><a class="font-medium underline" style="color:hsl(var(--primary))" href="/npcs/bone-construct" data-discover="true">Bone Construct</a></td></tr></tbody></table></div><p>Also seen in <span><a href="/zones/tomb-of-the-last-wyrmsbane">Tomb of the Last Wyrmsbane</a></span> (no source recorded).</p>`;

const MM_ITEM_MANY = `<h3 class="text-xs">Dropped by<span class="font-normal"> · <!-- -->from recorded kills</span></h3><div><table class="loot-table"><thead><tr><th>Source</th><th>Zone</th><th>Rarity</th></tr></thead><tbody><tr><td class="lt-item"><a class="font-medium" href="/npcs/a-crystallized-suncaller" data-discover="true">a crystallized suncaller</a></td><td><a class="hover:underline" href="/zones/glass-flats" data-discover="true">Glass Flats</a></td><td><span>Common</span></td></tr><tr><td class="lt-item"><a class="font-medium" href="/npcs/an-elven-thaumaturge" data-discover="true">an elven thaumaturge</a></td><td><a class="hover:underline" href="/zones/evershade-weald" data-discover="true">Evershade Weald</a></td><td>Common</td></tr></tbody></table></div><h2>Price</h2><a href="/npcs/a-vendor">a vendor</a>`;

// Trimmed from the Miraheze API's parsed HTML (Chain_of_the_Construct and Bone_Construct).
const MH_ITEM = `<div class="mw-parser-output"><div class="item-box"><div class="item-title-frame"><span class="item-title">Chain of the Construct</span></div><div class="item-stat-row">MAGIC &#8195; NODROP</div><div class="item-stat-row">Slot: WAIST</div></div>
<div class="item-data-container"><h2 id="Bought_From" class="item-section-title">Bought From</h2><ul class="esec"><li class="item-placeholder">This item has no info.</li></ul><h2 id="Drops_From" class="item-section-title mw-html-heading">Drops From</h2><div style="display:block"><div class="mw-collapsible mw-collapsed item-drops-wrapper"><div class="mw-collapsible-toggle"><a href="/wiki/Tomb_of_the_Last_Wyrmsbane" title="Tomb of the Last Wyrmsbane">Tomb of the Last Wyrmsbane</a></div><div class="mw-collapsible-content"><ul><li><a href="/wiki/Bone_Construct" title="Bone Construct">Bone Construct</a></li><li><a href="/wiki/Timmon_Bell" title="Timmon Bell">Timmon Bell</a></li></ul></div></div><div class="mw-collapsible item-drops-wrapper"><div class="mw-collapsible-toggle"><a href="/wiki/Glass_Flats" title="Glass Flats">Glass Flats</a></div><div class="mw-collapsible-content"><ul><li><a href="/wiki/Bone_Construct" title="Bone Construct">Bone Construct</a></li><li><a href="/wiki/Ga%27Duuz" title="Ga'Duuz">Ga&#39;Duuz</a></li></ul></div></div></div><h2 id="Quest_Related" class="item-section-title">Quest Related</h2><ul><li><a href="/wiki/Someone">Someone</a></li></ul></div></div>`;

const MH_MOB = `<table class="mob-stats-box"><tbody><tr><th colspan="2">Bone Construct</th></tr><tr><td class="mob-label">Race</td><td><span class="mob-value">Skeleton</span></td></tr><tr><th colspan="2" class="mob-stats-header-sub">Spawn</th></tr><tr><td class="mob-label">Zone</td><td><span class="mob-value"><a href="/wiki/Tomb_of_the_Last_Wyrmsbane" title="Tomb of the Last Wyrmsbane">Tomb of the Last Wyrmsbane</a></span></td></tr></tbody></table>`;

const TOMB = { name: "Tomb of the Last Wyrmsbane", url: "https://monstersandmemories.wiki/zones/tomb-of-the-last-wyrmsbane" };

describe("wiki pages: zones and droppers", () => {
  it("reads a mob's zone from both wikis", () => {
    expect(parseMmWikiZone(MM_NPC)).toEqual(TOMB);
    expect(parseMirahezeZone(MH_MOB)).toEqual({ name: "Tomb of the Last Wyrmsbane", url: "https://monstersandmemories.miraheze.org/wiki/Tomb_of_the_Last_Wyrmsbane" });
    expect(parseMmWikiZone("<h1>x</h1>")).toBeNull();
    expect(parseMirahezeZone("<p>no box</p>")).toBeNull();
  });

  it("reads who drops an item on monstersandmemories.wiki, with zones when listed", () => {
    expect(parseMmWikiDrops(MM_ITEM_ONE)).toEqual([{ name: "Bone Construct", url: "https://monstersandmemories.wiki/npcs/bone-construct", zone: null }]);
    expect(parseMmWikiDrops(MM_ITEM_MANY)).toEqual([
      { name: "a crystallized suncaller", url: "https://monstersandmemories.wiki/npcs/a-crystallized-suncaller", zone: { name: "Glass Flats", url: "https://monstersandmemories.wiki/zones/glass-flats" } },
      { name: "an elven thaumaturge", url: "https://monstersandmemories.wiki/npcs/an-elven-thaumaturge", zone: { name: "Evershade Weald", url: "https://monstersandmemories.wiki/zones/evershade-weald" } },
    ]);
    expect(parseMmWikiDrops("<h1>No drops</h1>")).toEqual([]);
  });

  it("caps very common drops at the 25 likeliest droppers", () => {
    const rows = Array.from({ length: 40 }, (_, i) => `<tr><td><a href="/npcs/mob-${i}">mob ${i}</a></td></tr>`).join("");
    expect(parseMmWikiDrops(`<h3>Dropped by</h3><table><tbody>${rows}</tbody></table>`)).toHaveLength(25);
  });

  it("reads who drops an item on Miraheze, grouped by zone, once per mob", () => {
    const drops = parseMirahezeDrops(MH_ITEM);
    expect(drops.map((d) => [d.name, d.zone?.name])).toEqual([
      ["Bone Construct", "Tomb of the Last Wyrmsbane"],
      ["Timmon Bell", "Tomb of the Last Wyrmsbane"],
      ["Ga'Duuz", "Glass Flats"],
    ]);
    expect(isMirahezeItemPage(MH_ITEM)).toBe(true);
    expect(isMirahezeItemPage(MH_MOB)).toBe(false);
  });

  it("finds item links in a message", () => {
    const msg = `look at https://monstersandmemories.wiki/items/chain-of-the-construct! and <https://www.monstersandmemories.miraheze.org/wiki/Ga'Duuz's Fang>
      also [link](https://monstersandmemories.miraheze.org/wiki/Chain_of_the_Construct) https://monstersandmemories.wiki/npcs/bone-construct
      https://monstersandmemories.wiki/items/sets https://monstersandmemories.miraheze.org/wiki/File:x.png https://example.com/items/x
      https://monstersandmemories.wiki/items/chain-of-the-construct`;
    expect(itemLinksIn(msg)).toEqual([
      "https://monstersandmemories.wiki/items/chain-of-the-construct",
      "https://monstersandmemories.miraheze.org/wiki/Ga'Duuz's",
      "https://monstersandmemories.miraheze.org/wiki/Chain_of_the_Construct",
    ]);
    expect(itemLinksIn("https://monstersandmemories.miraheze.org/wiki/Ga%27Duuz%27s_Fang")).toEqual(["https://monstersandmemories.miraheze.org/wiki/Ga'Duuz's_Fang"]);
  });
});

const TZ = "America/Chicago";
function eventInput(over: Partial<EventInput> = {}): EventInput {
  return { typeId: null, title: "Bones", description: null, voiceChannelId: null, roleSlots: [], signupCap: null, groupOverrides: {}, startAt: new Date(Date.now() + 3 * 3600_000), ...over };
}

const officer = actorFor("300000000000000001", ["officer"], "Olive");
const member = actorFor("300000000000000002", ["member"], "Ann");

let db: Db;
beforeEach(async () => {
  db = await setupDb();
});
afterAll(teardownDb);

const CHAIN = "https://monstersandmemories.wiki/items/chain-of-the-construct";
const chainPage = (drops: WikiItemPage["drops"]): WikiItemPage => ({
  name: "Chain of the Construct",
  info: { slot: "WAIST", flags: ["MAGIC"], stats: [{ label: "AC", value: "12" }], usableClasses: ["ALL"] },
  drops,
  isItem: true,
});

describe("reading linked items", () => {
  it("adds the item, its droppers as general mobs with zones, and links them", async () => {
    const message = { channelId: "400000000000000001", messageId: "400000000000000002" };
    expect(await queueItemLinks(db, member, [CHAIN], { message })).toBe(1);
    expect(await queueItemLinks(db, member, [CHAIN])).toBe(0); // already waiting
    const job = (await nextScrape(db))!;
    // The message that linked it is kept, so the bot can mark it once the item is added.
    expect(job).toMatchObject({ kind: "item", url: CHAIN, requestedByName: "Ann", ...message });
    const done = await applyItemScrape(db, job, chainPage([{ name: "Bone Construct", url: "https://monstersandmemories.wiki/npcs/bone-construct", zone: TOMB }]));
    expect(done).toMatchObject({ added: true });

    const [item] = await db.select().from(items);
    expect(item).toMatchObject({ name: "Chain of the Construct", wikiUrl: CHAIN, slot: "WAIST", dropSources: ["Bone Construct"] });
    const general = await listMobs(db, { kind: "general" });
    expect(general).toHaveLength(1);
    expect(general[0]).toMatchObject({ name: "Bone Construct", kind: "general", zoneName: "Tomb of the Last Wyrmsbane", wikiUrl: "https://monstersandmemories.wiki/npcs/bone-construct" });
    expect((await mobDrops(db)).get(general[0]!.id)!.map((i) => i.name)).toEqual(["Chain of the Construct"]);
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, "item.scraped"));
    expect(audit[0]!.summary).toBe("Ann linked Chain of the Construct; added it to the item list; drops from Bone Construct; new general mob: Bone Construct");
    expect(audit[0]!.actorId).toBe(member.discordId);
    expect(await nextScrape(db)).toBeUndefined();

    // Known now: linking it again queues nothing.
    expect(await queueItemLinks(db, member, [CHAIN])).toBe(0);
  });

  it("links droppers to existing raid mobs instead of adding general ones, and fills in their zone", async () => {
    const raid = await addMob(db, officer, { name: "Bone Construct" });
    await queueItemLinks(db, member, [CHAIN]);
    await applyItemScrape(db, (await nextScrape(db))!, chainPage([{ name: "bone construct", url: "https://monstersandmemories.wiki/npcs/bone-construct", zone: TOMB }]));
    expect(await listMobs(db, { kind: "general" })).toHaveLength(0);
    const mob = (await getMob(db, raid.id))!;
    expect(mob).toMatchObject({ kind: "raid", zoneName: TOMB.name, wikiUrl: "https://monstersandmemories.wiki/npcs/bone-construct" });
    expect(await db.select().from(mobItems)).toHaveLength(1);
  });

  it("an item can drop from many mobs; mobs and zones are shared between items", async () => {
    await queueItemLinks(db, member, [CHAIN, "https://monstersandmemories.wiki/items/bone-chips"]);
    const glass = { name: "Glass Flats", url: "https://monstersandmemories.wiki/zones/glass-flats" };
    const a = { name: "a crystallized giant", url: "https://monstersandmemories.wiki/npcs/a-crystallized-giant", zone: glass };
    const b = { name: "a crystallized fakir", url: "https://monstersandmemories.wiki/npcs/a-crystallized-fakir", zone: glass };
    await applyItemScrape(db, (await nextScrape(db))!, chainPage([a, b]));
    await applyItemScrape(db, (await nextScrape(db))!, { ...chainPage([a]), name: "Bone Chips" });
    expect((await listMobs(db, { kind: "general" })).map((m) => m.name)).toEqual(["a crystallized fakir", "a crystallized giant"]);
    expect(await db.select().from(zones)).toHaveLength(1);
    const drops = await mobDrops(db);
    const giant = (await listMobs(db)).find((m) => m.name === "a crystallized giant")!;
    expect(drops.get(giant.id)!.map((i) => i.name)).toEqual(["Bone Chips", "Chain of the Construct"]);
  });

  it("skips pages that aren't items, and retries failed reads before giving up", async () => {
    await queueItemLinks(db, member, ["https://monstersandmemories.miraheze.org/wiki/Bone_Construct", CHAIN]);
    const first = (await nextScrape(db))!;
    await applyItemScrape(db, first, { ...chainPage([]), isItem: false });
    expect(await db.select().from(items)).toHaveLength(0);

    let job = (await nextScrape(db))!;
    await failScrape(db, job, "The wiki answered 503.");
    expect(await nextScrape(db)).toBeUndefined(); // waiting 5 minutes
    for (let i = 0; i < 2; i++) {
      await db.update(wikiScrapes).set({ nextAttemptAt: new Date(0) }).where(eq(wikiScrapes.id, job.id));
      job = (await nextScrape(db))!;
      await failScrape(db, job, "The wiki answered 503.");
    }
    const [row] = await db.select().from(wikiScrapes).where(eq(wikiScrapes.id, job.id));
    expect(row!.doneAt).not.toBeNull();
    expect(row!.result).toBe("failed: The wiki answered 503.");
    expect(await scrapeQueueStatus(db)).toEqual({ waiting: 0, failed: 1 });
    // A day later, linking it again tries again.
    expect(await queueItemLinks(db, member, [CHAIN])).toBe(0);
    await db.update(wikiScrapes).set({ doneAt: new Date(Date.now() - 2 * 86_400_000) }).where(eq(wikiScrapes.id, job.id));
    expect(await queueItemLinks(db, member, [CHAIN])).toBe(1);
  });

  it("the queue belongs to one guild", async () => {
    await queueItemLinks(db, member, [CHAIN]);
    expect(await nextScrape(await guildDb(2))).toBeUndefined();
  });
});

describe("raid and general mobs", () => {
  it("officers upgrade a general mob to a raid mob; general mobs stay out of timers and events", async () => {
    await queueItemLinks(db, member, [CHAIN]);
    await applyItemScrape(db, (await nextScrape(db))!, chainPage([{ name: "Bone Construct", url: "https://monstersandmemories.wiki/npcs/bone-construct", zone: TOMB }]));
    const [general] = await listMobs(db, { kind: "general" });
    expect(await suggestMobs(db, "bone")).toEqual([]);
    await expect(updateMob(db, officer, general!.id, { timer: { respawnHours: 2, varianceHours: null } })).rejects.toThrow(/Upgrade Bone Construct/);
    const g = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone" } }), timezone: TZ };
    await expect(createEvent(db, officer, g, eventInput({ mobId: general!.id }))).rejects.toThrow(/general mob/);

    await expect(upgradeMob(db, member, general!.id)).rejects.toThrow(/Only officers/);
    await upgradeMob(db, officer, general!.id);
    await expect(upgradeMob(db, officer, general!.id)).rejects.toThrow(/already a raid mob/);
    expect((await suggestMobs(db, "bone")).map((m) => m.name)).toEqual(["Bone Construct"]);
    expect(await listMobs(db, { kind: "raid" })).toHaveLength(1);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "mob.upgraded")))[0]!.summary).toBe("Olive upgraded Bone Construct to a raid mob");
  });

  it("existing mobs get their zone checked once; reading a raid mob's loot stores its zone and links its items", async () => {
    const withLink = await addMob(db, officer, { name: "Bone Construct", wikiUrl: "https://monstersandmemories.wiki/npcs/bone-construct" });
    await addMob(db, officer, { name: "No Link" });
    expect(await queueZoneChecks(db)).toBe(1);
    expect(await queueZoneChecks(db)).toBe(0);
    const job = (await nextScrape(db))!;
    expect(job).toMatchObject({ kind: "mob_zone", mobId: withLink.id });
    await applyZoneScrape(db, job, TOMB);
    expect((await getMob(db, withLink.id))!.zoneName).toBe(TOMB.name);
    expect(await queueZoneChecks(db)).toBe(0);

    const ga = await addMob(db, officer, { name: "Lord Ga'Duuz", wikiUrl: "https://monstersandmemories.wiki/npcs/lord-gaduuz" });
    const loot = [{ name: "Dust Devil", url: "https://monstersandmemories.wiki/items/dust-devil", section: "Notable Loot" }];
    await saveMobLoot(db, officer, ga.id, { loot, zone: { name: "Glass Flats", url: "https://monstersandmemories.wiki/zones/glass-flats" } });
    await recordLootItems(db, officer, ga.name, loot, { mobId: ga.id });
    const mob = (await getMob(db, ga.id))!;
    expect(mob.zoneName).toBe("Glass Flats");
    expect(mob.zoneCheckedAt).not.toBeNull();
    expect((await mobDrops(db)).get(ga.id)!.map((i) => i.name)).toEqual(["Dust Devil"]);
    // Changing the link clears the zone so it's read again.
    const { mob: moved } = await updateMob(db, officer, ga.id, { wikiUrl: "https://monstersandmemories.miraheze.org/wiki/Lord_Ga%27Duuz" });
    expect(moved.zoneId).toBeNull();
  });

  it("/event item add with a wiki link queues the page for its droppers when item link reading is on", async () => {
    await db.insert(members).values({ discordId: member.discordId!, displayName: "Ann", username: "ann", roles: ["member"] });
    await createCharacter(db, member, { name: "Annclr", className: "Cleric" });
    const run = async (itemScraping: "off" | "officers") => {
      const g = { settings: guildSettingsSchema.parse({ ...testSettings, features: { events: "everyone", itemScraping } }), timezone: TZ };
      const ev = await createEvent(db, officer, g, eventInput());
      await startEvent(db, ev.id, TZ);
      await addEventLoot(db, officer, g, ev.id, CHAIN, "Annclr", { name: "Chain of the Construct", info: null });
    };
    await run("off");
    expect(await scrapeQueueStatus(db)).toEqual({ waiting: 0, failed: 0 });
    // On: queued even though the item is known now, since its droppers aren't.
    await run("officers");
    expect(await scrapeQueueStatus(db)).toEqual({ waiting: 1, failed: 0 });
  });
});

describe("one-time read of past messages", () => {
  it("starts once, tracks each channel, and reports progress", async () => {
    expect(await historyScanStarted(db)).toBe(false);
    expect(await historyScanStatus(db)).toBeNull();
    const now = new Date("2026-12-20T12:00:00Z");
    expect(await startHistoryScan(db, [{ id: "500000000000000001", name: "general" }, { id: "500000000000000002", name: "loot" }], now)).toBe(2);
    expect(await startHistoryScan(db, [{ id: "500000000000000003", name: "new" }], now)).toBe(0);
    const first = (await nextHistoryChannel(db))!;
    expect(first.untilAt).toEqual(new Date("2026-11-20T12:00:00Z"));
    await recordHistoryPage(db, first.channelId, { oldestId: "600000000000000001", read: 100, queued: 2, done: false });
    expect((await nextHistoryChannel(db))!).toMatchObject({ channelId: first.channelId, beforeId: "600000000000000001" });
    await recordHistoryPage(db, first.channelId, { oldestId: "600000000000000000", read: 40, queued: 1, done: true });
    const second = (await nextHistoryChannel(db))!;
    expect(second.channelId).not.toBe(first.channelId);
    await recordHistoryPage(db, second.channelId, { oldestId: null, read: 0, queued: 0, done: true });
    expect(await nextHistoryChannel(db)).toBeUndefined();
    expect(await historyScanStatus(db)).toMatchObject({ channels: 2, done: 2, messages: 140, links: 3 });
    expect(await historyScanStarted(await guildDb(2))).toBe(false);
  });

  it("a server with no readable channels is marked done so it isn't started again", async () => {
    expect(await startHistoryScan(db, [])).toBe(0);
    expect(await historyScanStarted(db)).toBe(true);
    expect(await nextHistoryChannel(db)).toBeUndefined();
  });
});
