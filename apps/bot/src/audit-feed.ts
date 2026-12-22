import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { ChannelType, type TextChannel } from "discord.js";
import { auditLog, type Db } from "@tn/db";
import type { BotContext } from "./context";
import { log } from "./log";

const POLL_MS = 5_000;
const MAX_ATTEMPTS = 5;
/** Discord allows about five messages per five seconds per channel, so entries are packed into as few messages as fit. */
const MESSAGE_LIMIT = 2000;
/** How long to wait before looking up a missing or broken audit channel again. */
const CHANNEL_RETRY_MS = 10 * 60_000;
const SOURCE_ICON: Record<string, string> = { discord: "🤖", web: "🌐", system: "⚙️" };
const TYPE_LABEL: Record<string, string> = { roster: "Roster", event: "Event", dkp: "DKP", timers: "Timers", system: "System", admin: "Admin" };
const TYPE_ICON: Record<string, string> = { roster: "👤", event: "📅", dkp: "💵", timers: "⏰", system: "🔧", admin: "🔑" };

/**
 * Posts every new audit log row to its guild's private audit channel. Web
 * actions are written to the same table, so each channel is one complete feed.
 * Reads across guilds on the platform connection; each row goes only to the
 * channel of the guild it belongs to.
 */
export function startAuditFeed(db: Db, guilds: () => BotContext[]) {
  let running = false;
  const channels = new Map<string, TextChannel>();
  const warned = new Set<number>();
  const badUntil = new Map<string, number>();

  const channelFor = async (ctx: BotContext): Promise<TextChannel | undefined> => {
    const id = ctx.guild.settings.channels.audit;
    if (!id) {
      if (!warned.has(ctx.guild.id)) log.warn(`[${ctx.guild.slug}] No audit channel set; audit entries are stored but not posted.`);
      warned.add(ctx.guild.id);
      return undefined;
    }
    const cached = channels.get(id);
    if (cached) return cached;
    if ((badUntil.get(id) ?? 0) > Date.now()) return undefined;
    const fetched = await ctx.client.channels.fetch(id).catch((e) => {
      badUntil.set(id, Date.now() + CHANNEL_RETRY_MS);
      throw e;
    });
    if (!fetched || fetched.type !== ChannelType.GuildText || fetched.guildId !== ctx.serverId) {
      log.error(`[${ctx.guild.slug}] Audit channel ${id} is missing, not a text channel, or in another server. Checking again in 10 minutes.`);
      badUntil.set(id, Date.now() + CHANNEL_RETRY_MS);
      return undefined;
    }
    channels.set(id, fetched);
    return fetched;
  };

  let current: Promise<void> | null = null;
  let stopped = false;
  const tick = () => {
    if (running || stopped) return current ?? Promise.resolve();
    current = pass().finally(() => {
      current = null;
    });
    return current;
  };
  const pass = async () => {
    running = true;
    try {
      const ready = new Map<number, TextChannel>();
      for (const ctx of guilds()) {
        const channel = await channelFor(ctx).catch((e) => {
          log.error(`[${ctx.guild.slug}] Audit channel lookup failed`, e);
          return undefined;
        });
        if (channel) ready.set(ctx.guild.id, channel);
      }
      if (!ready.size) return;
      const rows = await db
        .select()
        .from(auditLog)
        .where(and(isNull(auditLog.postedAt), lt(auditLog.postAttempts, MAX_ATTEMPTS), inArray(auditLog.guildId, [...ready.keys()])))
        .orderBy(asc(auditLog.id))
        .limit(100);
      const byGuild = new Map<number, (typeof rows)[number][]>();
      for (const row of rows) byGuild.set(row.guildId, [...(byGuild.get(row.guildId) ?? []), row]);
      for (const [guildId, guildRows] of byGuild) {
        for (const batch of packAudit(guildRows)) {
          const ids = batch.map((r) => r.id);
          try {
            // The nonce makes a retry of the same batch (after a timeout that
            // actually went through, or a restart before postedAt was saved)
            // come back as the message already sent instead of a duplicate.
            await ready.get(guildId)!.send({ content: batch.map(formatAudit).join("\n"), allowedMentions: { parse: [] }, nonce: auditNonce(ids), enforceNonce: true });
            await db.update(auditLog).set({ postedAt: new Date() }).where(inArray(auditLog.id, ids));
          } catch (err) {
            log.error(`Posting audit entries ${ids.join(", ")} failed`, err);
            await db
              .update(auditLog)
              .set({ postAttempts: sql`${auditLog.postAttempts} + 1` })
              .where(inArray(auditLog.id, ids));
            break; // keep each guild's feed in order
          }
        }
      }
    } catch (err) {
      log.error("Audit feed tick failed", err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), POLL_MS);
  void tick();
  return {
    /** Stop polling and let a post in progress record that it was posted. */
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}

/** One nonce per batch (first and last row id), at most 25 characters. */
export function auditNonce(ids: number[]): string {
  return `a.${ids[0]!.toString(36)}.${ids[ids.length - 1]!.toString(36)}`;
}

/** Splits rows (oldest first) into groups whose lines fit in one Discord message. */
export function packAudit<T extends Parameters<typeof formatAudit>[0]>(rows: T[]): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let length = 0;
  for (const row of rows) {
    const add = formatAudit(row).length + (current.length ? 1 : 0);
    if (current.length && length + add > MESSAGE_LIMIT) {
      batches.push(current);
      current = [];
      length = 0;
    }
    length += current.length ? add : formatAudit(row).length;
    current.push(row);
  }
  if (current.length) batches.push(current);
  return batches;
}

export function formatAudit(row: typeof auditLog.$inferSelect): string {
  const when = Math.floor(row.createdAt.getTime() / 1000);
  const icon = SOURCE_ICON[row.source] ?? "•";
  const typeIcon = TYPE_ICON[row.type] ? `${TYPE_ICON[row.type]} ` : "";
  const text = `${icon} <t:${when}:f> ${typeIcon}**${TYPE_LABEL[row.type] ?? row.type}** · ${row.summary}`;
  return text.length > 1900 ? `${text.slice(0, 1897)}...` : text;
}
