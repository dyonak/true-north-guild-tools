/**
 * The Items tab and item pages: the whole item list in a compact shape for
 * searching, filtering and sorting in the browser, one item's droppers with
 * their zones and who has won it, and the in-game chat link.
 */
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { eventLoot, events, gearSetItems, itemAwards, items, members, mobItems, mobs, zones, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { saveItemInfo, type Item } from "./items";
import { linkDroppers } from "./scrape";
import { mirahezeUrl } from "./item-import";
import { WIKI_HOSTS, wikiKind, type ItemStat, type WikiItemPage } from "./wiki-loot";

/** The game's classes, as the wikis abbreviate them. */
export const GAME_CLASSES: [code: string, name: string][] = [
  ["ARC", "Archer"], ["BRD", "Bard"], ["BST", "Beastmaster"], ["CLR", "Cleric"], ["DRU", "Druid"],
  ["ELE", "Elementalist"], ["ENC", "Enchanter"], ["FTR", "Fighter"], ["INQ", "Inquisitor"], ["MNK", "Monk"],
  ["NEC", "Necromancer"], ["PAL", "Paladin"], ["RNG", "Ranger"], ["ROG", "Rogue"], ["SHD", "Shadow Knight"],
  ["SHM", "Shaman"], ["SPB", "Spellblade"], ["WIZ", "Wizard"],
];

/** The game's races, as the wikis abbreviate them. */
export const GAME_RACES: [code: string, name: string][] = [
  ["HUM", "Human"], ["DWF", "Dwarf"], ["DDF", "Deep Dwarf"], ["GNM", "Gnome"], ["DGN", "Deep Gnome"],
  ["HFL", "Halfling"], ["ELF", "Wood Elf"], ["HIE", "High Elf"], ["DEF", "Deep Elf"], ["GOB", "Goblin"],
  ["OGR", "Ogre"], ["TRL", "Troll"], ["VRN", "Var'nai"],
];

/** "ALL", "all classes", etc.: usable by everyone. */
const ALL_RE = /^all(\s+(classes|races))?$/i;
const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

function toCodes(values: string[], table: [string, string][]): string[] | "all" {
  const byKey = new Map<string, string>();
  for (const [code, name] of table) {
    byKey.set(norm(code), code);
    byKey.set(norm(name), code);
  }
  const out = new Set<string>();
  for (const raw of values) {
    // A value can be one name ("Shadow Knight") or several codes ("WAR CLR PAL").
    const whole = raw.trim();
    if (!whole) continue;
    if (ALL_RE.test(whole)) return "all";
    const direct = byKey.get(norm(whole));
    if (direct) {
      out.add(direct);
      continue;
    }
    for (const part of whole.split(/[\s,/]+/)) {
      if (ALL_RE.test(part)) return "all";
      const code = byKey.get(norm(part));
      if (code) out.add(code);
    }
  }
  return [...out];
}

/** A class or race name from the guild's own lists as the wikis' code ("Shadow Knight" → SHD), or null when it isn't one of the game's. */
export function gameClassCode(name: string | null | undefined): string | null {
  const codes = name ? toCodes([name], GAME_CLASSES) : [];
  return codes !== "all" && codes.length === 1 ? codes[0]! : null;
}
export function gameRaceCode(name: string | null | undefined): string | null {
  const codes = name ? toCodes([name], GAME_RACES) : [];
  return codes !== "all" && codes.length === 1 ? codes[0]! : null;
}

/** Who can use an item: class codes, "all", or [] when the wiki didn't say. */
export function itemClassCodes(item: Pick<Item, "usableClasses" | "stats">): string[] | "all" {
  const fromList = item.usableClasses ?? [];
  const fromStat = item.stats.filter((s) => /^(class|classes)$/i.test(s.label)).map((s) => s.value);
  return toCodes(fromList.length ? fromList : fromStat, GAME_CLASSES);
}

/** Which races can use an item: race codes, "all", or [] when the wiki didn't say. */
export function itemRaceCodes(item: Pick<Item, "stats">): string[] | "all" {
  return toCodes(item.stats.filter((s) => /^(race|races)$/i.test(s.label)).map((s) => s.value), GAME_RACES);
}

/** Sortable stat columns, in the order the table shows them, with the labels each wiki uses. */
export const STAT_COLUMNS = [
  { key: "ac", label: "AC", match: /^(ac|armor class)$/i },
  { key: "hp", label: "HP", match: /^(hp|hit points|health)$/i },
  { key: "mana", label: "Mana", match: /^(mana|mp)$/i },
  { key: "str", label: "STR", match: /^(str|strength)$/i },
  { key: "sta", label: "STA", match: /^(sta|stamina)$/i },
  { key: "agi", label: "AGI", match: /^(agi|agility)$/i },
  { key: "dex", label: "DEX", match: /^(dex|dexterity)$/i },
  { key: "wis", label: "WIS", match: /^(wis|wisdom)$/i },
  { key: "int", label: "INT", match: /^(int|intelligence)$/i },
  { key: "cha", label: "CHA", match: /^(cha|charisma)$/i },
  { key: "mr", label: "MR", title: "Save vs Magic", match: /^(mr|sv magic|save vs magic|magic resist(ance)?|svmagic)$/i },
  { key: "fr", label: "FR", title: "Save vs Fire", match: /^(fr|sv fire|save vs fire|fire resist(ance)?|svfire)$/i },
  { key: "cr", label: "CR", title: "Save vs Cold", match: /^(cr|sv cold|save vs cold|cold resist(ance)?|svcold)$/i },
  { key: "pr", label: "PR", title: "Save vs Poison", match: /^(pr|sv poison|save vs poison|poison resist(ance)?|svpoison)$/i },
  { key: "dr", label: "DR", title: "Save vs Disease", match: /^(dr|sv disease|save vs disease|disease resist(ance)?|svdisease)$/i },
  { key: "dmg", label: "DMG", match: /^(dmg|damage|weapon dmg|base dmg)$/i },
  { key: "delay", label: "Dly", title: "Delay", match: /^(delay|atk delay|weapon delay)$/i },
  { key: "haste", label: "Haste", match: /^haste$/i },
] as const satisfies { key: string; label: string; title?: string; match: RegExp }[];

export type StatKey = (typeof STAT_COLUMNS)[number]["key"];

/** A stat's value as a number ("+15" → 15, "25%" → 25), or null. */
export function statNumber(value: string): number | null {
  const m = /[-+]?\d+(?:\.\d+)?/.exec(value);
  return m ? Number(m[0]) : null;
}

/** An item's numbers for the sortable columns (only those it has). */
export function itemStatNumbers(stats: ItemStat[]): Partial<Record<StatKey, number>> {
  const out: Partial<Record<StatKey, number>> = {};
  for (const s of stats) {
    // "Weapon DMG: 32 ATK Delay: 37" style lines were split already; skip unknown labels.
    const col = STAT_COLUMNS.find((c) => c.match.test(s.label.trim()));
    if (!col || out[col.key] !== undefined) continue;
    const n = statNumber(s.value);
    if (n !== null) out[col.key] = n;
  }
  return out;
}

/** One row of the Items table. Short keys keep the page small with thousands of items. */
export interface ItemRow {
  id: number;
  name: string;
  slot: string | null;
  flags: string[];
  /** Class codes, or "all"; [] = unknown. */
  classes: string[] | "all";
  races: string[] | "all";
  n: Partial<Record<StatKey, number>>;
  stats: ItemStat[];
}

function asItem(r: typeof items.$inferSelect): Item {
  return { ...r, stats: Array.isArray(r.stats) ? (r.stats as ItemStat[]) : [] };
}

/** Every item, for the Items tab. */
export async function listItemRows(db: Tx): Promise<ItemRow[]> {
  const rows = await db
    .select({ id: items.id, name: items.name, slot: items.slot, flags: items.flags, stats: items.stats, usableClasses: items.usableClasses })
    .from(items)
    .orderBy(asc(sql`lower(${items.name})`));
  return rows.map((r) => {
    const stats = Array.isArray(r.stats) ? (r.stats as ItemStat[]) : [];
    return {
      id: r.id,
      name: r.name,
      slot: r.slot,
      flags: r.flags ?? [],
      classes: itemClassCodes({ usableClasses: r.usableClasses, stats }),
      races: itemRaceCodes({ stats }),
      n: itemStatNumbers(stats),
      stats,
    };
  });
}

export async function getItem(db: Tx, id: number): Promise<Item | undefined> {
  if (!Number.isInteger(id) || id <= 0) return undefined;
  const [row] = await db.select().from(items).where(eq(items.id, id));
  return row ? asItem(row) : undefined;
}

export interface ItemDrop {
  mobId: number | null;
  name: string;
  zone: string | null;
  raid: boolean;
  wikiUrl: string | null;
}

/**
 * Who drops an item, with their zones: this guild's mobs linked to the item,
 * then any older drop names the item list has that aren't linked to a mob.
 * Raid mobs come first.
 */
export async function itemDrops(db: Tx, item: Pick<Item, "id" | "dropSources">): Promise<ItemDrop[]> {
  const rows = await db
    .select({ mobId: mobs.id, name: mobs.name, kind: mobs.kind, zone: zones.name, wikiUrl: mobs.wikiUrl })
    .from(mobItems)
    .innerJoin(mobs, eq(mobs.id, mobItems.mobId))
    .leftJoin(zones, eq(zones.id, mobs.zoneId))
    .where(and(eq(mobItems.itemId, item.id), eq(mobs.active, true)))
    .orderBy(sql`case when ${mobs.kind} = 'raid' then 0 else 1 end`, asc(sql`lower(${mobs.name})`));
  const out: ItemDrop[] = rows.map((r) => ({ mobId: r.mobId, name: r.name, zone: r.zone, raid: r.kind === "raid", wikiUrl: r.wikiUrl }));
  const seen = new Set(out.map((d) => d.name.toLowerCase()));
  for (const name of item.dropSources ?? []) {
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ mobId: null, name, zone: null, raid: false, wikiUrl: null });
  }
  return out;
}

/** "Thrallmaster Zladen (Fallen Pass)", or just the name when the zone isn't known. */
export function formatDrop(d: Pick<ItemDrop, "name" | "zone">) {
  return d.zone ? `${d.name} (${d.zone})` : d.name;
}

export interface ItemWin {
  id: number;
  characterName: string | null;
  /** The winner's member, while they're still on the roster. */
  memberId: string | null;
  memberName: string | null;
  eventTitle: string;
  cost: number | null;
  wonAt: Date;
}

/**
 * Who has won an item at this guild's events, newest first. Test events are
 * left out, and so are items typed in by a name the item list didn't have.
 */
export async function itemWins(db: Tx, itemId: number): Promise<ItemWin[]> {
  return db
    .select({
      id: eventLoot.id,
      characterName: eventLoot.characterName,
      memberId: members.discordId,
      memberName: members.displayName,
      eventTitle: events.title,
      cost: eventLoot.cost,
      wonAt: eventLoot.createdAt,
    })
    .from(eventLoot)
    .innerJoin(events, eq(events.id, eventLoot.eventId))
    .leftJoin(members, eq(members.discordId, eventLoot.memberId))
    .where(and(eq(eventLoot.itemId, itemId), eq(events.testMode, false)))
    .orderBy(desc(eventLoot.createdAt), desc(eventLoot.id));
}

const LINK_ID_RE = /^[0-9a-f]{24}$/i;

/** The text to paste in game chat to link an item. */
export function gameLink(name: string, linkId: string) {
  return `<a href="item|${linkId.toLowerCase()}">[${name.trim() || "Item"}]</a>`;
}

/** The link ID in a pasted in-game link (or a bare 24-character ID); null when there isn't one. */
export function parseGameLinkId(text: string): string | null {
  const t = text.trim();
  const inLink = /item\|([0-9a-f]{24})\b/i.exec(t);
  if (inLink) return inLink[1]!.toLowerCase();
  if (LINK_ID_RE.test(t)) return t.toLowerCase();
  return null;
}


/** monstersandmemories.wiki's item address part: "Aashir's Journal (Restored)" → "aashirs-journal-restored". */
export function mmWikiSlug(name: string) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** mnm-db.com's item id: "Scroll: Polar Alignment: North" → "scroll_polar_alignment_north". */
export function mnmDbSlug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

export interface ItemSiteLink {
  label: "Miraheze Wiki" | "MnM Wiki" | "MnM DB";
  url: string;
}

/**
 * The item's page on each item site, built from its name. A wiki link we
 * already stored for that wiki wins, since it came from the wiki itself.
 */
export function itemSiteLinks(item: { name: string; wikiUrl?: string | null }): ItemSiteLink[] {
  const stored = item.wikiUrl ? wikiKind(item.wikiUrl) : null;
  const name = item.name.trim();
  return [
    { label: "Miraheze Wiki", url: stored === "miraheze" ? item.wikiUrl! : mirahezeUrl(name) },
    { label: "MnM Wiki", url: stored === "mmwiki" ? item.wikiUrl! : `https://${WIKI_HOSTS.mmwiki}/items/${mmWikiSlug(name)}` },
    { label: "MnM DB", url: `https://mnm-db.com/#/item/${encodeURIComponent(mnmDbSlug(name))}` },
  ];
}

/** Where an item is read from on a rescan: its stored wiki link, else its Miraheze page by name. */
export function itemRescanUrl(item: Pick<Item, "name" | "wikiUrl">) {
  return item.wikiUrl && wikiKind(item.wikiUrl) ? item.wikiUrl : mirahezeUrl(item.name);
}

/**
 * Stores a fresh read of an item's wiki page (an officer's Rescan): stats,
 * flags and classes replace what was kept, the game link ID is updated when
 * the page has one, and new droppers are linked.
 */
export async function applyItemRescan(db: Tx, actor: Actor, itemId: number, page: WikiItemPage) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can rescan items.");
  const item = await getItem(db, itemId);
  if (!item) throw new UserError("That item isn't on the item list.");
  if (!page.isItem || (!page.info.stats.length && !page.drops.length)) throw new UserError(`The wiki page for ${item.name} didn't have item details to read.`);
  await saveItemInfo(db, item.id, { info: page.info });
  const { added, linked } = await linkDroppers(db, item.id, page.drops);
  await recordAudit(db, actor, {
    type: "system",
    action: "item.rescanned",
    summary: `${actor.name} rescanned ${item.name} from the wiki (${page.info.stats.length} stat${page.info.stats.length === 1 ? "" : "s"}, ${linked.length} dropper${linked.length === 1 ? "" : "s"}${added.length ? `, ${added.length} new general mob${added.length === 1 ? "" : "s"}` : ""})`,
    entityType: "item",
    entityId: item.id,
    before: { stats: item.stats, gameLinkId: item.gameLinkId },
    after: { stats: page.info.stats, gameLinkId: page.info.gameLinkId ?? item.gameLinkId },
  });
  return { item, stats: page.info.stats.length, droppers: linked.length, mobsAdded: added.length };
}

export interface ItemUsage {
  /** Raid loot records naming this item (test events included). */
  loot: number;
  /** Gear set slots holding it. */
  gearSlots: number;
  /** Mobs listed as dropping it. */
  droppers: number;
}

/** Where this guild uses an item: shown before a delete. */
export async function itemUsage(db: Tx, itemId: number): Promise<ItemUsage> {
  const count = sql<number>`count(*)::int`;
  const [[loot], [gear], [drops]] = await Promise.all([
    db.select({ n: count }).from(eventLoot).where(eq(eventLoot.itemId, itemId)),
    db.select({ n: count }).from(gearSetItems).where(eq(gearSetItems.itemId, itemId)),
    db.select({ n: count }).from(mobItems).where(eq(mobItems.itemId, itemId)),
  ]);
  return { loot: loot?.n ?? 0, gearSlots: gear?.n ?? 0, droppers: drops?.n ?? 0 };
}

/** What a delete does, in words, for the confirmation and the audit entry. */
export function itemUsageText(u: ItemUsage): string {
  const parts: string[] = [];
  if (u.loot) parts.push(`${u.loot} raid loot record${u.loot === 1 ? "" : "s"} (kept, with the name and DKP unchanged)`);
  if (u.gearSlots) parts.push(`${u.gearSlots} gear set slot${u.gearSlots === 1 ? "" : "s"} (emptied)`);
  if (u.droppers) parts.push(`${u.droppers} mob drop link${u.droppers === 1 ? "" : "s"} (removed)`);
  return parts.length ? `It is used in ${parts.join(", ")}.` : "It isn't used anywhere.";
}

/**
 * Delete an item from the item list (Guild Leaders and Guild Admins). Raid
 * loot records stay, by name, with their winners and DKP untouched; they just
 * stop linking to an item page. Gear set slots holding it are emptied and its
 * mob drop links go with it.
 */
export async function deleteItem(db: Tx, actor: Actor, itemId: number) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can delete items.");
  const item = await getItem(db, itemId);
  if (!item) throw new UserError("That item isn't on the item list.");
  const usage = await itemUsage(db, item.id);
  // Old-style award rows (not written any more) would block the delete.
  await db.delete(itemAwards).where(eq(itemAwards.itemId, item.id));
  await db.delete(items).where(eq(items.id, item.id));
  await recordAudit(db, actor, {
    type: "system",
    action: "item.deleted",
    summary: `${actor.name} deleted ${item.name} from the item list`,
    entityType: "item",
    entityId: item.id,
    before: { name: item.name, wikiUrl: item.wikiUrl, gameLinkId: item.gameLinkId, stats: item.stats, usage },
  });
  return { item, usage };
}
