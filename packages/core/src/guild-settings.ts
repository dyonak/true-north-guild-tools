import { eq } from "drizzle-orm";
import { FEATURE_LEVELS, guildSettingsSchema, type Feature, type FeatureLevel, type GuildSettings } from "@tn/config";
import { guilds, type GuildContext, type Tx } from "@tn/db";
import type { Access } from "./access";
import { diffFields, recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";

/** Can this person use a feature that is being rolled out behind a switch? */
export function featureEnabled(settings: Pick<GuildSettings, "features">, feature: Feature, access: Access | null | undefined): boolean {
  const level: FeatureLevel = settings.features[feature] ?? "off";
  if (level === "everyone") return true;
  if (!access) return false;
  // Guild Admins and Guild Leaders have officer rights, so they're in every level above Off.
  if (level === "officers") return access.isOfficer || access.isGuildAdmin || access.isSuperAdmin;
  if (level === "leaders") return access.canManageSystem;
  if (level === "admins") return access.isGuildAdmin || access.isSuperAdmin;
  return false;
}

/** Before Everyone, a feature is still being tested: its Discord parts stay out of public view. */
export function featureInTesting(settings: Pick<GuildSettings, "features">, feature: Feature): boolean {
  const level = settings.features[feature] ?? "off";
  return level === "admins" || level === "leaders" || level === "officers";
}

export const FEATURE_LEVEL_LABEL: Record<FeatureLevel, string> = {
  off: "Off",
  admins: "Guild Admins only",
  leaders: "Guild Leaders and Guild Admins",
  officers: "Officers",
  everyone: "Everyone",
};

export function isFeatureLevel(v: string): v is FeatureLevel {
  return (FEATURE_LEVELS as readonly string[]).includes(v);
}

/** Everything the Settings tab can change. */
export interface GuildSettingsInput {
  timezone: string;
  roles: GuildSettings["roles"];
  channels: GuildSettings["channels"];
  features: GuildSettings["features"];
  events: GuildSettings["events"];
  /** Left out = unchanged. */
  dkp?: GuildSettings["dkp"];
  /** Left out = unchanged. */
  welcome?: GuildSettings["welcome"];
  guildLeaders: string[];
  guildAdmins: string[];
}

const ID_RE = /^\d{17,20}$/;

/** "123, 456\n789" → ["123", "456", "789"], with invalid entries reported. */
export function parseIdList(raw: string): string[] {
  const ids = raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const bad = ids.filter((id) => !ID_RE.test(id));
  if (bad.length) throw new UserError(`Not a Discord user ID: ${bad.join(", ")}. IDs are 17 to 20 digits.`);
  return [...new Set(ids)];
}

function validTimezone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decay only ever applies to weeks or months that end after it was turned on:
 * turning it on, or changing between weekly and monthly, restarts the clock.
 */
function stampDecay(before: GuildSettings["dkp"]["decay"], next: GuildSettings["dkp"]["decay"], now = new Date()): GuildSettings["dkp"]["decay"] {
  if (!next.enabled) return { ...next, since: undefined };
  const keep = before.enabled && before.since && before.period === next.period;
  return { ...next, since: keep ? before.since : now.toISOString() };
}

/**
 * DKP starts the first time the feature goes to Everyone, and only once:
 * moving the switch down and back up later doesn't start it again.
 */
function stampDkpStart(before: GuildSettings, features: GuildSettings["features"], now = new Date()): string | undefined {
  if (before.dkp.startAt) return before.dkp.startAt;
  return features.dkp === "everyone" && before.features.dkp !== "everyone" ? now.toISOString() : undefined;
}

/**
 * Saves a guild's Settings tab. Guild Leaders and Guild Admins can change
 * settings; only Guild Admins (and service operators) can change who the Guild
 * Leaders and Guild Admins are, and a Guild Admin can't remove themselves, so
 * nobody locks the guild out of its own settings. Takes the platform connection
 * (guilds has no row-level security); the audit entry goes to this guild.
 */
export async function saveGuildSettings(db: Tx, actor: Actor, guild: GuildContext, input: GuildSettingsInput) {
  const access = actor.access;
  if (!access?.canManageSystem) throw new PermissionError("Only Guild Leaders and Guild Admins can change settings.");
  if (!validTimezone(input.timezone)) throw new UserError(`Unknown time zone "${input.timezone}". Use a name like America/Chicago.`);

  const before = guild.settings;
  const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const peopleChanged = !sameList(before.guildLeaders, input.guildLeaders) || !sameList(before.guildAdmins, input.guildAdmins);
  if (peopleChanged) {
    if (!access.isGuildAdmin && !access.isSuperAdmin) throw new PermissionError("Only Guild Admins can change the Guild Leaders and Guild Admins lists.");
    if (!access.isSuperAdmin && actor.discordId && !input.guildAdmins.includes(actor.discordId)) {
      throw new UserError("You can't remove yourself from Guild Admins. Ask another Guild Admin to do it.");
    }
  }

  // The logo is saved on its own (Settings > Branding): keep what is stored now, not what this page was loaded with.
  const [stored] = await db.select({ settings: guilds.settings }).from(guilds).where(eq(guilds.id, guild.id));
  const branding = (stored?.settings as Partial<GuildSettings> | undefined)?.branding ?? before.branding;

  const parsed = guildSettingsSchema.safeParse({
    ...before,
    branding,
    roles: input.roles,
    channels: { ...before.channels, ...input.channels },
    features: input.features,
    events: input.events,
    dkp: { ...(input.dkp ? { ...input.dkp, decay: stampDecay(before.dkp.decay, input.dkp.decay) } : before.dkp), startAt: stampDkpStart(before, input.features) },
    welcome: input.welcome ?? before.welcome,
    guildLeaders: input.guildLeaders,
    guildAdmins: input.guildAdmins,
    editedInWeb: true,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new UserError(`${issue.path.join(".")}: ${issue.message}`);
  }
  const settings = parsed.data;

  await db.update(guilds).set({ settings, timezone: input.timezone, updatedAt: new Date() }).where(eq(guilds.id, guild.id));

  // Older stored settings may lack newer channel keys entirely: compare every key either side has.
  const channelKeys = [...new Set([...Object.keys(before.channels), ...Object.keys(settings.channels)])] as (keyof GuildSettings["channels"])[];
  const flat = (s: GuildSettings, tz: string) => ({
    timezone: tz,
    ...Object.fromEntries(Object.entries(s.roles).map(([k, v]) => [`roles.${k}`, v])),
    ...Object.fromEntries(channelKeys.map((k) => [`channels.${k}`, s.channels[k] ?? null])),
    ...Object.fromEntries(Object.entries(s.features).map(([k, v]) => [`features.${k}`, v])),
    ...Object.fromEntries(Object.entries(s.events).map(([k, v]) => [`events.${k}`, v])),
    "dkp.spending": s.dkp.spending,
    // "since" is the server's own stamp, not something anyone changed.
    ...Object.fromEntries(Object.entries(s.dkp.decay).filter(([k]) => k !== "since").map(([k, v]) => [`dkp.decay.${k}`, v])),
    ...Object.fromEntries(Object.entries(s.welcome).map(([k, v]) => [`welcome.${k}`, v])),
    guildLeaders: s.guildLeaders.join(", "),
    guildAdmins: s.guildAdmins.join(", "),
  });
  const diff = diffFields(flat(before, guild.timezone), flat(settings, input.timezone));
  if (diff.changed) {
    await recordAudit(db, actor, {
      type: "admin",
      action: "guild_settings.changed",
      summary: `${actor.name} changed settings: ${Object.keys(diff.after).join(", ")}`,
      entityType: "guild",
      entityId: guild.id,
      before: diff.before,
      after: diff.after,
      guildId: guild.id,
    });
  }
  return { settings, changed: diff.changed };
}
