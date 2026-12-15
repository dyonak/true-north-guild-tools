import "server-only";
import type { AppConfig } from "@tn/config";
import { resolveRoleMap, type RoleMap } from "@tn/core";

const API = "https://discord.com/api/v10";

export interface GuildMemberResponse {
  user: { id: string; username: string; global_name: string | null; avatar: string | null };
  nick: string | null;
  avatar: string | null;
  roles: string[];
  joined_at: string;
}

/** Reads the signed-in user's membership in our server with their own OAuth token (guilds.members.read). */
export async function fetchOwnGuildMember(accessToken: string, guildId: string): Promise<GuildMemberResponse | null> {
  const res = await fetch(`${API}/users/@me/guilds/${guildId}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Discord member lookup failed: ${res.status} ${await res.text()}`);
  return (await res.json()) as GuildMemberResponse;
}

let roleCache: { map: RoleMap; at: number } | undefined;

/** Role ID → app role, from the guild's role list (bot token), cached for five minutes. */
export async function getRoleMap(config: AppConfig): Promise<RoleMap> {
  if (roleCache && Date.now() - roleCache.at < 5 * 60_000) return roleCache.map;
  const res = await fetch(`${API}/guilds/${config.discord.guildId}/roles`, {
    headers: { Authorization: `Bot ${config.discord.token}` },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Discord role list failed: ${res.status} ${await res.text()}`);
  const roles = (await res.json()) as { id: string; name: string }[];
  roleCache = { map: resolveRoleMap(config, roles), at: Date.now() };
  return roleCache.map;
}

export function avatarUrl(m: GuildMemberResponse, guildId: string): string {
  if (m.avatar) return `https://cdn.discordapp.com/guilds/${guildId}/users/${m.user.id}/avatars/${m.avatar}.png?size=128`;
  if (m.user.avatar) return `https://cdn.discordapp.com/avatars/${m.user.id}/${m.user.avatar}.png?size=128`;
  return `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(m.user.id) >> 22n) % 6}.png`;
}
