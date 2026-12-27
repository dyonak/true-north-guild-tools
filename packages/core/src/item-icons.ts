/**
 * Item icon pictures. The wiki's item database names each item's icon (many
 * items share one); the pictures are fetched from the wiki's file server one
 * at a time, slowly, and kept in item_icons so pages never load them from the
 * wiki. Icons used in someone's gear set are fetched first.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, isNull, lte, sql } from "drizzle-orm";
import { gearSetItems, itemIcons, items, type Tx } from "@tn/db";
import { UserError } from "./errors";
import { currentItemImport, iconImportStarted, startItemImport } from "./item-import";

/** Wait between icon pictures: a few a minute, so the whole set trickles in over some hours. */
export const ICON_GAP_MS = 20_000;
/** Tries before an icon is left as a question mark, and the wait after a failed try (doubling). */
export const MAX_ICON_ATTEMPTS = 4;
const ICON_RETRY_MS = 6 * 60 * 60_000;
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

/** Fetches one icon picture. Throws a UserError when the wiki doesn't have it or sends something that isn't a picture. */
export async function fetchIconFile(iconId: string): Promise<{ contentType: string; data: string }> {
  const res = await fetch(iconFileUrl(iconId), { headers: { "User-Agent": USER_AGENT, Accept: "image/png,image/*" }, signal: AbortSignal.timeout(15_000), redirect: "follow" });
  if (!res.ok) throw new UserError(`The wiki answered ${res.status} ${res.statusText}.`.trim());
  const contentType = (res.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!/^image\/(png|webp|jpeg|gif)$/.test(contentType)) throw new UserError("The wiki didn't send a picture.");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > MAX_ICON_BYTES) throw new UserError("The picture's size is wrong for an icon.");
  return { contentType, data: bytes.toString("base64") };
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

/** Records a failed fetch; the icon is tried again later, a few times. */
export async function failIcon(db: Tx, iconId: string, error: string) {
  const [row] = await db.select({ attempts: itemIcons.attempts }).from(itemIcons).where(eq(itemIcons.iconId, iconId));
  const attempts = (row?.attempts ?? 0) + 1;
  await db
    .update(itemIcons)
    .set({ attempts, error: error.slice(0, 300), nextAt: new Date(Date.now() + ICON_RETRY_MS * 2 ** (attempts - 1)) })
    .where(eq(itemIcons.iconId, iconId));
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
