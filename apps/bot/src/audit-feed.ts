import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { ChannelType, type TextChannel } from "discord.js";
import { auditLog, type Db } from "@tn/db";
import type { BotContext } from "./context";
import { log } from "./log";

const POLL_MS = 5_000;
const MAX_ATTEMPTS = 5;
const SOURCE_ICON: Record<string, string> = { discord: "💬", web: "🌐", system: "⚙️" };
const TYPE_LABEL: Record<string, string> = { roster: "Roster", event: "Event", dkp: "DKP", admin: "Admin" };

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

  const channelFor = async (ctx: BotContext): Promise<TextChannel | undefined> => {
    const id = ctx.guild.settings.channels.audit;
    if (!id) {
      if (!warned.has(ctx.guild.id)) log.warn(`[${ctx.guild.slug}] No audit channel set; audit entries are stored but not posted.`);
      warned.add(ctx.guild.id);
      return undefined;
    }
    const cached = channels.get(id);
    if (cached) return cached;
    const fetched = await ctx.client.channels.fetch(id);
    if (!fetched || fetched.type !== ChannelType.GuildText || fetched.guildId !== ctx.serverId) {
      log.error(`[${ctx.guild.slug}] Audit channel ${id} is missing, not a text channel, or in another server.`);
      return undefined;
    }
    channels.set(id, fetched);
    return fetched;
  };

  const tick = async () => {
    if (running) return;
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
        .limit(20);
      const failed = new Set<number>();
      for (const row of rows) {
        if (failed.has(row.guildId)) continue; // keep each guild's feed in order
        try {
          await ready.get(row.guildId)!.send({ content: formatAudit(row), allowedMentions: { parse: [] } });
          await db.update(auditLog).set({ postedAt: new Date() }).where(eq(auditLog.id, row.id));
        } catch (err) {
          log.error(`Posting audit entry ${row.id} failed`, err);
          failed.add(row.guildId);
          await db
            .update(auditLog)
            .set({ postAttempts: sql`${auditLog.postAttempts} + 1` })
            .where(eq(auditLog.id, row.id));
        }
      }
    } catch (err) {
      log.error("Audit feed tick failed", err);
    } finally {
      running = false;
    }
  };
  setInterval(tick, POLL_MS);
  void tick();
}

export function formatAudit(row: typeof auditLog.$inferSelect): string {
  const when = Math.floor(row.createdAt.getTime() / 1000);
  const icon = SOURCE_ICON[row.source] ?? "•";
  const text = `${icon} <t:${when}:f> **${TYPE_LABEL[row.type] ?? row.type}** · ${row.summary}`;
  return text.length > 1900 ? `${text.slice(0, 1897)}...` : text;
}
