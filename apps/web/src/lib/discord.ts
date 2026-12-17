import "server-only";
import { loadConfig } from "@tn/config";
import { resolveRoleMap, type RoleMap } from "@tn/core";
import { listGuildBotTokens, platformDb, type GuildContext } from "@tn/db";

const API = "https://discord.com/api/v10";

export interface GuildMemberResponse {
  user: { id: string; username: string; global_name: string | null; avatar: string | null };
  nick: string | null;
  avatar: string | null;
  roles: string[];
  joined_at: string;
}

/** Reads the signed-in user's membership in a Discord server with their own OAuth token (guilds.members.read). */
export async function fetchOwnGuildMember(accessToken: string, discordGuildId: string): Promise<GuildMemberResponse | null> {
  const res = await fetch(`${API}/users/@me/guilds/${discordGuildId}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Discord member lookup failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as GuildMemberResponse;
}

/** The guild's own bot token if it brought one, else the shared bot's. */
export async function botTokenFor(guild: GuildContext): Promise<string> {
  const config = loadConfig();
  const own = (await listGuildBotTokens(platformDb(), config)).get(guild.id);
  return own ?? config.discord.token;
}

const roleCache = new Map<number, { map: RoleMap; at: number }>();

/** Forgets a guild's cached role map (after its role settings change). */
export function clearRoleCache(guildId: number) {
  roleCache.delete(guildId);
}

/** Role ID → app role, from the guild's role list (bot token), cached for five minutes. */
export async function getRoleMap(guild: GuildContext): Promise<RoleMap> {
  const hit = roleCache.get(guild.id);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.map;
  if (!guild.discordGuildId) return new Map();
  const res = await fetch(`${API}/guilds/${guild.discordGuildId}/roles`, {
    headers: { Authorization: `Bot ${await botTokenFor(guild)}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Discord role list failed: ${res.status} ${await res.text()}`);
  const roles = (await res.json()) as { id: string; name: string }[];
  const map = resolveRoleMap(guild.settings, roles);
  roleCache.set(guild.id, { map, at: Date.now() });
  return map;
}

export function avatarUrl(m: GuildMemberResponse, discordGuildId: string): string {
  if (m.avatar) return `https://cdn.discordapp.com/guilds/${discordGuildId}/users/${m.user.id}/avatars/${m.avatar}.png?size=128`;
  if (m.user.avatar) return `https://cdn.discordapp.com/avatars/${m.user.id}/${m.user.avatar}.png?size=128`;
  return `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(m.user.id) >> 22n) % 6}.png`;
}

/** Reads someone's membership in a guild's Discord server with the guild's bot. Null if they aren't in it. */
export async function fetchGuildMemberAsBot(guild: GuildContext, discordId: string): Promise<GuildMemberResponse | null> {
  if (!guild.discordGuildId) return null;
  const res = await fetch(`${API}/guilds/${guild.discordGuildId}/members/${discordId}`, {
    headers: { Authorization: `Bot ${await botTokenFor(guild)}` },
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Discord member lookup failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as GuildMemberResponse;
}
