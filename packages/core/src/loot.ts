import { and, asc, eq, ilike, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import type { Access } from "./access";
import { characters, eventLoot, events, items, members, mobs, type Tx } from "@tn/db";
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
 * Once DKP is open to Everyone, every item added to a DKP event needs its cost,
 * at least 1 (Dustin, 2026-12-28). Not while DKP is still being tested, and not
 * at an event that started before DKP did, where nothing counts.
 */
export const MIN_ITEM_COST = 1;
export function itemCostRequired(guild: GuildLike, ev: Pick<EventRow, "awardsDkp" | "beforeDkpStart">) {
  return guild.settings.features.dkp === "everyone" && ev.awardsDkp && !ev.beforeDkpStart;
}

/**
 * Who may say what an item cost: anyone who may add items, for any winner
 * (Dustin, 2026-12-29: "let everyone add any item. We'll always say it's the
 * winner's responsibility but we want to make sure everyone can correct the
 * record."). Before that, members could only price their own characters' wins.
 */

/**
 * Whether this person can still change an event's items: anyone while it is
 * active; once it has closed, officers only, until it is archived (Dustin,
 * 2027-01-01: "let officers edit until the raid archives").
 */
export function lootOpenFor(access: Access | null | undefined, ev: Pick<EventRow, "status">) {
  if (ev.status === "live") return true;
  return ev.status === "closed" && !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

function requireLootOpen(guild: GuildLike, actor: Actor, ev: EventRow) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "items");
  if (ev.status === "scheduled") throw new UserError("Loot can be recorded once the event has started.");
  if (ev.status === "closed" && !lootOpenFor(actor.access, ev)) throw new UserError("This event is closed, so its loot is locked. An officer can still fix its items until it's archived.");
  if (!lootOpenFor(actor.access, ev)) throw new UserError("This event is archived, so its loot is locked.");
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

/** Records an item that dropped at an event and the character who won it: while it is active, or (officers) until it is archived. */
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
  // Only while the raid is active: an item an officer adds after the close says nothing about when the mob died.
  const todSet = ev.status === "live" ? await inferTod(db, ev, "item") : null;
  // An item never records a kill, a no kill or an attendance check (Dustin, 2026-12-27): those come from the Kill and No Kill buttons and commands.
  const killed = null;
  if (item.added) {
    await recordAudit(db, actor, { type: "system", action: "item.added", summary: `${actor.name} added ${item.name} to the item list from its wiki link`, entityType: "item", entityId: item.itemId!, after: { name: item.name, url: item.url } });
  }
  // Their own win with no cost: the reply reminds them, since nothing was charged.
  const costMissing = !cost && character.memberId === actor.discordId && featureEnabled(guild.settings, "dkp", actor.access);
  return { loot: row!, costMissing, event: ev, known: item.itemId !== null, added: !!item.added, todSet, todRecorded: !!killed };
}

/** Takes back an item recorded by mistake: while the event is active, or (officers) until it is archived. */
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
// The raid panel's Add Item and Delete Item buttons
// ---------------------------------------------------------------------------

/** Why this person can't add or delete items at this event right now; throws it. */
export function requireItemButtons(guild: GuildLike, actor: Actor, ev: EventRow, what: "add" | "delete") {
  requireDkpEvent(ev, "items");
  if (what === "add" && !canAddLoot(actor.access, actor.discordId, ev)) throw new PermissionError("Only guild applicants and members can record loot.");
  requireLootOpen(guild, actor, ev);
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

/**
 * How many times this item was already recorded for the same person at the
 * same event before this entry (0 = this is the only one so far). The same
 * item means the same item-list entry, or the same name for one kept as typed.
 */
export async function earlierSameLoot(db: Tx, loot: Pick<LootRow, "id" | "eventId" | "memberId" | "itemId" | "name">) {
  if (!loot.memberId) return 0;
  const same = loot.itemId !== null ? or(eq(eventLoot.itemId, loot.itemId), sql`lower(${eventLoot.name}) = ${loot.name.toLowerCase()}`) : sql`lower(${eventLoot.name}) = ${loot.name.toLowerCase()}`;
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(eventLoot)
    .where(and(eq(eventLoot.eventId, loot.eventId), eq(eventLoot.memberId, loot.memberId), sql`${eventLoot.id} < ${loot.id}`, same));
  return row?.n ?? 0;
}

/**
 * The alert under an item recorded for the same person more than once at one
 * event (Dustin, 2027-01-01): pings the winner and whoever entered it, says it
 * is there more than once, and how to remove the extra. `ping` lists who to mention.
 */
export function duplicateLootAlert(loot: Pick<LootRow, "name" | "characterName" | "memberId" | "addedBy" | "cost">, earlier: number): { text: string; ping: string[] } | null {
  if (earlier < 1 || !loot.memberId) return null;
  const ping = [...new Set([loot.memberId, loot.addedBy].filter((id): id is string => !!id))];
  const times = earlier === 1 ? "twice" : `${earlier + 1} times`;
  const text = `\n⚠️ ${ping.map((id) => `<@${id}>`).join(" ")} **${loot.name}** is now recorded ${times} for ${loot.characterName ?? "this person"} at this raid${loot.cost ? ", and each entry charges its cost" : ""}. If one is a mistake, whoever entered it (or an officer) can remove it with \`/event item delete\` in the event's thread, or with Remove in the Items list on the event's page, while the raid is still open.`;
  return { text, ping };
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
