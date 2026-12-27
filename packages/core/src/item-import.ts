/**
 * One-time import of the whole item list from the Miraheze wiki's item
 * database. It reads the same data the wiki's ItemSearch page pages through
 * (50 rows a request, through the wiki's API), one request every several
 * seconds, the pace of a person clicking Next. Phase "items" adds items with
 * their stats; phase "drops" then links items to the mobs that drop them
 * (general mobs when new) and their zones.
 */
import { desc, eq, isNull, sql } from "drizzle-orm";
import { itemIcons, itemImports, items, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { saveItemInfo } from "./items";
import { linkDroppers } from "./scrape";
import { MAX_DROPPERS, WIKI_HOSTS, type ItemDropper, type ItemInfo, type ItemStat } from "./wiki-loot";

export type ItemImport = typeof itemImports.$inferSelect;

/** Rows per request: the page size the wiki's own ItemSearch uses. */
export const IMPORT_PAGE_SIZE = 50;
/** Wait between requests, so the import reads at a person's pace. */
export const IMPORT_GAP_MS = 10_000;
/** After a failed request, wait this long (doubling) before trying again; give up after MAX_IMPORT_FAILURES in a row. */
const IMPORT_RETRY_MS = 5 * 60_000;
export const MAX_IMPORT_FAILURES = 6;

/** Fields read from the wiki's "items" bucket. */
export const ITEM_FIELDS = [
  "page_name", "item_link_id", "slot", "class", "race", "magic", "lore", "unique", "nodrop", "norent", "nozone",
  "ac", "hp", "mana", "str", "sta", "agi", "dex", "int", "wis", "cha",
  "mr", "fr", "cr", "pr", "dr", "cor", "er", "hr", "icon_id", "haste", "hp_regen", "mana_regen", "dmg", "delay",
  "effect", "weight", "size",
] as const;
export const DROP_FIELDS = ["page_name", "item_drop_mobs", "item_drop_zones"] as const;
/** Fields for the pass that only fills in in-game link IDs. */
export const LINK_FIELDS = ["page_name", "item_link_id"] as const;
/** Fields for the pass that fills in icon names and the resistances earlier imports didn't read. */
export const ICON_FIELDS = ["page_name", "icon_id", "cor", "er", "hr"] as const;

export type BucketRow = Record<string, unknown>;

/** The Lua-style query the wiki's Bucket API takes, as its ItemSearch page builds it. */
export function bucketQuery(bucket: "items" | "itemsinformation", fields: readonly string[], offset: number) {
  const select = fields.map((f) => `'${f}'`).join(",");
  return `bucket('${bucket}').select(${select}).orderBy('page_name','asc').limit(${IMPORT_PAGE_SIZE}).offset(${offset}).run()`;
}

/** A Miraheze page address for a page name. */
export function mirahezeUrl(pageName: string) {
  return `https://${WIKI_HOSTS.miraheze}/wiki/${encodeURIComponent(pageName.trim().replace(/ /g, "_")).replace(/%2F/g, "/")}`;
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : v === undefined || v === null || v === "" ? [] : [String(v)]);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v !== 0 ? v : null);

const STAT_LABELS: [string, string][] = [
  ["ac", "AC"], ["hp", "HP"], ["mana", "Mana"], ["str", "STR"], ["sta", "STA"], ["agi", "AGI"], ["dex", "DEX"],
  ["wis", "WIS"], ["int", "INT"], ["cha", "CHA"], ["mr", "SV Magic"], ["fr", "SV Fire"], ["cr", "SV Cold"],
  ["pr", "SV Poison"], ["dr", "SV Disease"], ["cor", "SV Corruption"], ["er", "SV Electric"], ["hr", "SV Holy"], ["hp_regen", "HP Regen"], ["mana_regen", "Mana Regen"],
];

/** One row of the wiki's item database as the stats we keep (the same shape as reading an item page). */
export function itemInfoFromRow(row: BucketRow): ItemInfo {
  const flags = (["magic", "lore", "unique", "nodrop", "norent", "nozone"] as const).filter((f) => row[f] === true).map((f) => f.toUpperCase());
  const stats: ItemStat[] = [];
  const slot = list(row.slot).join(" ");
  if (slot) stats.push({ label: "Slot", value: slot });
  const dmg = num(row.dmg);
  const delay = num(row.delay);
  if (dmg) stats.push({ label: "DMG", value: String(dmg) });
  if (delay) stats.push({ label: "Delay", value: String(delay) });
  for (const [key, label] of STAT_LABELS) {
    const n = num(row[key]);
    if (n === null) continue;
    stats.push({ label, value: key === "ac" || key === "hp_regen" || key === "mana_regen" ? String(n) : `${n > 0 ? "+" : ""}${n}` });
  }
  const haste = num(row.haste);
  if (haste) stats.push({ label: "Haste", value: `${haste}%` });
  if (row.effect) stats.push({ label: "Effect", value: String(row.effect) });
  if (typeof row.weight === "number") stats.push({ label: "Weight", value: String(row.weight) });
  if (row.size) stats.push({ label: "Size", value: String(row.size) });
  const classes = list(row.class);
  if (classes.length) stats.push({ label: "Class", value: classes.join(" ") });
  const races = list(row.race);
  if (races.length) stats.push({ label: "Race", value: races.join(" ") });
  const link = typeof row.item_link_id === "string" && /^[0-9a-f]{24}$/i.test(row.item_link_id.trim()) ? row.item_link_id.trim().toLowerCase() : null;
  const icon = iconIdFromRow(row);
  return { slot: slot || null, flags, stats, usableClasses: classes, gameLinkId: link, ...(icon ? { iconId: icon } : {}) };
}

/** The wiki's name for an item's icon picture: a file name without its ending, e.g. Itemicon0023AB. */
export function iconIdFromRow(row: BucketRow): string | null {
  const id = typeof row.icon_id === "string" ? row.icon_id.trim() : "";
  return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,119}$/.test(id) ? id : null;
}

/** The resistances the first imports didn't read, as stats. */
const LATE_RESISTS: [string, string, RegExp][] = [
  ["cor", "SV Corruption", /^(cor|corr|sv ?corr(uption)?)$/i],
  ["er", "SV Electric", /^(er|sv ?elec(tric(ity)?)?)$/i],
  ["hr", "SV Holy", /^(hr|sv ?holy)$/i],
];

/**
 * Who drops an item, from the wiki's item information. The wiki lists mobs and
 * zones separately, so a zone is only given when the item drops in one zone.
 */
export function droppersFromRow(row: BucketRow): ItemDropper[] {
  const zones = list(row.item_drop_zones);
  const zone = zones.length === 1 ? { name: zones[0]!, url: mirahezeUrl(zones[0]!) } : null;
  const seen = new Set<string>();
  const out: ItemDropper[] = [];
  for (const name of list(row.item_drop_mobs)) {
    const clean = name.trim();
    if (!clean || seen.has(clean.toLowerCase())) continue;
    seen.add(clean.toLowerCase());
    out.push({ name: clean, url: mirahezeUrl(clean), zone });
    if (out.length >= MAX_DROPPERS) break;
  }
  return out;
}

function requireOfficer(actor: Actor) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can import the item list.");
}

export async function currentItemImport(db: Tx): Promise<ItemImport | undefined> {
  const [row] = await db.select().from(itemImports).orderBy(desc(itemImports.id)).limit(1);
  return row;
}

/**
 * Starts the one-time import. Only one runs at a time; a finished one can be
 * run again. mode "links" only fills in items' in-game link IDs (one quick
 * pass over the item list, no stats or drops).
 */
export async function startItemImport(db: Tx, actor: Actor, mode: "all" | "links" | "icons" = "all") {
  // The icon pass also starts by itself (a system actor) once gear sets are switched on.
  if (!(mode === "icons" && actor.source === "system")) requireOfficer(actor);
  const running = await currentItemImport(db);
  if (running && !running.doneAt) throw new UserError("The item import is already running.");
  const [row] = await db
    .insert(itemImports)
    .values({ startedBy: actor.discordId, startedByName: actor.name, phase: mode === "all" ? "items" : mode })
    .returning();
  await recordAudit(db, actor, {
    type: "system",
    action: "item.import_started",
    summary:
      mode === "links"
        ? `${actor.name} started filling in item game links from the Miraheze wiki`
        : mode === "icons"
          ? `${actor.name} started filling in item icons from the Miraheze wiki`
          : `${actor.name} started importing the item list from the Miraheze wiki`,
    entityType: "item_import",
    entityId: row!.id,
  });
  return row!;
}

/** Stops an import that is running (it can be started again from the beginning). */
export async function stopItemImport(db: Tx, actor: Actor) {
  requireOfficer(actor);
  const running = await currentItemImport(db);
  if (!running || running.doneAt) throw new UserError("No item import is running.");
  await db.update(itemImports).set({ doneAt: new Date(), lastError: `Stopped by ${actor.name}` }).where(eq(itemImports.id, running.id));
  await recordAudit(db, actor, { type: "system", action: "item.import_stopped", summary: `${actor.name} stopped the item import`, entityType: "item_import", entityId: running.id });
}

/** The import that is due for its next request, if any. */
export async function dueItemImport(db: Tx): Promise<ItemImport | undefined> {
  const [row] = await db
    .select()
    .from(itemImports)
    .where(sql`${isNull(itemImports.doneAt)} and ${itemImports.nextAt} <= now()`)
    .orderBy(desc(itemImports.id))
    .limit(1);
  return row;
}

async function findItem(db: Tx, name: string) {
  const [row] = await db.select().from(items).where(sql`lower(${items.name}) = ${name.toLowerCase()}`).limit(1);
  return row;
}

async function finish(db: Tx, job: ItemImport, patch: Partial<typeof itemImports.$inferInsert>) {
  const done = { ...job, ...patch };
  // A links-only or icons-only pass keeps its phase so its result can be told apart (done_at marks it finished).
  await db.update(itemImports).set({ ...patch, phase: job.phase === "links" || job.phase === "icons" ? job.phase : "done", doneAt: new Date() }).where(eq(itemImports.id, job.id));
  const actor: Actor = { discordId: job.startedBy, name: job.startedByName ?? "System", source: "system", access: null };
  await recordAudit(db, actor, {
    type: "system",
    action: "item.import_finished",
    summary:
      job.phase === "links"
        ? `Filling in item game links from the Miraheze wiki finished: ${done.itemsRead} items read, ${done.itemsAdded} game link${done.itemsAdded === 1 ? "" : "s"} added`
        : job.phase === "icons"
          ? `Filling in item icons from the Miraheze wiki finished: ${done.itemsRead} items read, ${done.itemsAdded} given an icon`
          : `Item import from the Miraheze wiki finished: ${done.itemsRead} items read, ${done.itemsAdded} new, ${done.mobsAdded} new general mob${done.mobsAdded === 1 ? "" : "s"}`,
    entityType: "item_import",
    entityId: job.id,
  });
}

/** Stores one page of rows and moves the import along. */
export async function applyImportPage(db: Tx, job: ItemImport, rows: BucketRow[]) {
  const next = new Date(Date.now() + IMPORT_GAP_MS);
  if (job.phase === "items") {
    let added = 0;
    for (const row of rows) {
      const name = String(row.page_name ?? "").trim().replace(/\s+/g, " ").slice(0, 120);
      if (!name) continue;
      let item = await findItem(db, name);
      if (!item) {
        [item] = await db.insert(items).values({ name, wikiUrl: mirahezeUrl(name) }).onConflictDoNothing().returning();
        if (!item) [item] = await db.insert(items).values({ name }).onConflictDoNothing().returning();
        if (!item) continue;
        added++;
      }
      // Stats read from an item page (or by an earlier import) are kept; fill in only what's missing.
      const info = itemInfoFromRow(row);
      if (!item.statsFetchedAt || item.statsError) await saveItemInfo(db, item.id, { info });
      // The in-game link ID is filled in even when stats are kept (so running the import again adds it).
      else if (info.gameLinkId && !item.gameLinkId) await db.update(items).set({ gameLinkId: info.gameLinkId, updatedAt: new Date() }).where(eq(items.id, item.id));
    }
    const last = rows.length < IMPORT_PAGE_SIZE;
    await db
      .update(itemImports)
      .set({
        itemsRead: job.itemsRead + rows.length,
        itemsAdded: job.itemsAdded + added,
        offset: last ? 0 : job.offset + rows.length,
        phase: last ? "drops" : "items",
        nextAt: next,
        failures: 0,
        lastError: null,
      })
      .where(eq(itemImports.id, job.id));
    return;
  }
  if (job.phase === "links") {
    let filled = 0;
    for (const row of rows) {
      const name = String(row.page_name ?? "").trim().replace(/\s+/g, " ");
      const id = typeof row.item_link_id === "string" ? row.item_link_id.trim().toLowerCase() : "";
      if (!name || !/^[0-9a-f]{24}$/.test(id)) continue;
      const updated = await db
        .update(items)
        .set({ gameLinkId: id, updatedAt: new Date() })
        .where(sql`lower(${items.name}) = ${name.toLowerCase()} and ${isNull(items.gameLinkId)}`)
        .returning({ id: items.id });
      filled += updated.length;
    }
    const patch = { itemsRead: job.itemsRead + rows.length, itemsAdded: job.itemsAdded + filled, offset: job.offset + rows.length, failures: 0, lastError: null };
    if (rows.length < IMPORT_PAGE_SIZE) return finish(db, job, patch);
    await db.update(itemImports).set({ ...patch, nextAt: next }).where(eq(itemImports.id, job.id));
    return;
  }
  if (job.phase === "icons") {
    let filled = 0;
    for (const row of rows) {
      const name = String(row.page_name ?? "").trim().replace(/\s+/g, " ");
      if (!name) continue;
      const item = await findItem(db, name);
      if (!item) continue;
      const iconId = iconIdFromRow(row);
      const stats: ItemStat[] = Array.isArray(item.stats) ? [...(item.stats as ItemStat[])] : [];
      let added = false;
      for (const [key, label, known] of LATE_RESISTS) {
        const n = num(row[key]);
        if (n === null || stats.some((s) => known.test(s.label.trim()))) continue;
        stats.push({ label, value: `${n > 0 ? "+" : ""}${n}` });
        added = true;
      }
      const newIcon = !!iconId && iconId !== item.iconId;
      if (newIcon) filled++;
      if (iconId) await db.insert(itemIcons).values({ iconId }).onConflictDoNothing();
      if (newIcon || added) {
        await db.update(items).set({ ...(newIcon ? { iconId } : {}), ...(added ? { stats } : {}), updatedAt: new Date() }).where(eq(items.id, item.id));
      }
    }
    const patch = { itemsRead: job.itemsRead + rows.length, itemsAdded: job.itemsAdded + filled, offset: job.offset + rows.length, failures: 0, lastError: null };
    if (rows.length < IMPORT_PAGE_SIZE) return finish(db, job, patch);
    await db.update(itemImports).set({ ...patch, nextAt: next }).where(eq(itemImports.id, job.id));
    return;
  }
  if (job.phase === "drops") {
    let mobsAdded = 0;
    for (const row of rows) {
      const drops = droppersFromRow(row);
      if (!drops.length) continue;
      const item = await findItem(db, String(row.page_name ?? "").trim());
      if (!item) continue;
      mobsAdded += (await linkDroppers(db, item.id, drops)).added.length;
    }
    if (rows.length < IMPORT_PAGE_SIZE) return finish(db, job, { mobsAdded: job.mobsAdded + mobsAdded, offset: job.offset + rows.length, failures: 0, lastError: null });
    await db
      .update(itemImports)
      .set({ mobsAdded: job.mobsAdded + mobsAdded, offset: job.offset + rows.length, nextAt: next, failures: 0, lastError: null })
      .where(eq(itemImports.id, job.id));
  }
}

/** Records a failed request: waits longer each time, and gives up after several in a row. */
export async function failImportPage(db: Tx, job: ItemImport, error: string) {
  const failures = job.failures + 1;
  if (failures >= MAX_IMPORT_FAILURES) {
    await db.update(itemImports).set({ failures, lastError: `Gave up: ${error}`.slice(0, 500), doneAt: new Date() }).where(eq(itemImports.id, job.id));
    return;
  }
  await db
    .update(itemImports)
    .set({ failures, lastError: error.slice(0, 500), nextAt: new Date(Date.now() + IMPORT_RETRY_MS * 2 ** (failures - 1)) })
    .where(eq(itemImports.id, job.id));
}

/** The request for an import's next page: which bucket and fields, from where. */
export function nextImportQuery(job: ItemImport) {
  if (job.phase === "links") return bucketQuery("items", LINK_FIELDS, job.offset);
  if (job.phase === "icons") return bucketQuery("items", ICON_FIELDS, job.offset);
  return job.phase === "items" ? bucketQuery("items", ITEM_FIELDS, job.offset) : bucketQuery("itemsinformation", DROP_FIELDS, job.offset);
}

/** How many items have an in-game link ID, for the import panel. */
export async function gameLinkCounts(db: Tx) {
  const [row] = await db.select({ total: sql<number>`count(*)::int`, linked: sql<number>`count(${items.gameLinkId})::int` }).from(items);
  return row ?? { total: 0, linked: 0 };
}

/** How many items have an icon name, and how many of the icon pictures have been fetched, for the import panel. */
export async function iconCounts(db: Tx) {
  const [row] = await db.select({ total: sql<number>`count(*)::int`, named: sql<number>`count(${items.iconId})::int` }).from(items);
  const [pics] = await db.select({ total: sql<number>`count(*)::int`, fetched: sql<number>`count(${itemIcons.data})::int` }).from(itemIcons);
  return { items: row?.total ?? 0, named: row?.named ?? 0, icons: pics?.total ?? 0, fetched: pics?.fetched ?? 0 };
}

/** Whether the icon pass has ever been started (it runs once by itself when gear sets are switched on). */
export async function iconImportStarted(db: Tx) {
  const [row] = await db.select({ id: itemImports.id }).from(itemImports).where(eq(itemImports.phase, "icons")).limit(1);
  return !!row;
}
