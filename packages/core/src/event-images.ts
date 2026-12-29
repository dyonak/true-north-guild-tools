import { createHash } from "node:crypto";
import { and, desc, eq, isNull } from "drizzle-orm";
import { eventImages, type Tx } from "@tn/db";
import type { Access } from "./access";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";

/** Largest event image we accept (Discord takes up to about 10 MB; keep the database small). */
export const MAX_EVENT_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
export { EVENT_THUMB_HEIGHT, EVENT_THUMB_WIDTH } from "./event-image-sizes";
const THUMB_PREFIX = "data:image/jpeg;base64,";
const MAX_THUMB_CHARS = 120_000;

/** The file name as the library shows it: no extension, at most 80 characters. */
function cleanImageName(name: string | null | undefined) {
  const s = (name ?? "").replace(/\.[A-Za-z0-9]{1,5}$/, "").replace(/\s+/g, " ").trim().slice(0, 80);
  return s || null;
}

/** The browser's thumbnail as bare base64, or null when it isn't a small JPEG data URL. */
function cleanThumb(thumb: string | null | undefined) {
  if (!thumb || !thumb.startsWith(THUMB_PREFIX) || thumb.length > MAX_THUMB_CHARS) return null;
  const b64 = thumb.slice(THUMB_PREFIX.length);
  return /^[A-Za-z0-9+/]+={0,2}$/.test(b64) ? b64 : null;
}

/**
 * Stores an uploaded event image in the guild's image library and returns its
 * id. The same file uploaded again is the image already there (put back in the
 * library if it had been removed), so the library doesn't fill with copies.
 */
export async function saveEventImage(db: Tx, actor: Actor, image: { contentType: string; bytes: Uint8Array; name?: string | null; thumb?: string | null }) {
  if (!IMAGE_TYPES.includes(image.contentType)) throw new UserError("Event images must be PNG, JPEG, GIF, or WebP.");
  if (image.bytes.byteLength > MAX_EVENT_IMAGE_BYTES) throw new UserError("Event images must be 4 MB or smaller.");
  const sha256 = createHash("sha256").update(image.bytes).digest("hex");
  const thumb = cleanThumb(image.thumb);
  const [same] = await db
    .select({ id: eventImages.id, hiddenAt: eventImages.hiddenAt, thumb: eventImages.thumb, name: eventImages.name })
    .from(eventImages)
    .where(eq(eventImages.sha256, sha256))
    .orderBy(eventImages.id)
    .limit(1);
  if (same) {
    if (same.hiddenAt || (!same.thumb && thumb) || !same.name)
      await db
        .update(eventImages)
        .set({ hiddenAt: null, thumb: same.thumb ?? thumb, name: same.name ?? cleanImageName(image.name) })
        .where(eq(eventImages.id, same.id));
    return same.id;
  }
  const [row] = await db
    .insert(eventImages)
    .values({ contentType: image.contentType, data: Buffer.from(image.bytes).toString("base64"), name: cleanImageName(image.name), sha256, thumb, createdBy: actor.discordId })
    .returning({ id: eventImages.id });
  return row!.id;
}

export async function getEventImage(db: Tx, imageId: number) {
  const [row] = await db.select().from(eventImages).where(eq(eventImages.id, imageId));
  return row ? { contentType: row.contentType, bytes: Buffer.from(row.data, "base64") } : null;
}

/** The small picture for the library grid: the stored thumbnail, or the image itself when it has none. */
export async function getEventImageThumb(db: Tx, imageId: number) {
  const [row] = await db.select({ thumb: eventImages.thumb }).from(eventImages).where(eq(eventImages.id, imageId));
  if (!row) return null;
  if (row.thumb) return { contentType: "image/jpeg", bytes: Buffer.from(row.thumb, "base64") };
  return getEventImage(db, imageId);
}

export interface LibraryImage {
  id: number;
  /** The uploaded file's name, or "Image 12" for images from before the library. */
  name: string;
  createdBy: string | null;
  createdAt: Date;
}

/** The guild's image library, newest first. Never loads the image data. */
export async function listEventImages(db: Tx): Promise<LibraryImage[]> {
  const rows = await db
    .select({ id: eventImages.id, name: eventImages.name, createdBy: eventImages.createdBy, createdAt: eventImages.createdAt })
    .from(eventImages)
    .where(isNull(eventImages.hiddenAt))
    .orderBy(desc(eventImages.id));
  return rows.map((r) => ({ ...r, name: r.name ?? `Image ${r.id}` }));
}

/** Officers can remove any library image; everyone else only the ones they uploaded. */
export function canRemoveEventImage(access: Access | null | undefined, actorId: string | null | undefined, image: Pick<LibraryImage, "createdBy">) {
  if (!access) return false;
  if (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin) return true;
  return !!actorId && image.createdBy === actorId && access.isGuildMember;
}

/**
 * Takes an image out of the library. Events that already use it keep it (and
 * so do weekly events' coming weeks); it just isn't offered for new events.
 */
export async function removeEventImage(db: Tx, actor: Actor, imageId: number) {
  const [row] = await db
    .select({ id: eventImages.id, name: eventImages.name, createdBy: eventImages.createdBy })
    .from(eventImages)
    .where(and(eq(eventImages.id, imageId), isNull(eventImages.hiddenAt)));
  if (!row) throw new UserError("Image not found.");
  if (!canRemoveEventImage(actor.access, actor.discordId, row)) throw new PermissionError("Only officers or the person who uploaded an image can remove it from the library.");
  await db.update(eventImages).set({ hiddenAt: new Date() }).where(eq(eventImages.id, imageId));
  const name = row.name ?? `Image ${row.id}`;
  await recordAudit(db, actor, {
    type: "event",
    action: "event.image_removed",
    summary: `${actor.name} removed the image ${name} from the event image library`,
    entityType: "event_image",
    entityId: row.id,
  });
}
