import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { guildSettingsSchema, type GuildSettings } from "@tn/config";
import { guildLogos, guilds, type GuildContext, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";

/** The Branding uploader scales logos down to fit this box before sending them (the header shows them much smaller). */
export const LOGO_MAX_WIDTH = 1200;
export const LOGO_MAX_HEIGHT = 240;
/** Largest stored logo. A trimmed, scaled-down PNG is far below this. */
export const MAX_LOGO_BYTES = 1024 * 1024;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width and height from a PNG's header, or null when the bytes aren't a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 24 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  // The first chunk is always IHDR: length (4), "IHDR" (4), width (4), height (4).
  if (String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!) !== "IHDR") return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

function requireSettingsAccess(actor: Actor) {
  if (!actor.access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can change the guild's branding.");
}

async function storeBranding(db: Tx, guild: GuildContext, branding: GuildSettings["branding"]) {
  // Read the stored settings again so a Settings save moments ago isn't undone by this one.
  const [row] = await db.select({ settings: guilds.settings }).from(guilds).where(eq(guilds.id, guild.id)).for("update");
  const settings = guildSettingsSchema.parse({ ...(row?.settings as object), branding });
  await db.update(guilds).set({ settings, updatedAt: new Date() }).where(eq(guilds.id, guild.id));
  return settings;
}

/**
 * Sets the logo the site header shows instead of the guild's name. The
 * uploader's browser has already trimmed it and turned it into a PNG. Takes
 * the platform connection, like saveGuildSettings.
 */
export async function saveGuildLogo(db: Tx, actor: Actor, guild: GuildContext, bytes: Uint8Array) {
  requireSettingsAccess(actor);
  if (bytes.byteLength > MAX_LOGO_BYTES) throw new UserError("That logo is too large to store. Trim it closer or use a simpler image.");
  const size = pngSize(bytes);
  if (!size) throw new UserError("The logo couldn't be read as an image. Choose a PNG, JPEG, WebP, GIF, or SVG file.");
  if (size.width > LOGO_MAX_WIDTH || size.height > LOGO_MAX_HEIGHT) throw new UserError(`Logos can be at most ${LOGO_MAX_WIDTH} by ${LOGO_MAX_HEIGHT} pixels after trimming.`);

  const data = Buffer.from(bytes).toString("base64");
  const logo = { version: randomBytes(6).toString("hex"), ...size };
  return db.transaction(async (tx) => {
    await tx
      .insert(guildLogos)
      .values({ guildId: guild.id, contentType: "image/png", data, createdBy: actor.discordId })
      .onConflictDoUpdate({ target: guildLogos.guildId, set: { contentType: "image/png", data, createdBy: actor.discordId, updatedAt: new Date() } });
    const settings = await storeBranding(tx, guild, { ...guild.settings.branding, logo });
    await recordAudit(tx, actor, {
      type: "admin",
      action: "guild_logo.changed",
      summary: `${actor.name} ${guild.settings.branding.logo ? "replaced" : "set"} the site logo (${size.width} × ${size.height})`,
      entityType: "guild",
      entityId: guild.id,
      guildId: guild.id,
    });
    return { settings, logo };
  });
}

/** Back to the guild's name as text. */
export async function removeGuildLogo(db: Tx, actor: Actor, guild: GuildContext) {
  requireSettingsAccess(actor);
  return db.transaction(async (tx) => {
    const removed = await tx.delete(guildLogos).where(eq(guildLogos.guildId, guild.id)).returning({ guildId: guildLogos.guildId });
    const settings = await storeBranding(tx, guild, { ...guild.settings.branding, logo: undefined });
    if (removed.length || guild.settings.branding.logo) {
      await recordAudit(tx, actor, {
        type: "admin",
        action: "guild_logo.removed",
        summary: `${actor.name} removed the site logo`,
        entityType: "guild",
        entityId: guild.id,
        guildId: guild.id,
      });
    }
    return { settings };
  });
}

/** The logo picture. Works on the platform connection or a guild's own. */
export async function getGuildLogo(db: Tx, guildId: number) {
  const [row] = await db.select().from(guildLogos).where(eq(guildLogos.guildId, guildId));
  return row ? { contentType: row.contentType, bytes: Buffer.from(row.data, "base64") } : null;
}
