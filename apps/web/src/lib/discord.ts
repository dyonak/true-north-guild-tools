import "server-only";
import { loadConfig } from "@tn/config";
import { resolveRoleMap, type RoleMap } from "@tn/core";
import { listGuildBotTokens, platformDb, type GuildContext } from "@tn/db";
import { DiscordCache, discordGet } from "./discord-rest";

export interface GuildMemberResponse {
  user: { id: string; username: string; global_name: string | null; avatar: string | null };
  nick: string | null;
  avatar: string | null;
  roles: string[];
  joined_at: string;
  communication_disabled_until?: string | null;
}

/** Reads the signed-in user's membership in a Discord server with their own OAuth token (guilds.members.read). */
export async function fetchOwnGuildMember(accessToken: string, discordGuildId: string): Promise<GuildMemberResponse | null> {
  return discordGet<GuildMemberResponse>(`Bearer ${accessToken}`, `/users/@me/guilds/${discordGuildId}/member`, { notFoundNull: true });
}

/** The guild's own bot token if it brought one, else the shared bot's. */
export async function botTokenFor(guild: GuildContext): Promise<string> {
  const config = loadConfig();
  const own = (await listGuildBotTokens(platformDb(), config)).get(guild.id);
  return own ?? config.discord.token;
}

/** The server's role list, shared by logins and the Settings tab; read at most every five minutes. */
const serverRoles = new DiscordCache<{ id: string; name: string; position: number; managed: boolean; permissions: string }[]>(5 * 60_000);

/** The guild's Discord roles (bot token), cached per guild for five minutes; the last list is kept if Discord is rate-limiting. */
export async function guildRoles(guild: GuildContext) {
  if (!guild.discordGuildId) return [];
  return serverRoles.get(guild.id, async () => discordGet(`Bot ${await botTokenFor(guild)}`, `/guilds/${guild.discordGuildId}/roles`));
}

/** Forgets a guild's cached roles (after its role settings change, or to pick up new roles). */
export function clearRoleCache(guildId: number) {
  serverRoles.delete(guildId);
}

/** Role ID → app role, from the guild's role list. */
export async function getRoleMap(guild: GuildContext): Promise<RoleMap> {
  if (!guild.discordGuildId) return new Map();
  return resolveRoleMap(guild.settings, await guildRoles(guild));
}

export function avatarUrl(m: GuildMemberResponse, discordGuildId: string): string {
  if (m.avatar) return `https://cdn.discordapp.com/guilds/${discordGuildId}/users/${m.user.id}/avatars/${m.avatar}.png?size=128`;
  if (m.user.avatar) return `https://cdn.discordapp.com/avatars/${m.user.id}/${m.user.avatar}.png?size=128`;
  return `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(m.user.id) >> 22n) % 6}.png`;
}

/** Reads someone's membership in a guild's Discord server with the guild's bot. Null if they aren't in it. */
export async function fetchGuildMemberAsBot(guild: GuildContext, discordId: string): Promise<GuildMemberResponse | null> {
  if (!guild.discordGuildId) return null;
  return discordGet<GuildMemberResponse>(`Bot ${await botTokenFor(guild)}`, `/guilds/${guild.discordGuildId}/members/${discordId}`, { notFoundNull: true });
}
