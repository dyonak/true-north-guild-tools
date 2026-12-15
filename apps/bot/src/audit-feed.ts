import { and, asc, eq, isNull, lt, sql } from "drizzle-orm";
import { ChannelType, type TextChannel } from "discord.js";
import { auditLog } from "@tn/db";
import type { BotContext } from "./context";
import { log } from "./log";

const POLL_MS = 5_000;
const MAX_ATTEMPTS = 5;
const SOURCE_ICON: Record<string, string> = { discord: "💬", web: "🌐", system: "⚙️" };

/**
 * Posts every new audit log row to the private audit channel. Web actions are
 * written to the same table, so the channel is one complete feed.
 */
export function startAuditFeed(ctx: BotContext) {
  const channelId = ctx.config.discord.channels.audit;
  if (!channelId) {
    log.warn("No audit channel configured (discord.channels.audit); audit entries are stored but not posted.");
    return;
  }
  let running = false;
  let channel: TextChannel | undefined;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (!channel) {
        const fetched = await ctx.client.channels.fetch(channelId);
        if (!fetched || fetched.type !== ChannelType.GuildText) {
          log.error(`Audit channel ${channelId} is missing or not a text channel.`);
          return;
        }
        channel = fetched;
      }
      const rows = await ctx.db
        .select()
        .from(auditLog)
        .where(and(isNull(auditLog.postedAt), lt(auditLog.postAttempts, MAX_ATTEMPTS)))
        .orderBy(asc(auditLog.id))
        .limit(10);
      for (const row of rows) {
        try {
          await channel.send({ content: formatAudit(row), allowedMentions: { parse: [] } });
          await ctx.db.update(auditLog).set({ postedAt: new Date() }).where(eq(auditLog.id, row.id));
        } catch (err) {
          log.error(`Posting audit entry ${row.id} failed`, err);
          await ctx.db
            .update(auditLog)
            .set({ postAttempts: sql`${auditLog.postAttempts} + 1` })
            .where(eq(auditLog.id, row.id));
          break;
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
  const text = `${icon} <t:${when}:f> ${row.summary}`;
  return text.length > 1900 ? `${text.slice(0, 1897)}...` : text;
}
