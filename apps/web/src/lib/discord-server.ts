import "server-only";
import type { GuildContext } from "@tn/db";
import { botTokenFor } from "./discord";

export interface DiscordRole {
  id: string;
  name: string;
}
export interface DiscordChannel {
  id: string;
  name: string;
  /** 0 text, 2 voice, 4 category, 5 announcement, 13 stage, 15 forum */
  type: number;
  parentId: string | null;
  position: number;
}

async function discordGet<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`https://discord.com/api/v10${path}`, {
    headers: { Authorization: `Bot ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Discord ${path} answered ${res.status}`);
  return (await res.json()) as T;
}

/**
 * The guild's Discord roles and channels, read with its bot, so the Settings
 * tab can offer pick lists instead of raw IDs. Null when Discord can't be
 * reached or the bot isn't in the server.
 */
export async function discordServerInfo(guild: GuildContext): Promise<{ roles: DiscordRole[]; channels: DiscordChannel[] } | null> {
  if (!guild.discordGuildId) return null;
  try {
    const token = await botTokenFor(guild);
    const [roles, channels] = await Promise.all([
      discordGet<{ id: string; name: string; position: number; managed: boolean }[]>(token, `/guilds/${guild.discordGuildId}/roles`),
      discordGet<{ id: string; name: string; type: number; parent_id: string | null; position: number }[]>(token, `/guilds/${guild.discordGuildId}/channels`),
    ]);
    return {
      roles: roles
        .filter((r) => !r.managed && r.id !== guild.discordGuildId)
        .sort((a, b) => b.position - a.position)
        .map((r) => ({ id: r.id, name: r.name })),
      channels: channels
        .map((c) => ({ id: c.id, name: c.name, type: c.type, parentId: c.parent_id, position: c.position }))
        .sort((a, b) => a.position - b.position),
    };
  } catch (err) {
    console.warn(`Could not read Discord server ${guild.discordGuildId}: ${(err as Error).message}`);
    return null;
  }
}

export interface DiscordScheduledEvent {
  id: string;
  name: string;
  start: string;
  end: string | null;
  url: string;
}

/** Events from the server's own Discord Events list (shown read-only on the Schedule). */
export async function discordScheduledEvents(guild: GuildContext): Promise<DiscordScheduledEvent[]> {
  if (!guild.discordGuildId) return [];
  try {
    const token = await botTokenFor(guild);
    const rows = await discordGet<{ id: string; name: string; scheduled_start_time: string; scheduled_end_time: string | null }[]>(
      token,
      `/guilds/${guild.discordGuildId}/scheduled-events`,
    );
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      start: r.scheduled_start_time,
      end: r.scheduled_end_time,
      url: `https://discord.com/events/${guild.discordGuildId}/${r.id}`,
    }));
  } catch (err) {
    console.warn(`Could not read Discord events for ${guild.discordGuildId}: ${(err as Error).message}`);
    return [];
  }
}

export function discordChannelUrl(guild: GuildContext, channelId: string) {
  return `https://discord.com/channels/${guild.discordGuildId}/${channelId}`;
}
