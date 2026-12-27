/**
 * Item icon pictures. The wiki's item database names each item's icon (many
 * items share one); the pictures are fetched from the wiki's file server one
 * at a time, slowly, and kept in item_icons so pages never load them from the
 * wiki. Icons used in someone's gear set are fetched first.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import { gearSetItems, itemIcons, items, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { WIKI_HOSTS } from "./wiki-loot";
import { currentItemImport, iconIdFromRow, iconImportStarted, startItemImport } from "./item-import";

/** Wait between icon pictures: a few a minute, so the whole set trickles in over some hours. */
export const ICON_GAP_MS = 20_000;
/** Tries before an icon is left as a question mark, and the wait after a failed try (doubling). */
export const MAX_ICON_ATTEMPTS = 4;
const ICON_RETRY_MS = 6 * 60 * 60_000;
/** How often opening a gear set can ask for another look at an icon that isn't there. */
export const ICON_RECHECK_MS = 60 * 60_000;
/** Icons are small; anything bigger than this isn't one. */
const MAX_ICON_BYTES = 300_000;
const ICON_HOST = "static.wikitide.net";
const USER_AGENT = "TrueNorthGuildTools/1.0 (guild loot lookup; +https://truenorth.page)";

/**
 * Where the Miraheze wiki keeps an icon's picture: MediaWiki files live under
 * the first one and two characters of the MD5 of their file name.
 */
export function iconFileUrl(iconId: string) {
  const file = `${iconId.replace(/ /g, "_")}.png`;
  const hash = createHash("md5").update(file).digest("hex");
  return `https://${ICON_HOST}/monstersandmemorieswiki/${hash[0]}/${hash.slice(0, 2)}/${encodeURIComponent(file)}`;
}

/** Where monstersandmemories.wiki serves an icon's picture (the address its item pages use). */
export function mmWikiIconUrl(iconId: string) {
  return `https://${WIKI_HOSTS.mmwiki}/api/icons/proxy?id=${encodeURIComponent(iconId)}&size=128&v=2`;
}

/** Where to ask for an icon's picture, likeliest first: each wiki names its own uploads differently (Custom_… is monstersandmemories.wiki's). */
export function iconSources(iconId: string) {
  const urls = [iconFileUrl(iconId), mmWikiIconUrl(iconId)];
  return /^Custom_/i.test(iconId) ? urls.reverse() : urls;
}

async function fetchPicture(url: string): Promise<{ contentType: string; data: string }> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "image/png,image/*" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  if (!res.ok) throw new UserError(`The wiki answered ${res.status} ${res.statusText}.`.trim());
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!/^image\/(png|webp|jpeg|gif)$/.test(contentType)) throw new UserError("The wiki didn't send a picture.");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_ICON_BYTES) throw new UserError("The picture's size is wrong for an icon.");
  return { contentType, data: bytes.toString("base64") };
}

export type IconSource = "miraheze" | "mmwiki";
export const ICON_SOURCE_LABEL: Record<IconSource, string> = { miraheze: "Miraheze Wiki", mmwiki: "MnM Wiki" };

/** Fetches an icon's picture from one named wiki (a Rescan asks each wiki for its own). */
export function fetchIconFrom(source: IconSource, iconId: string) {
  return fetchPicture(source === "mmwiki" ? mmWikiIconUrl(iconId) : iconFileUrl(iconId));
}

/**
 * Fetches one icon picture, from whichever wiki has it. Throws a UserError
 * when neither does (or sends something that isn't a picture).
 */
export async function fetchIconFile(iconId: string): Promise<{ contentType: string; data: string }> {
  const [first, second] = iconSources(iconId) as [string, string];
  try {
    return await fetchPicture(first);
  } catch (err) {
    if (!(err instanceof UserError)) throw err;
    return fetchPicture(second);
  }
}

/** The next icon to fetch, if one is due: those in a gear set first, then the oldest. */
export async function nextIconToFetch(db: Tx): Promise<string | undefined> {
  const [row] = await db
    .select({ iconId: itemIcons.iconId })
    .from(itemIcons)
    .where(and(isNull(itemIcons.data), lte(itemIcons.nextAt, new Date()), sql`${itemIcons.attempts} < ${MAX_ICON_ATTEMPTS}`))
    .orderBy(
      sql`case when exists (select 1 from ${items} join ${gearSetItems} on ${gearSetItems.itemId} = ${items.id} where ${items.iconId} = ${itemIcons.iconId}) then 0 else 1 end`,
      asc(itemIcons.attempts),
      asc(itemIcons.createdAt),
      asc(itemIcons.iconId),
    )
    .limit(1);
  return row?.iconId;
}

export async function saveIcon(db: Tx, iconId: string, file: { contentType: string; data: string }) {
  await db.update(itemIcons).set({ ...file, error: null, fetchedAt: new Date(), attempts: sql`${itemIcons.attempts} + 1` }).where(eq(itemIcons.iconId, iconId));
}

/**
 * Records a failed fetch; the icon is tried again later, a few times. After
 * the last try it's left alone until someone opens a gear set that uses it
 * (wantGearIcons), at most once per ICON_RECHECK_MS.
 */
export async function failIcon(db: Tx, iconId: string, error: string) {
  const [row] = await db.select({ attempts: itemIcons.attempts }).from(itemIcons).where(eq(itemIcons.iconId, iconId));
  const attempts = (row?.attempts ?? 0) + 1;
  const wait = attempts >= MAX_ICON_ATTEMPTS ? ICON_RECHECK_MS : ICON_RETRY_MS * 2 ** (attempts - 1);
  await db
    .update(itemIcons)
    .set({ attempts, error: error.slice(0, 300), nextAt: new Date(Date.now() + wait) })
    .where(eq(itemIcons.iconId, iconId));
}

/**
 * A gear set was opened and these items in it showed no icon: ask for another
 * look. Items with no icon name get it looked up (once per ICON_RECHECK_MS);
 * icons whose picture failed are tried again now, including ones that had
 * been given up on. The bot does the reading, at its usual pace.
 */
export async function wantGearIcons(db: Tx, itemIds: number[]) {
  const ids = [...new Set(itemIds)].filter((n) => Number.isInteger(n) && n > 0);
  if (!ids.length) return;
  const since = new Date(Date.now() - ICON_RECHECK_MS);
  await db
    .update(items)
    .set({ iconWantedAt: new Date() })
    .where(and(inArray(items.id, ids), isNull(items.iconId), isNull(items.iconWantedAt), or(isNull(items.iconCheckedAt), lt(items.iconCheckedAt, since))));
  await db
    .update(itemIcons)
    .set({ attempts: sql`least(${itemIcons.attempts}, ${MAX_ICON_ATTEMPTS - 1})`, nextAt: new Date() })
    .where(
      and(
        isNull(itemIcons.data),
        sql`${itemIcons.iconId} in (select ${items.iconId} from ${items} where ${inArray(items.id, ids)} and ${items.iconId} is not null)`,
        sql`(${itemIcons.attempts} < ${MAX_ICON_ATTEMPTS} or ${itemIcons.nextAt} <= now())`,
      ),
    );
}

/** The wiki's item database query for one item's icon name. */
export function iconNameQuery(itemName: string) {
  const quoted = itemName.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
  return `bucket('items').select('page_name','icon_id').where('page_name','${quoted}').limit(5).run()`;
}

/** The next item whose icon name someone is waiting on, oldest ask first. */
export async function nextIconNameCheck(db: Tx): Promise<{ id: number; name: string; wikiUrl: string | null } | undefined> {
  const [row] = await db.select({ id: items.id, name: items.name, wikiUrl: items.wikiUrl }).from(items).where(and(isNotNull(items.iconWantedAt), isNull(items.iconId))).orderBy(asc(items.iconWantedAt)).limit(1);
  return row;
}

/**
 * Saves what the wiki's item database said about one item's icon (rows from
 * iconNameQuery; none when it doesn't know the item). Returns the icon name
 * when its picture still has to be fetched.
 */
export async function saveIconName(db: Tx, item: { id: number; name: string }, rows: Record<string, unknown>[]): Promise<string | null> {
  const row = rows.find((r) => String(r.page_name ?? "").trim().toLowerCase() === item.name.toLowerCase()) ?? (rows.length === 1 ? rows[0] : undefined);
  return saveItemIconId(db, item.id, row ? iconIdFromRow(row) : null);
}

/**
 * Records a look for one item's icon name: the name when one was found (from
 * either wiki), and that the look happened. Returns the icon name when its
 * picture still has to be fetched.
 */
export async function saveItemIconId(db: Tx, itemId: number, iconId: string | null): Promise<string | null> {
  if (iconId) await db.insert(itemIcons).values({ iconId }).onConflictDoNothing();
  await db
    .update(items)
    .set({ ...(iconId ? { iconId } : {}), iconWantedAt: null, iconCheckedAt: new Date() })
    .where(eq(items.id, itemId));
  return iconId ? await iconToFetchNow(db, iconId) : null;
}

/** The icon name itself when its picture isn't held yet and hasn't been given up on. */
async function iconToFetchNow(db: Tx, iconId: string) {
  const [pic] = await db.select({ has: sql<boolean>`${itemIcons.data} is not null`, attempts: itemIcons.attempts }).from(itemIcons).where(eq(itemIcons.iconId, iconId));
  return pic && !pic.has && pic.attempts < MAX_ICON_ATTEMPTS ? iconId : null;
}

/**
 * What's still missing for one item's icon, right after the item was added
 * from a link: its icon name (look it up), or just the picture.
 */
export async function iconNeedsFor(db: Tx, itemId: number): Promise<{ item: { id: number; name: string; wikiUrl: string | null }; lookUpName: boolean; fetch: string | null } | undefined> {
  const [item] = await db.select({ id: items.id, name: items.name, iconId: items.iconId, wikiUrl: items.wikiUrl }).from(items).where(eq(items.id, itemId));
  if (!item) return undefined;
  return { item: { id: item.id, name: item.name, wikiUrl: item.wikiUrl }, lookUpName: !item.iconId, fetch: item.iconId ? await iconToFetchNow(db, item.iconId) : null };
}

/** An icon's picture for serving, or undefined when we don't hold it. */
export async function getItemIcon(db: Tx, iconId: string): Promise<{ contentType: string; bytes: Buffer } | undefined> {
  if (!iconId || iconId.length > 120) return undefined;
  const [row] = await db.select({ contentType: itemIcons.contentType, data: itemIcons.data }).from(itemIcons).where(eq(itemIcons.iconId, iconId));
  if (!row?.data || !row.contentType) return undefined;
  return { contentType: row.contentType, bytes: Buffer.from(row.data, "base64") };
}

/**
 * Starts the one pass that reads every item's icon name from the wiki, the
 * first time gear sets are switched on and no other import is running.
 * Returns whether it started one.
 */
export async function startIconImportOnce(db: Tx): Promise<boolean> {
  if (await iconImportStarted(db)) return false;
  const running = await currentItemImport(db);
  if (running && !running.doneAt) return false;
  await startItemImport(db, { discordId: null, name: "System", source: "system", access: null }, "icons");
  return true;
}

/** An icon a Rescan found for an item on one wiki, with its freshly fetched picture. */
export interface RescannedIcon {
  source: IconSource;
  iconId: string;
  file: { contentType: string; data: string };
}

/**
 * Stores the icons a Rescan just fetched (replacing any older picture) and
 * points the item at one. With one icon, that's it. When the two wikis have
 * different icons, the item keeps the one it had if that's among them, else
 * takes the icon of the wiki it came from, and the choices are returned so the
 * person who ran the Rescan can pick.
 */
export async function saveRescannedIcons(db: Tx, actor: Actor, itemId: number, found: RescannedIcon[]): Promise<{ iconId: string | null; choices: { source: IconSource; iconId: string }[] }> {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can rescan items.");
  const [item] = await db.select({ id: items.id, iconId: items.iconId, wikiUrl: items.wikiUrl }).from(items).where(eq(items.id, itemId));
  if (!item) throw new UserError("That item isn't on the item list.");
  const distinct = found.filter((f, i) => found.findIndex((o) => o.iconId === f.iconId) === i);
  for (const f of distinct) {
    await db
      .insert(itemIcons)
      .values({ iconId: f.iconId, ...f.file, fetchedAt: new Date(), attempts: 1 })
      .onConflictDoUpdate({ target: itemIcons.iconId, set: { ...f.file, error: null, fetchedAt: new Date() } });
  }
  if (!distinct.length) return { iconId: item.iconId, choices: [] };
  const own: IconSource | null = item.wikiUrl?.includes(WIKI_HOSTS.mmwiki) ? "mmwiki" : item.wikiUrl?.includes(WIKI_HOSTS.miraheze) ? "miraheze" : null;
  const pick = distinct.find((f) => f.iconId === item.iconId) ?? distinct.find((f) => f.source === own) ?? distinct[0]!;
  await db.update(items).set({ iconId: pick.iconId, iconWantedAt: null, iconCheckedAt: new Date(), updatedAt: new Date() }).where(eq(items.id, item.id));
  return { iconId: pick.iconId, choices: distinct.length > 1 ? distinct.map(({ source, iconId }) => ({ source, iconId })) : [] };
}

/** The person who ran a Rescan picks which wiki's icon the item shows. */
export async function chooseItemIcon(db: Tx, actor: Actor, itemId: number, iconId: string) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can pick an item's icon.");
  const [item] = await db.select({ id: items.id, name: items.name, iconId: items.iconId }).from(items).where(eq(items.id, itemId));
  if (!item) throw new UserError("That item isn't on the item list.");
  const [pic] = await db.select({ has: sql<boolean>`${itemIcons.data} is not null` }).from(itemIcons).where(eq(itemIcons.iconId, iconId));
  if (!pic?.has) throw new UserError("That icon isn't one we hold. Rescan the item again.");
  if (item.iconId === iconId) return;
  await db.update(items).set({ iconId, updatedAt: new Date() }).where(eq(items.id, item.id));
  await recordAudit(db, actor, {
    type: "system",
    action: "item.icon_chosen",
    summary: `${actor.name} picked the icon for ${item.name}`,
    entityType: "item",
    entityId: item.id,
    before: { iconId: item.iconId },
    after: { iconId },
  });
}
