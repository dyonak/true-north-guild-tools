/**
 * Item links posted in Discord are read from the wiki into the item list,
 * with the mobs that drop them (added as general mobs) and their zones. Mob
 * pages are also read once for their zone. The work is queued in wiki_scrapes
 * and done by the bot a page at a time, so a restart carries on where it left off.
 */
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { historyScans, items, mobItems, mobs, wikiScrapes, zones, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { featureEnabled } from "./guild-settings";
import { saveItemInfo } from "./items";
import { itemByUrl, nameFromUrl } from "./loot";
import { WIKI_HOSTS, wikiKind, type WikiItemPage, type WikiRef } from "./wiki-loot";

export type ScrapeJob = typeof wikiScrapes.$inferSelect;

const MMWIKI_NOT_ITEMS = new Set(["sets", "upgrades", "price-check"]);
const URL_RE = /https?:\/\/[^\s<>()[\]"`|]+/gi;

/**
 * The wiki item pages linked in a message, cleaned. monstersandmemories.wiki
 * links count only under /items/; any Miraheze article counts, since its
 * addresses don't say what a page is (the reader skips pages that aren't items).
 */
export function itemLinksIn(message: string): string[] {
  const out = new Set<string>();
  for (const m of message.matchAll(URL_RE)) {
    const raw = m[0].replace(/[.,!?;:*_~>]+$/, "");
    if (!wikiKind(raw)) continue;
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      continue;
    }
    const kind = wikiKind(raw);
    if (kind === "mmwiki") {
      const slug = /^\/items\/([^/]+)\/?$/.exec(u.pathname)?.[1];
      if (slug && !MMWIKI_NOT_ITEMS.has(slug.toLowerCase())) out.add(`https://${WIKI_HOSTS.mmwiki}/items/${slug}`);
    } else if (kind === "miraheze") {
      let title = u.pathname.startsWith("/wiki/") ? u.pathname.slice(6) : (u.searchParams.get("title") ?? "");
      try {
        title = decodeURIComponent(title);
      } catch {
        // keep as is
      }
      title = title.replace(/ /g, "_");
      if (!title || title === "Main_Page" || /^[A-Za-z ]+:/.test(title)) continue;
      out.add(`https://${WIKI_HOSTS.miraheze}/wiki/${encodeURIComponent(title).replace(/%2F/g, "/")}`);
    }
  }
  return [...out];
}

/** Can items this person links be read into the item list? */
export function scrapingEnabled(settings: Pick<GuildSettings, "features">, actor: Actor) {
  return featureEnabled(settings, "itemScraping", actor.access);
}

async function knownItem(db: Tx, url: string) {
  const byUrl = await itemByUrl(db, url);
  if (byUrl) return byUrl;
  // Miraheze links are stored as the wiki wrote them; compare decoded too.
  if (wikiKind(url) === "miraheze") {
    const name = nameFromUrl(url);
    const [byName] = await db.select().from(items).where(sql`lower(${items.name}) = ${name.toLowerCase()}`).limit(1);
    return byName;
  }
  return undefined;
}

/**
 * Queues wiki item links to be read. Items already in the list are skipped,
 * unless `evenIfKnown` (an item recorded at an event whose droppers we don't know yet).
 * A link that failed a day or more ago is tried again. Returns how many were queued.
 */
export async function queueItemLinks(
  db: Tx,
  actor: Actor,
  urls: string[],
  { evenIfKnown = false, message }: { evenIfKnown?: boolean; /** The Discord message the links were posted in. */ message?: { channelId: string; messageId: string } } = {},
) {
  let queued = 0;
  for (const url of urls) {
    const known = await knownItem(db, url);
    if (known) {
      if (!evenIfKnown) continue;
      const [linked] = await db.select({ mobId: mobItems.mobId }).from(mobItems).where(eq(mobItems.itemId, known.id)).limit(1);
      if (linked) continue;
    }
    const rows = await db
      .insert(wikiScrapes)
      .values({ kind: "item", url, requestedBy: actor.discordId, requestedByName: actor.name, channelId: message?.channelId ?? null, messageId: message?.messageId ?? null })
      .onConflictDoUpdate({
        target: [wikiScrapes.guildId, wikiScrapes.kind, wikiScrapes.url],
        set: {
          doneAt: null,
          result: null,
          attempts: 0,
          nextAttemptAt: new Date(),
          requestedBy: actor.discordId,
          requestedByName: actor.name,
          channelId: message?.channelId ?? null,
          messageId: message?.messageId ?? null,
        },
        setWhere: sql`${wikiScrapes.doneAt} < now() - interval '1 day' and ${wikiScrapes.result} like 'failed%'`,
      })
      .returning({ id: wikiScrapes.id });
    queued += rows.length;
  }
  return queued;
}

/** Queues a zone check for every mob with a wiki link whose zone was never read. */
export async function queueZoneChecks(db: Tx) {
  const rows = await db.execute(sql`
    insert into wiki_scrapes (kind, url, mob_id)
    select 'mob_zone', m.wiki_url, m.id from mobs m
    where m.wiki_url is not null and m.zone_checked_at is null
    on conflict do nothing
    returning id`);
  return (rows as unknown as unknown[]).length;
}

/** The next page to read: item links first (someone is waiting on them), then zone checks. */
export async function nextScrape(db: Tx): Promise<ScrapeJob | undefined> {
  const [job] = await db
    .select()
    .from(wikiScrapes)
    .where(and(isNull(wikiScrapes.doneAt), lte(wikiScrapes.nextAttemptAt, sql`now()`)))
    .orderBy(sql`(${wikiScrapes.kind} <> 'item')`, asc(wikiScrapes.id))
    .limit(1);
  return job;
}

export const MAX_SCRAPE_ATTEMPTS = 3;

/** Records a failed read: tried again later (5, then 20 minutes), then given up. */
export async function failScrape(db: Tx, job: ScrapeJob, error: string) {
  const attempts = job.attempts + 1;
  if (attempts >= MAX_SCRAPE_ATTEMPTS) {
    await db.update(wikiScrapes).set({ attempts, doneAt: new Date(), result: `failed: ${error}`.slice(0, 500) }).where(eq(wikiScrapes.id, job.id));
    if (job.kind === "mob_zone" && job.mobId) await db.update(mobs).set({ zoneCheckedAt: new Date() }).where(eq(mobs.id, job.mobId));
    return;
  }
  const wait = 5 * 60_000 * 4 ** (attempts - 1);
  await db.update(wikiScrapes).set({ attempts, nextAttemptAt: new Date(Date.now() + wait), result: `retrying: ${error}`.slice(0, 500) }).where(eq(wikiScrapes.id, job.id));
}

async function finish(db: Tx, job: ScrapeJob, result: string): Promise<null> {
  await db.update(wikiScrapes).set({ doneAt: new Date(), result }).where(eq(wikiScrapes.id, job.id));
  return null;
}

/** Finds or adds a zone by name. */
export async function upsertZone(db: Tx, zone: WikiRef): Promise<number> {
  const name = zone.name.trim().replace(/\s+/g, " ").slice(0, 120);
  const [found] = await db.select().from(zones).where(sql`lower(${zones.name}) = ${name.toLowerCase()}`).limit(1);
  if (found) {
    if (!found.wikiUrl && zone.url) await db.update(zones).set({ wikiUrl: zone.url, updatedAt: new Date() }).where(eq(zones.id, found.id));
    return found.id;
  }
  const [row] = await db.insert(zones).values({ name, wikiUrl: zone.url || null }).onConflictDoNothing().returning();
  if (row) return row.id;
  const [again] = await db.select().from(zones).where(eq(zones.name, name));
  return again!.id;
}

/** Stores a mob's zone as read from its wiki page (null = the page names none). */
export async function saveMobZone(db: Tx, mobId: number, zone: WikiRef | null) {
  const zoneId = zone ? await upsertZone(db, zone) : null;
  await db
    .update(mobs)
    .set({ ...(zoneId ? { zoneId } : {}), zoneCheckedAt: new Date(), updatedAt: new Date() })
    .where(eq(mobs.id, mobId));
  return zoneId;
}

export async function applyZoneScrape(db: Tx, job: ScrapeJob, zone: WikiRef | null) {
  if (job.mobId) await saveMobZone(db, job.mobId, zone);
  await finish(db, job, zone ? `zone: ${zone.name}` : "no zone on the page");
}

function cleanName(raw: string, max: number) {
  return raw.trim().replace(/\s+/g, " ").slice(0, max);
}

/** Finds a mob by wiki link or name, or adds it as a general mob. */
async function dropperMob(db: Tx, d: { name: string; url: string }, zoneId: number | null) {
  const name = cleanName(d.name, 80);
  const [found] = await db
    .select()
    .from(mobs)
    .where(sql`lower(${mobs.wikiUrl}) = ${d.url.toLowerCase()} or lower(${mobs.name}) = ${name.toLowerCase()}`)
    .orderBy(sql`(lower(${mobs.wikiUrl}) = ${d.url.toLowerCase()}) desc nulls last`)
    .limit(1);
  if (found) {
    const set: Partial<typeof mobs.$inferInsert> = {};
    if (zoneId && !found.zoneId) Object.assign(set, { zoneId, zoneCheckedAt: new Date() });
    if (!found.wikiUrl) set.wikiUrl = d.url;
    if (Object.keys(set).length) await db.update(mobs).set({ ...set, updatedAt: new Date() }).where(eq(mobs.id, found.id));
    return { mob: found, added: false };
  }
  if (name.length < 2) return null;
  const [row] = await db
    .insert(mobs)
    .values({ name, wikiUrl: d.url, kind: "general", zoneId, zoneCheckedAt: zoneId ? new Date() : null })
    .onConflictDoNothing()
    .returning();
  if (row) return { mob: row, added: true };
  const [again] = await db.select().from(mobs).where(sql`lower(${mobs.name}) = ${name.toLowerCase()}`).limit(1);
  return again ? { mob: again, added: false } : null;
}

/** Links an item to the mobs that drop it (adding them as general mobs when new). Returns the names of mobs added. */
export async function linkDroppers(db: Tx, itemId: number, drops: WikiItemPage["drops"]) {
  const added: string[] = [];
  const names: string[] = [];
  for (const d of drops) {
    const zoneId = d.zone ? await upsertZone(db, d.zone) : null;
    const res = await dropperMob(db, d, zoneId);
    if (!res) continue;
    if (res.added) added.push(res.mob.name);
    names.push(res.mob.name);
    await db.insert(mobItems).values({ mobId: res.mob.id, itemId }).onConflictDoNothing();
  }
  if (names.length) {
    const [item] = await db.select({ dropSources: items.dropSources }).from(items).where(eq(items.id, itemId));
    const sources = item?.dropSources ?? [];
    const merged = [...sources, ...names.filter((n) => !sources.includes(n))];
    if (merged.length !== sources.length) await db.update(items).set({ dropSources: merged, updatedAt: new Date() }).where(eq(items.id, itemId));
  }
  return { added, linked: names };
}

/** Stores what an item page said: the item, its stats, and its droppers. */
export async function applyItemScrape(db: Tx, job: ScrapeJob, page: WikiItemPage): Promise<{ itemId: number; added: boolean } | null> {
  if (!page.isItem) return finish(db, job, "not an item page");
  const name = cleanName(page.name || nameFromUrl(job.url), 120);
  if (!name) return finish(db, job, "failed: the page has no item name");
  let item = (await itemByUrl(db, job.url)) ?? (await db.select().from(items).where(sql`lower(${items.name}) = ${name.toLowerCase()}`).limit(1))[0];
  let itemAdded = false;
  if (!item) {
    [item] = await db.insert(items).values({ name, wikiUrl: job.url }).onConflictDoNothing().returning();
    if (!item) [item] = await db.insert(items).values({ name }).onConflictDoNothing().returning();
    if (!item) [item] = await db.select().from(items).where(eq(items.name, name));
    else itemAdded = true;
  } else if (!item.wikiUrl) {
    await db.update(items).set({ wikiUrl: job.url, updatedAt: new Date() }).where(and(eq(items.id, item.id), isNull(items.wikiUrl)));
  }
  if (!item) return finish(db, job, "failed: couldn't add the item");
  if (itemAdded || !item.statsFetchedAt || item.statsError) await saveItemInfo(db, item.id, { info: page.info });
  const { added, linked } = await linkDroppers(db, item.id, page.drops);
  if (itemAdded || added.length) {
    const who = job.requestedByName ?? "Someone";
    const parts = [itemAdded ? `${who} linked ${item.name}; added it to the item list` : `${who} linked ${item.name}`];
    if (linked.length) parts.push(`drops from ${linked.join(", ")}`);
    if (added.length) parts.push(`new general mob${added.length === 1 ? "" : "s"}: ${added.join(", ")}`);
    const actor: Actor = { discordId: job.requestedBy, name: job.requestedByName ?? "System", source: job.requestedBy ? "discord" : "system", access: null };
    await recordAudit(db, actor, {
      type: "system",
      action: "item.scraped",
      summary: parts.join("; "),
      entityType: "item",
      entityId: item.id,
      after: { name: item.name, url: job.url, droppers: linked, mobsAdded: added },
    });
  }
  await finish(db, job, `item ${item.name}: ${linked.length} dropper${linked.length === 1 ? "" : "s"}`);
  return { itemId: item.id, added: itemAdded };
}

/** How the queue stands, for the Taxonomy page. */
export async function scrapeQueueStatus(db: Tx) {
  const [row] = await db
    .select({
      waiting: sql<number>`count(*) filter (where ${wikiScrapes.doneAt} is null)::int`,
      failed: sql<number>`count(*) filter (where ${wikiScrapes.result} like 'failed%')::int`,
    })
    .from(wikiScrapes);
  return row ?? { waiting: 0, failed: 0 };
}


// ---------------------------------------------------------------------------
// One-time read of past messages
// ---------------------------------------------------------------------------

/** How far back the one-time read of past messages goes. */
export const HISTORY_DAYS = 30;

export type HistoryScan = typeof historyScans.$inferSelect;

/** Has this guild's read of past messages been started (it only ever runs once)? */
export async function historyScanStarted(db: Tx) {
  const [row] = await db.select({ id: historyScans.channelId }).from(historyScans).limit(1);
  return !!row;
}

/** Starts the one-time read: one row per channel the bot can read, back HISTORY_DAYS days. */
export async function startHistoryScan(db: Tx, channels: { id: string; name: string }[], now = new Date()) {
  if (await historyScanStarted(db)) return 0;
  const untilAt = new Date(now.getTime() - HISTORY_DAYS * 86_400_000);
  if (!channels.length) {
    // Nothing to read; leave a finished marker so it isn't started again.
    await db.insert(historyScans).values({ channelId: "0", channelName: null, untilAt, doneAt: now, note: "no readable channels" }).onConflictDoNothing();
    return 0;
  }
  await db
    .insert(historyScans)
    .values(channels.map((c) => ({ channelId: c.id, channelName: c.name.slice(0, 100), untilAt })))
    .onConflictDoNothing();
  return channels.length;
}

export async function nextHistoryChannel(db: Tx): Promise<HistoryScan | undefined> {
  const [row] = await db.select().from(historyScans).where(isNull(historyScans.doneAt)).orderBy(asc(historyScans.createdAt), asc(historyScans.channelId)).limit(1);
  return row;
}

/** Saves one page of a channel's read: where it got to, and whether that channel is finished. */
export async function recordHistoryPage(db: Tx, channelId: string, page: { oldestId: string | null; read: number; queued: number; done: boolean; note?: string }) {
  await db
    .update(historyScans)
    .set({
      ...(page.oldestId ? { beforeId: page.oldestId } : {}),
      messagesRead: sql`${historyScans.messagesRead} + ${page.read}`,
      linksQueued: sql`${historyScans.linksQueued} + ${page.queued}`,
      ...(page.done ? { doneAt: new Date() } : {}),
      ...(page.note ? { note: page.note.slice(0, 300) } : {}),
    })
    .where(eq(historyScans.channelId, channelId));
}

/** Progress of the one-time read, for the Taxonomy page (null = not started). */
export async function historyScanStatus(db: Tx) {
  const [row] = await db
    .select({
      channels: sql<number>`count(*) filter (where ${historyScans.channelId} <> '0')::int`,
      done: sql<number>`count(*) filter (where ${historyScans.doneAt} is not null and ${historyScans.channelId} <> '0')::int`,
      messages: sql<number>`coalesce(sum(${historyScans.messagesRead}), 0)::int`,
      links: sql<number>`coalesce(sum(${historyScans.linksQueued}), 0)::int`,
      started: sql<Date | null>`min(${historyScans.createdAt})`,
    })
    .from(historyScans);
  if (!row || !row.started) return null;
  return row;
}
