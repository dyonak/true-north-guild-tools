import "server-only";
import type { GuildContext } from "@tn/db";
import { discordOccurrences, type DiscordRecurrenceRule } from "@tn/core";
import { botTokenFor, guildRoles } from "./discord";
import { DiscordCache, discordGet as discordRestGet } from "./discord-rest";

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

/** Bot-token GET through the shared rate-limit-aware client (see discord-rest.ts). */
async function discordGet<T>(token: string, path: string): Promise<T> {
  return discordRestGet<T>(`Bot ${token}`, path);
}

type ChannelRow = { id: string; name: string; type: number; parent_id: string | null; position: number };

/** The server's channel list, shared by the Settings tab and event forms; read at most once a minute per guild. */
const serverChannels = new DiscordCache<ChannelRow[]>(60_000);

/**
 * The guild's Discord roles and channels, read with its bot, so the Settings
 * tab can offer pick lists instead of raw IDs. Cached (roles five minutes,
 * channels one minute) so page views don't each call Discord. Null when
 * Discord can't be reached or the bot isn't in the server.
 */
export async function discordServerInfo(guild: GuildContext): Promise<{ roles: DiscordRole[]; channels: DiscordChannel[] } | null> {
  if (!guild.discordGuildId) return null;
  try {
    const [roles, channels] = await Promise.all([
      guildRoles(guild),
      serverChannels.get(guild.id, async () => discordGet<ChannelRow[]>(await botTokenFor(guild), `/guilds/${guild.discordGuildId}/channels`)),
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

type ScheduledEventRow = {
  id: string;
  name: string;
  status: number;
  description?: string | null;
  scheduled_start_time: string;
  scheduled_end_time: string | null;
  image?: string | null;
  user_count?: number;
  entity_metadata?: { location?: string } | null;
  recurrence_rule: DiscordRecurrenceRule | null;
};

/** Discord rate-limits this list tightly, so it's read at most once a minute per server and shared by every page view. */
const EVENTS_TTL_MS = 60_000;
const eventsCache = new Map<number, { at: number; rows: ScheduledEventRow[] }>();
const eventsInFlight = new Map<number, Promise<ScheduledEventRow[]>>();

async function scheduledEventRows(guild: GuildContext): Promise<ScheduledEventRow[]> {
  const hit = eventsCache.get(guild.id);
  if (hit && Date.now() - hit.at < EVENTS_TTL_MS) return hit.rows;
  const pending = eventsInFlight.get(guild.id);
  if (pending) return pending;
  const load = (async () => {
    try {
      const rows = await discordGet<ScheduledEventRow[]>(await botTokenFor(guild), `/guilds/${guild.discordGuildId}/scheduled-events?with_user_count=true`);
      eventsCache.set(guild.id, { at: Date.now(), rows });
      return rows;
    } catch (err) {
      // Rate limited or Discord down: keep showing the last list we had.
      if (hit) return hit.rows;
      throw err;
    } finally {
      eventsInFlight.delete(guild.id);
    }
  })();
  eventsInFlight.set(guild.id, load);
  return load;
}

export interface DiscordScheduledEvent {
  /** Unique per occurrence. */
  id: string;
  /** Discord's id for the event. */
  discordId: string;
  name: string;
  start: string;
  /** End of this occurrence, if Discord has one. */
  end: string | null;
  description: string | null;
  location: string | null;
  imageUrl: string | null;
  /** How many clicked Interested. */
  interested: number | null;
  url: string;
}

/**
 * Occurrences of the server's own Discord Events (shown read-only on the Events
 * calendar) between from and to. Recurring events are expanded from their rule.
 * error says why Discord couldn't be read, for Guild Admins.
 */
export async function discordScheduledEvents(guild: GuildContext, from: Date, to: Date): Promise<{ events: DiscordScheduledEvent[]; error: string | null }> {
  if (!guild.discordGuildId) return { events: [], error: null };
  try {
    const rows = await scheduledEventRows(guild);
    const events: DiscordScheduledEvent[] = [];
    for (const r of rows) {
      // 3 completed, 4 cancelled. A recurring event stays scheduled between occurrences.
      if (r.status === 4 || (r.status === 3 && !r.recurrence_rule)) continue;
      const length = r.scheduled_end_time ? new Date(r.scheduled_end_time).getTime() - new Date(r.scheduled_start_time).getTime() : null;
      for (const start of discordOccurrences(r, from, to, guild.timezone)) {
        events.push({
          id: `${r.id}-${start.getTime()}`,
          discordId: r.id,
          name: r.name,
          start: start.toISOString(),
          end: length && length > 0 ? new Date(start.getTime() + length).toISOString() : null,
          description: r.description?.trim() || null,
          location: r.entity_metadata?.location ?? null,
          imageUrl: r.image ? `https://cdn.discordapp.com/guild-events/${r.id}/${r.image}.png?size=600` : null,
          interested: typeof r.user_count === "number" ? r.user_count : null,
          url: `https://discord.com/events/${guild.discordGuildId}/${r.id}`,
        });
      }
    }
    return { events, error: null };
  } catch (err) {
    const message = (err as Error).message;
    console.warn(`Could not read Discord events for ${guild.discordGuildId}: ${message}`);
    return { events: [], error: message };
  }
}

export function discordChannelUrl(guild: GuildContext, channelId: string) {
  return `https://discord.com/channels/${guild.discordGuildId}/${channelId}`;
}
