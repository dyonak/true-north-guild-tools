import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import type { Access } from "./access";
import { characters, classes, eventLoot, events, eventSignups, items, members, mobs, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { canEditEvent, requireDkpEvent, type EventRow } from "./events";
import { chargeItem, MAX_AMOUNT, refundItem } from "./dkp";
import { featureEnabled } from "./guild-settings";
import { saveItemInfo, type Item } from "./items";
import { inferTod } from "./pop";
import { itemLinksIn, queueItemLinks } from "./scrape";
import { fetchWikiItem, wikiKind, type ItemInfo, type ItemStat } from "./wiki-loot";

export type LootRow = typeof eventLoot.$inferSelect;

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** Item list matches for autocomplete: names starting with the text first, then names containing it. */
export async function suggestItems(db: Tx, text: string, limit = 25) {
  const q = text.trim();
  const rows = await db
    .select({ id: items.id, name: items.name })
    .from(items)
    .where(q ? or(ilike(items.name, `%${q.replace(/[%_\\]/g, "\\$&")}%`), eq(items.wikiUrl, q)) : undefined)
    .orderBy(sql`case when lower(${items.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, asc(sql`lower(${items.name})`))
    .limit(limit);
  return rows;
}

function cleanUrl(u: string) {
  return u.trim().replace(/[#?].*$/, "").replace(/\/+$/, "");
}

/** A wiki link's page name: ".../wiki/Rusty_Sword" → "Rusty Sword". */
export function nameFromUrl(url: string) {
  const last = cleanUrl(url).split("/").pop() ?? "";
  let name = last;
  try {
    name = decodeURIComponent(last);
  } catch {
    // keep as is
  }
  return name.replace(/_/g, " ").trim();
}

/** Finds the item a /loot add entry means: a wiki link or a name. Unknown items are kept as typed. */
/** What a pasted wiki link's page says (read before the database work, outside any transaction). */
export interface WikiLookup {
  name: string | null;
  info: ItemInfo | null;
  error?: string;
}

/** A pasted link to a wiki we can read, cleaned; null for anything else. */
export function pastedWikiLink(raw: string): string | null {
  const text = raw.trim();
  return /^https?:\/\//i.test(text) && wikiKind(text) ? cleanUrl(text) : null;
}

export async function itemByUrl(db: Tx, url: string) {
  const [row] = await db.select().from(items).where(sql`lower(regexp_replace(${items.wikiUrl}, '/+$', '')) = ${cleanUrl(url).toLowerCase()}`).limit(1);
  return row;
}

/** Reads an item page for its name and stats. Call it outside any transaction: the wiki can be slow. */
export async function readWikiItem(url: string): Promise<WikiLookup> {
  try {
    const page = await fetchWikiItem(url);
    return { name: page.name, info: page.info };
  } catch (err) {
    return { name: null, info: null, error: err instanceof UserError ? err.message : "Couldn't read the wiki page." };
  }
}

export async function resolveLootItem(db: Tx, raw: string, wiki?: WikiLookup): Promise<{ itemId: number | null; name: string; url: string | null; added?: boolean }> {
  const text = raw.trim();
  if (!text) throw new UserError("Name the item, or paste its wiki link.");
  if (/^https?:\/\//i.test(text)) {
    const url = cleanUrl(text);
    const byUrl = await itemByUrl(db, url);
    if (byUrl) return { itemId: byUrl.id, name: byUrl.name, url: byUrl.wikiUrl };
    const name = wiki?.name || nameFromUrl(url);
    if (!name) throw new UserError("That link doesn't name an item.");
    const [byName] = await db.select().from(items).where(sql`lower(${items.name}) = ${name.toLowerCase()}`).limit(1);
    if (byName) return { itemId: byName.id, name: byName.name, url: byName.wikiUrl ?? url };
    // A link to a wiki we can read: add the item to the item list, with the stats read from its page.
    if (wikiKind(url)) {
      const [row] = await db.insert(items).values({ name: name.slice(0, 120), wikiUrl: url }).onConflictDoNothing().returning();
      if (row) {
        await saveItemInfo(db, row.id, wiki?.info ? { info: wiki.info } : { error: wiki?.error ?? "Not read yet." });
        return { itemId: row.id, name: row.name, url, added: true };
      }
    }
    return { itemId: null, name: name.slice(0, 120), url };
  }
  const [byName] = await db.select().from(items).where(sql`lower(${items.name}) = ${text.toLowerCase()}`).limit(1);
  if (byName) return { itemId: byName.id, name: byName.name, url: byName.wikiUrl };
  return { itemId: null, name: text.replace(/\s+/g, " ").slice(0, 120), url: null };
}

/** Who may add items to an event: any applicant or above. Test events stay with the people who can edit them. */
export function canAddLoot(access: Access | null | undefined, actorId: string | null | undefined, ev: Pick<EventRow, "createdBy" | "testMode"> & { awardsDkp?: boolean }) {
  if (ev.awardsDkp === false) return false;
  return canEditEvent(access, actorId, ev) || (!!access?.isGuildMember && !ev.testMode);
}

/** Who may take an item back: officers, the event's creator, or whoever added it. */
export function canRemoveLoot(access: Access | null | undefined, actorId: string | null | undefined, ev: Pick<EventRow, "createdBy">, loot: Pick<LootRow, "addedBy">) {
  return canEditEvent(access, actorId, ev) || (!!access?.isGuildMember && !!actorId && loot.addedBy === actorId);
}

/**
 * Who may say what an item cost: officers and the event's creator for anyone,
 * and the high bidder for an item their own character won (Dustin,
 * 2026-12-22), since a cost is charged to the winner.
 */
/**
 * Once DKP is open to Everyone, every item added to a DKP event needs its cost,
 * at least 1 (Dustin, 2026-12-28). Not while DKP is still being tested, and not
 * at an event that started before DKP did, where nothing counts.
 */
export const MIN_ITEM_COST = 1;
export function itemCostRequired(guild: GuildLike, ev: Pick<EventRow, "awardsDkp" | "beforeDkpStart">) {
  return guild.settings.features.dkp === "everyone" && ev.awardsDkp && !ev.beforeDkpStart;
}

export function canSetItemCost(access: Access | null | undefined, actorId: string | null | undefined, ev: Pick<EventRow, "createdBy">, winnerId: string) {
  return canEditEvent(access, actorId, ev) || (!!access?.isGuildMember && !!actorId && winnerId === actorId);
}

function requireLootOpen(guild: GuildLike, actor: Actor, ev: EventRow) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "items");
  if (ev.status === "scheduled") throw new UserError("Loot can be recorded once the event has started.");
  if (ev.status !== "live") throw new UserError("This event is closed, so its loot is locked.");
}

/** Roster characters for autocomplete, any member's: names starting with the text first. */
export async function suggestRosterCharacters(db: Tx, text: string, limit = 25) {
  const q = text.trim().replace(/[%_\\]/g, "");
  return db
    .select({ id: characters.id, name: characters.name, memberName: members.displayName })
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .where(q ? ilike(characters.name, `%${q}%`) : undefined)
    .orderBy(sql`case when lower(${characters.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, asc(characters.name))
    .limit(limit);
}

/** Records an item that dropped at a running event and the character who won it. */
/**
 * `opts.announce`: the add didn't come through Discord (the site), so the bot
 * posts it in the event's discussion thread on its next pass.
 */
export async function addEventLoot(db: Tx, actor: Actor, guild: GuildLike, eventId: number, raw: string, characterName: string, wiki?: WikiLookup, cost?: number | null, opts: { announce?: boolean } = {}) {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId));
  if (!ev) throw new UserError("Event not found.");
  requireDkpEvent(ev, "items");
  if (!canAddLoot(actor.access, actor.discordId, ev)) throw new PermissionError("Only guild applicants and members can record loot.");
  requireLootOpen(guild, actor, ev);
  const costRequired = itemCostRequired(guild, ev);
  if (costRequired && cost == null) throw new UserError(`Every item needs its cost: enter the winning bid, at least ${MIN_ITEM_COST} DKP.`);
  if (cost != null) {
    if (!featureEnabled(guild.settings, "dkp", actor.access)) throw new UserError("Item costs can't be recorded yet. Leave cost empty.");
    const min = costRequired ? MIN_ITEM_COST : 0;
    if (!Number.isInteger(cost) || cost < min || cost > MAX_AMOUNT) throw new UserError(`The cost must be a whole number from ${min} to ${MAX_AMOUNT}.`);
  }
  const who = characterName.trim();
  const [character] = who ? await db.select().from(characters).where(sql`lower(${characters.name}) = ${who.toLowerCase()}`).limit(1) : [];
  if (!character) throw new UserError(who ? `There's no character called ${who} on the roster.` : "Pick the character who won the item.");
  if (cost != null && !canSetItemCost(actor.access, actor.discordId, ev, character.memberId)) {
    throw new PermissionError(
      costRequired
        ? "Every item needs its cost, and you can only enter a cost for an item one of your own characters won. For anyone else, the winner, an officer or the event's creator adds it."
        : "You can only enter a cost for an item one of your own characters won. For anyone else, an officer or the event's creator enters it. Leave cost empty.",
    );
  }
  const item = await resolveLootItem(db, raw, wiki);
  const [row] = await db
    .insert(eventLoot)
    .values({ eventId, itemId: item.itemId, name: item.name, url: item.url, characterId: character.id, characterName: character.name, memberId: character.memberId, cost: cost ?? null, addedBy: actor.discordId, announce: !!opts.announce })
    .returning();
  await chargeItem(db, actor, row!, ev.title);
  await db.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, eventId));
  await recordAudit(db, actor, {
    type: "event",
    action: "event.loot_added",
    summary: `${actor.name} recorded ${item.name} for ${character.name} at ${ev.title}${cost != null ? ` (cost ${cost})` : ""}`,
    entityType: "event",
    entityId: eventId,
    after: { name: item.name, itemId: item.itemId, url: item.url, character: character.name, memberId: character.memberId },
  });
  // A wiki link: have the bot read the page for the mobs that drop it (unless we already know them).
  if (item.url && featureEnabled(guild.settings, "itemScraping", actor.access)) {
    const links = itemLinksIn(item.url);
    if (links.length) await queueItemLinks(db, actor, links, { evenIfKnown: true });
  }
  // The first item at a mob's event is when it died, unless someone entered a time of death.
  const todSet = await inferTod(db, ev, "item");
  // An item never records a kill, a no kill or an attendance check (Dustin, 2026-12-27): those come from the Kill and No Kill buttons and commands.
  const killed = null;
  if (item.added) {
    await recordAudit(db, actor, { type: "system", action: "item.added", summary: `${actor.name} added ${item.name} to the item list from its wiki link`, entityType: "item", entityId: item.itemId!, after: { name: item.name, url: item.url } });
  }
  // Their own win with no cost: the reply reminds them, since nothing was charged.
  const costMissing = !cost && character.memberId === actor.discordId && featureEnabled(guild.settings, "dkp", actor.access);
  return { loot: row!, costMissing, event: ev, known: item.itemId !== null, added: !!item.added, todSet, todRecorded: !!killed };
}

/** Takes back an item recorded by mistake, while the event is still running. */
export async function removeEventLoot(db: Tx, actor: Actor, guild: GuildLike, lootId: number) {
  const [loot] = await db.select().from(eventLoot).where(eq(eventLoot.id, lootId));
  if (!loot) throw new UserError("That loot entry no longer exists.");
  const [ev] = await db.select().from(events).where(eq(events.id, loot.eventId));
  if (!canRemoveLoot(actor.access, actor.discordId, ev!, loot)) throw new PermissionError("Only officers, the event's creator, or whoever added the item can remove it.");
  requireLootOpen(guild, actor, ev!);
  await refundItem(db, actor, loot, ev!.title);
  await db.delete(eventLoot).where(eq(eventLoot.id, lootId));
  await db.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, loot.eventId));
  await recordAudit(db, actor, {
    type: "event",
    action: "event.loot_removed",
    summary: `${actor.name} removed ${loot.name}${loot.characterName ? ` (${loot.characterName})` : ""} from the items of ${ev!.title}`,
    entityType: "event",
    entityId: loot.eventId,
    before: { name: loot.name, itemId: loot.itemId, url: loot.url },
  });
  return { loot, event: ev! };
}

export async function listEventLoot(db: Tx, eventId: number): Promise<LootRow[]> {
  return db.select().from(eventLoot).where(eq(eventLoot.eventId, eventId)).orderBy(asc(eventLoot.createdAt), asc(eventLoot.id));
}

/** The event whose channel or discussion thread this is. Any other channel or thread has none. */
export async function eventForChannel(db: Tx, channelId: string) {
  const [ev] = await db
    .select()
    .from(events)
    .where(or(eq(events.channelId, channelId), eq(events.threadId, channelId)));
  return ev;
}

/** One item from the list by exact name (any case), with its stats. */
export async function findItem(db: Tx, name: string): Promise<Item | undefined> {
  const [row] = await db.select().from(items).where(sql`lower(${items.name}) = ${name.trim().toLowerCase()}`).limit(1);
  return row ? { ...row, stats: Array.isArray(row.stats) ? (row.stats as ItemStat[]) : [] } : undefined;
}

// ---------------------------------------------------------------------------
// The raid panel's Add Item and Delete Item forms
// ---------------------------------------------------------------------------

/** Most options one Discord pick list can hold. */
const PICK_LIMIT = 25;

/** Why this person can't add or delete items at this event right now; throws it. */
export function requireItemButtons(guild: GuildLike, actor: Actor, ev: EventRow, what: "add" | "delete") {
  requireDkpEvent(ev, "items");
  if (what === "add" && !canAddLoot(actor.access, actor.discordId, ev)) throw new PermissionError("Only guild applicants and members can record loot.");
  requireLootOpen(guild, actor, ev);
}

/** What the event's mob is known to drop (from its wiki page), for the Add Item form's pick list. */
export async function eventMobLoot(db: Tx, ev: Pick<EventRow, "mobId">): Promise<{ mobName: string; items: { name: string; url: string | null }[] } | null> {
  if (!ev.mobId) return null;
  const [mob] = await db.select({ name: mobs.name, loot: mobs.loot }).from(mobs).where(eq(mobs.id, ev.mobId));
  if (!mob) return null;
  const seen = new Set<string>();
  const list: { name: string; url: string | null }[] = [];
  for (const l of Array.isArray(mob.loot) ? (mob.loot as { name?: string; url?: string | null }[]) : []) {
    const name = l.name?.trim();
    if (!name || name.length > 100 || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    list.push({ name, url: l.url ?? null });
  }
  return list.length ? { mobName: mob.name, items: list.slice(0, PICK_LIMIT) } : null;
}

/**
 * What the Add Item form's typed text means. A wiki link or an exact name is
 * used as is; anything else comes back with the closest names from the item
 * list, for the person to pick from (Discord forms can't suggest as you type).
 */
export async function matchLootItem(db: Tx, raw: string): Promise<{ exact: string } | { typed: string; matches: string[] }> {
  const text = raw.trim().replace(/\s+/g, " ");
  if (!text) throw new UserError("Name the item, or paste its wiki link.");
  if (/^https?:\/\//i.test(text)) return { exact: text };
  const [byName] = await db.select({ name: items.name }).from(items).where(sql`lower(${items.name}) = ${text.toLowerCase()}`).limit(1);
  if (byName) return { exact: byName.name };
  const rows = await suggestItems(db, text, PICK_LIMIT - 1);
  return { typed: text.slice(0, 100), matches: rows.map((r) => r.name).filter((n) => n.length <= 100) };
}

/**
 * The character a member won an item on: the one they signed up to this event
 * with, or their only character. A member with several and no signup comes
 * back with the list to pick from.
 */
export async function winnerCharacters(db: Tx, eventId: number, memberId: string): Promise<{ character: string } | { choices: { name: string; detail: string }[] }> {
  const [signed] = await db
    .select({ name: characters.name })
    .from(eventSignups)
    .innerJoin(characters, eq(characters.id, eventSignups.characterId))
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.memberId, memberId), eq(characters.memberId, memberId)))
    .limit(1);
  if (signed) return { character: signed.name };
  const rows = await db
    .select({ name: characters.name, level: characters.level, className: classes.name })
    .from(characters)
    .leftJoin(classes, eq(classes.id, characters.classId))
    .where(eq(characters.memberId, memberId))
    .orderBy(asc(characters.name));
  if (!rows.length) throw new UserError("That member has no characters on the roster, so they can't be given an item.");
  if (rows.length === 1) return { character: rows[0]!.name };
  return { choices: rows.slice(0, PICK_LIMIT).map((c) => ({ name: c.name, detail: [c.level ? `Level ${c.level}` : null, c.className].filter(Boolean).join(" ") || "No class set" })) };
}

/**
 * The Delete Item form's list: "Item → Name (25 DKP)" for each entry this
 * person may delete, newest last. Repeats of the same line get a number. The
 * DKP part is left out for people who don't see DKP yet.
 */
export function lootDeleteOptions(
  loot: Pick<LootRow, "id" | "name" | "characterName" | "cost" | "addedBy">[],
  access: Access | null | undefined,
  actorId: string | null | undefined,
  ev: Pick<EventRow, "createdBy">,
  showDkp: boolean,
) {
  const mine = loot.filter((l) => canRemoveLoot(access, actorId, ev, l));
  const label = (l: (typeof mine)[number]) => `${l.name} → ${l.characterName ?? "nobody"}${showDkp ? ` (${l.cost != null ? `${l.cost} DKP` : "no DKP"})` : ""}`;
  const counts = new Map<string, number>();
  for (const l of mine) counts.set(label(l), (counts.get(label(l)) ?? 0) + 1);
  const seen = new Map<string, number>();
  return mine
    .map((l) => {
      const base = label(l);
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      const full = counts.get(base)! > 1 ? `${base} (${n} of ${counts.get(base)})` : base;
      return { label: full.length > 100 ? `${full.slice(0, 99)}…` : full, value: String(l.id) };
    })
    .slice(-PICK_LIMIT);
}

// ---------------------------------------------------------------------------
// Items added on the site, announced in Discord by the bot
// ---------------------------------------------------------------------------

/** "💰 Mirage went to **Kaela** @Kaela at Sandlord. Cost: **25**." The line Discord shows for a recorded item. */
export function lootLine(loot: Pick<LootRow, "name" | "url" | "characterName" | "memberId" | "cost">, eventTitle: string) {
  const name = loot.url ? `[${loot.name}](<${loot.url}>)` : `**${loot.name}**`;
  const who = `${loot.characterName ? `**${loot.characterName}**` : "nobody"}${loot.memberId ? ` <@${loot.memberId}>` : ""}`;
  return `💰 ${name} went to ${who} at ${eventTitle}.${loot.cost ? ` Cost: **${loot.cost}**.` : ""}`;
}

/** An item added on the site this long ago is no longer announced (the bot was down, or the event has no channel). */
export const LOOT_NOTICE_MAX_AGE_MS = 60 * 60_000;

/** Items added on the site that the bot hasn't announced yet, oldest first, with where to post each. */
export async function pendingLootNotices(db: Tx, limit = 10) {
  return db
    .select({ loot: eventLoot, title: events.title, channelId: events.channelId, threadId: events.threadId, addedByName: members.displayName })
    .from(eventLoot)
    .innerJoin(events, eq(events.id, eventLoot.eventId))
    .leftJoin(members, eq(members.discordId, eventLoot.addedBy))
    .where(eq(eventLoot.announce, true))
    .orderBy(asc(eventLoot.id))
    .limit(limit);
}

/** The bot announced it, or gave up on it. */
export async function lootNoticeDone(db: Tx, lootId: number) {
  await db.update(eventLoot).set({ announce: false }).where(eq(eventLoot.id, lootId));
}
