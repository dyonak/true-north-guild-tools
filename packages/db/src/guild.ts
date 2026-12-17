import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { parseGuildSettings, type AppConfig, type GuildSettings } from "@tn/config";
import type { Tx } from "./index";
import { guildBots, guildDomains, guilds, members, type GuildStatus } from "./schema";
import { decryptSecret } from "./secrets";

/** Everything guild-specific that code needs to act for a guild. */
export interface GuildContext {
  id: number;
  slug: string;
  name: string;
  discordGuildId: string | null;
  timezone: string;
  settings: GuildSettings;
  status: GuildStatus;
  plan: string;
}

export function toGuildContext(row: typeof guilds.$inferSelect): GuildContext {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    discordGuildId: row.discordGuildId,
    timezone: row.timezone,
    settings: parseGuildSettings(row.settings),
    status: row.status,
    plan: row.plan,
  };
}

/** Statuses whose site and bot keep working. */
export const SERVED_STATUSES: GuildStatus[] = ["active", "trial", "past_due", "suspended"];

export async function getGuildById(db: Tx, id: number): Promise<GuildContext | undefined> {
  const [row] = await db.select().from(guilds).where(eq(guilds.id, id));
  return row ? toGuildContext(row) : undefined;
}

export async function getGuildByDiscordId(db: Tx, discordGuildId: string): Promise<GuildContext | undefined> {
  const [row] = await db.select().from(guilds).where(eq(guilds.discordGuildId, discordGuildId));
  return row ? toGuildContext(row) : undefined;
}

export async function listServedGuilds(db: Tx): Promise<GuildContext[]> {
  const rows = await db.select().from(guilds).where(inArray(guilds.status, SERVED_STATUSES)).orderBy(asc(guilds.id));
  return rows.map(toGuildContext);
}

// ---------------------------------------------------------------------------
// Which guild does a web address belong to?
// ---------------------------------------------------------------------------

export const RESERVED_SLUGS = new Set(["www", "api", "auth", "admin", "app", "sites", "mail", "status", "help", "support", "billing"]);
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function isValidSlug(slug: string) {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

/** "TrueNorth.page:443." → "truenorth.page" */
export function normalizeHost(host: string | null | undefined): string {
  if (!host) return "";
  let h = host.trim().toLowerCase();
  if (h.startsWith("[")) return h; // IPv6 literal, never a guild
  h = h.replace(/:\d+$/, "").replace(/\.$/, "");
  return h;
}

/** Hosts that only exist inside the server (Next's own internal requests, container names, IPs). */
function isInternalHost(host: string): boolean {
  const h = normalizeHost(host);
  return !h || h.startsWith("[") || !h.includes(".") || /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
}

/**
 * The address the visitor actually used. Normally the Host header. When Next
 * renders the page after a server action's redirect it calls itself at
 * localhost, so the Host is internal: then use X-Forwarded-Host, or the Origin
 * or Referer the browser sent with the action.
 */
export function publicHost(get: (name: string) => string | null | undefined): string {
  const host = get("host") ?? "";
  if (!isInternalHost(host)) return host;
  const forwarded = get("x-forwarded-host")?.split(",")[0]?.trim();
  if (forwarded && !isInternalHost(forwarded)) return forwarded;
  for (const name of ["origin", "referer"]) {
    const v = get(name);
    if (!v) continue;
    try {
      const h = new URL(v).host;
      if (!isInternalHost(h)) return h;
    } catch {
      // not a URL
    }
  }
  return host;
}

export type HostTarget =
  | { kind: "platform" }
  | { kind: "guild"; guild: GuildContext; directLogin?: boolean; canonicalHost?: string }
  | { kind: "unknown"; host: string };

/**
 * Maps a request's Host header to what should be served:
 * - no platform.baseDomain configured: always the home guild (single-guild mode)
 * - the base domain or www.<base>: the DKPHall site
 * - <slug>.<base>: that guild
 * - a verified custom domain: its guild
 */
export async function resolveHost(db: Tx, rawHost: string, platform: AppConfig["platform"]): Promise<HostTarget> {
  const host = normalizeHost(rawHost);
  const home = async (): Promise<HostTarget> => {
    const g = await getGuildById(db, platform.homeGuildId);
    return g ? { kind: "guild", guild: g } : { kind: "unknown", host };
  };
  const base = platform.baseDomain ? normalizeHost(platform.baseDomain) : "";
  if (!base) return home();
  if (host === base || host === `www.${base}`) return { kind: "platform" };

  let row: typeof guilds.$inferSelect | undefined;
  let directLogin = false;
  let canonicalHost: string | undefined;
  if (host.endsWith(`.${base}`)) {
    const slug = host.slice(0, -(base.length + 1));
    if (!slug.includes(".")) [row] = await db.select().from(guilds).where(eq(guilds.slug, slug));
  } else {
    // example.com and www.example.com are the same site: the one registered is
    // canonical, and the other redirects to it (Discord's redirect list and the
    // login cookies only know the registered one).
    const alias = host.startsWith("www.") ? host.slice(4) : `www.${host}`;
    const found = await db
      .select({ domain: guildDomains.domain, guild: guilds, verified: guildDomains.verified, directLogin: guildDomains.directLogin })
      .from(guildDomains)
      .innerJoin(guilds, eq(guilds.id, guildDomains.guildId))
      .where(inArray(guildDomains.domain, [host, alias]));
    const d = found.find((f) => f.domain === host && f.verified) ?? found.find((f) => f.verified);
    if (d) {
      row = d.guild;
      directLogin = d.directLogin;
      if (d.domain !== host) canonicalHost = d.domain;
    }
  }
  if (!row || !SERVED_STATUSES.includes(row.status)) return { kind: "unknown", host };
  return { kind: "guild", guild: toGuildContext(row), directLogin, ...(canonicalHost ? { canonicalHost } : {}) };
}

// ---------------------------------------------------------------------------
// Bots
// ---------------------------------------------------------------------------

export function tokenSecret(config: Pick<AppConfig, "platform" | "web">) {
  return config.platform.secretKey ?? `token-key:${config.web.authSecret}`;
}

/** Guild id → its own bot token, for guilds that brought their own bot. */
export async function listGuildBotTokens(db: Tx, config: Pick<AppConfig, "platform" | "web">): Promise<Map<number, string>> {
  const rows = await db.select().from(guildBots);
  const out = new Map<number, string>();
  for (const r of rows) out.set(r.guildId, decryptSecret(r.tokenEncrypted, tokenSecret(config)));
  return out;
}

// ---------------------------------------------------------------------------
// config.yml from before multi-guild support
// ---------------------------------------------------------------------------

/**
 * While config.yml still has discord.guildId, its guild settings (server,
 * roles, leaders, admins, channels, time zone) are copied to the home guild at
 * every start, until someone saves the guild's Settings tab: from then on the
 * database is the only source. web.url's host is registered as that guild's
 * domain either way. Returns true when settings were copied.
 */
export async function syncLegacyConfig(db: Tx, config: AppConfig): Promise<boolean> {
  const d = config.discord;
  if (!d.guildId) return false;
  const id = config.platform.homeGuildId;
  const current = await getGuildById(db, id);
  if (!current) return false;
  let applied = false;
  if (!current.settings.editedInWeb) {
    const settings: GuildSettings = {
      ...current.settings,
      roles: d.roles,
      guildLeaders: d.guildLeaders,
      guildAdmins: d.guildAdmins,
      channels: { ...current.settings.channels, ...definedOnly(d.channels) },
    };
    await db
      .update(guilds)
      .set({ discordGuildId: d.guildId, timezone: config.timezone, settings, updatedAt: new Date() })
      .where(eq(guilds.id, id));
    applied = true;
  }
  const host = normalizeHost(safeHost(config.web.url));
  if (host && host !== "localhost" && !/^[\d.]+$/.test(host) && host !== normalizeHost(config.platform.baseDomain)) {
    await db
      .insert(guildDomains)
      .values({ domain: host, guildId: id, verified: true, directLogin: true })
      // web.url is the address this install logged in on before multi-guild
      // mode, so its Discord redirect is already registered: log in there directly.
      .onConflictDoUpdate({ target: guildDomains.domain, set: { directLogin: true }, where: eq(guildDomains.guildId, id) });
  }
  return applied;
}

function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function safeHost(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** Guilds that have never had a Discord server set (used in startup warnings). */
export async function guildsWithoutServer(db: Tx) {
  return db.select({ id: guilds.id, name: guilds.name }).from(guilds).where(isNull(guilds.discordGuildId));
}

// ---------------------------------------------------------------------------
// The DKPHall site
// ---------------------------------------------------------------------------

/** True when the service runs many guilds behind platform.baseDomain. */
export function isMultiGuild(config: Pick<AppConfig, "platform">): boolean {
  return !!config.platform.baseDomain;
}

/** Address of the DKPHall site (no trailing slash), or null in single-guild mode. */
export function platformUrl(config: Pick<AppConfig, "platform">): string | null {
  if (!config.platform.baseDomain) return null;
  return (config.platform.url ?? `https://${normalizeHost(config.platform.baseDomain)}`).replace(/\/$/, "");
}

/** Every served guild this Discord user is on the roster of, with a link to each. Platform connection. */
export async function guildsForMember(db: Tx, discordId: string, config: Pick<AppConfig, "platform" | "web">) {
  const rows = await db
    .select({ guild: guilds, roles: members.roles, status: members.status, inServer: members.inServer })
    .from(members)
    .innerJoin(guilds, eq(guilds.id, members.guildId))
    .where(and(eq(members.discordId, discordId), inArray(guilds.status, SERVED_STATUSES)))
    .orderBy(asc(guilds.name));
  return Promise.all(
    rows.map(async (r) => {
      const guild = toGuildContext(r.guild);
      return { guild, roles: r.roles, active: r.status === "active" && r.inServer, url: await guildSiteUrl(db, guild, config) };
    }),
  );
}

/** A guild's site in multi-guild mode: its verified custom domain, else its subdomain. */
export async function guildSiteUrl(db: Tx, guild: GuildContext, config: Pick<AppConfig, "platform" | "web">): Promise<string> {
  const base = platformUrl(config);
  if (!base) return config.web.url.replace(/\/$/, "");
  const [custom] = await db
    .select()
    .from(guildDomains)
    .where(and(eq(guildDomains.guildId, guild.id), eq(guildDomains.verified, true)))
    .orderBy(asc(guildDomains.createdAt));
  if (custom) return `https://${custom.domain}`;
  const u = new URL(base);
  return `${u.protocol}//${guild.slug}.${u.host}`;
}
