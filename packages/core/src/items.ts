import { asc, eq, inArray, sql } from "drizzle-orm";
import { itemIcons, items, mobItems, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { fetchItemInfo, type ItemInfo, type ItemStat, type LootItem } from "./wiki-loot";

/**
 * The item list is shared by every guild: it holds what the wikis say about
 * each item. Items are added as mobs' loot is read.
 */
export type Item = typeof items.$inferSelect & { stats: ItemStat[] };

function asItem(r: typeof items.$inferSelect): Item {
  return { ...r, stats: Array.isArray(r.stats) ? (r.stats as ItemStat[]) : [] };
}

export async function listItems(db: Tx): Promise<Item[]> {
  return (await db.select().from(items).orderBy(asc(sql`lower(${items.name})`))).map(asItem);
}

export async function itemsByName(db: Tx, names: string[]): Promise<Map<string, Item>> {
  if (!names.length) return new Map();
  const rows = await db.select().from(items).where(inArray(items.name, names));
  return new Map(rows.map((r) => [r.name, asItem(r)]));
}

/**
 * Adds a mob's loot to the item list (or notes the mob as a source of items
 * already there). Returns the items whose stats should be read: those never
 * read, or all of them when refresh is set.
 */
export async function recordLootItems(db: Tx, actor: Actor, mobName: string, loot: LootItem[], { refresh = false, mobId }: { refresh?: boolean; mobId?: number } = {}) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the item list.");
  const toRead: { id: number; name: string; wikiUrl: string }[] = [];
  const added: string[] = [];
  for (const l of loot) {
    const [existing] = await db.select().from(items).where(eq(items.name, l.name));
    let row = existing;
    if (!row) {
      [row] = await db
        .insert(items)
        .values({ name: l.name, wikiUrl: l.url, dropSources: [mobName] })
        .onConflictDoNothing()
        .returning();
      // Another item already uses that wiki link: keep the item without a link.
      if (!row) [row] = await db.insert(items).values({ name: l.name, dropSources: [mobName] }).onConflictDoNothing().returning();
      if (!row) continue;
      added.push(l.name);
    } else {
      const sources = row.dropSources ?? [];
      if (!sources.includes(mobName) || !row.wikiUrl) {
        await db
          .update(items)
          .set({ dropSources: sources.includes(mobName) ? sources : [...sources, mobName], ...(row.wikiUrl ? {} : { wikiUrl: l.url }), updatedAt: new Date() })
          .where(eq(items.id, row.id));
      }
    }
    if (mobId) await db.insert(mobItems).values({ mobId, itemId: row.id }).onConflictDoNothing();
    const wikiUrl = row.wikiUrl ?? l.url;
    if (refresh || !row.statsFetchedAt || row.statsError) toRead.push({ id: row.id, name: row.name, wikiUrl });
  }
  if (added.length) {
    await recordAudit(db, actor, {
      type: "system",
      action: "item.added",
      summary: `${actor.name} added ${added.length} item${added.length === 1 ? "" : "s"} from ${mobName}'s loot: ${added.join(", ")}`,
      entityType: "item",
      after: { mob: mobName, items: added },
    });
  }
  return toRead;
}

/** Stores the result of reading an item's wiki page. */
export async function saveItemInfo(db: Tx, id: number, result: { info: ItemInfo } | { error: string }) {
  if ("error" in result) {
    await db.update(items).set({ statsError: result.error, updatedAt: new Date() }).where(eq(items.id, id));
    return;
  }
  const { info } = result;
  if (info.iconId) await db.insert(itemIcons).values({ iconId: info.iconId }).onConflictDoNothing();
  await db
    .update(items)
    .set({
      slot: info.slot,
      flags: info.flags,
      stats: info.stats,
      usableClasses: info.usableClasses,
      ...(info.gameLinkId ? { gameLinkId: info.gameLinkId } : {}),
      ...(info.iconId ? { iconId: info.iconId } : {}),
      statsFetchedAt: new Date(),
      statsError: null,
      updatedAt: new Date(),
    })
    .where(eq(items.id, id));
}

/** Reads one item page (outside any transaction), turning failures into a message. */
export async function lookupItemInfo(wikiUrl: string): Promise<{ info: ItemInfo } | { error: string }> {
  try {
    return { info: await fetchItemInfo(wikiUrl) };
  } catch (err) {
    if (err instanceof UserError) return { error: err.message };
    const e = err as Error;
    if (e?.name === "TimeoutError" || e?.name === "AbortError") return { error: "The wiki took too long to answer." };
    return { error: "Couldn't read the wiki page." };
  }
}

/**
 * Reads many item pages a few at a time. With `budgetMs`, no new page is
 * started once that long has passed, so a slow wiki can't keep a Rescan going
 * for minutes; pages not started are simply not in the result.
 */
export async function lookupItems<T extends { wikiUrl: string }>(list: T[], concurrency = 4, budgetMs = Infinity) {
  const out: { item: T; result: Awaited<ReturnType<typeof lookupItemInfo>> }[] = [];
  const stopAt = Date.now() + budgetMs;
  let next = 0;
  async function worker() {
    while (next < list.length && Date.now() < stopAt) {
      const item = list[next++]!;
      out.push({ item, result: await lookupItemInfo(item.wikiUrl) });
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, worker));
  return out;
}
