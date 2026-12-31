import { ChannelType, EmbedBuilder, type Message, type TextChannel } from "discord.js";
import {
  claimRoleNotice,
  closeOverdueRoles,
  expireEarthquakeSpawns,
  featureEnabled,
  pendingRoleNotices,
  roleNoticeText,
  eventLines,
  fitLines,
  getTimerBoardState,
  loadTimerBoard,
  saveTimerBoardState,
  TIMER_EVENT_DAYS,
  roleLines,
  timerLines,
  type TimerBoard,
} from "@tn/core";
import type { BotContext } from "./context";
import { messageNonce } from "./events";
import { log } from "./log";

/** The board's two embeds: world mob timers, then the next 7 days of events. */
/** The timers, then (under a gap) the other hourly roles in use, grouped by role. */
function boardTimerLines(board: TimerBoard) {
  const roles = roleLines(board);
  return roles.length ? [...timerLines(board), "", "**Hourly roles**", ...roles] : timerLines(board);
}

export function boardEmbeds(board: TimerBoard) {
  const timers = new EmbedBuilder()
    .setTitle("⏱️ World mob timers")
    .setColor(0xd4a017)
    .setDescription(fitLines(boardTimerLines(board), "No mobs have a respawn time yet. Officers set them in Admin > Taxonomy > Mobs."));
  const events = new EmbedBuilder()
    .setTitle(`📅 Events in the next ${TIMER_EVENT_DAYS} days`)
    .setColor(0x3b82f6)
    .setDescription(fitLines(eventLines(board), "Nothing scheduled."))
    .setFooter({ text: "Times show in your own time zone · updated every minute" })
    .setTimestamp(board.now);
  return [timers, events];
}

/**
 * Keeps one board message in the timers channel (Admin > Settings) and edits
 * it every minute. The message id is saved right after posting, so a restart
 * edits the same message; a deleted message is posted again. Also closes
 * hourly role sessions that ran past their time limit.
 */
export class TimerBoardRunner {
  private current?: Promise<void>;
  private stopped = false;
  private warnedFor?: string;

  constructor(private readonly ctx: BotContext) {}

  tick(): Promise<void> {
    if (this.current || this.stopped) return this.current ?? Promise.resolve();
    this.current = this.pass()
      .catch((err) => log.error(`[${this.ctx.guild.slug}] timers board pass failed`, err))
      .finally(() => (this.current = undefined));
    return this.current;
  }

  /** Redraw soon after a /role, /pop or /tod, rather than waiting up to a minute. */
  soon() {
    setTimeout(() => void this.tick(), 1500);
  }

  async stop() {
    this.stopped = true;
    await this.current;
  }

  private async pass() {
    const { ctx } = this;
    const settings = ctx.guild.settings;
    // Hourly roles run with timers off too: their time limits and "your role ended" DMs come first.
    await ctx.run((db) => closeOverdueRoles(db, ctx.guild));
    await this.sendTrackingNotices();
    if ((settings.features.timers ?? "off") === "off") return;
    // Earthquake spawns nobody called up or killed lapse after a day.
    await ctx.run((db) => expireEarthquakeSpawns(db));
    const channelId = settings.channels.timers;
    if (!channelId) return;
    const board = await ctx.run((db) => loadTimerBoard(db));
    const embeds = boardEmbeds(board);
    const state = await ctx.run((db) => getTimerBoardState(db));

    if (state?.messageId && state.channelId === channelId) {
      const channel = await this.channel(channelId);
      if (!channel) return;
      try {
        await channel.messages.edit(state.messageId, { content: "", embeds, allowedMentions: { parse: [] } });
        return;
      } catch (err) {
        if ((err as { code?: number }).code !== 10008) throw err; // Unknown Message: deleted by hand, post again.
      }
    } else if (state?.messageId && state.channelId !== channelId) {
      // The channel changed in Settings: tidy up the old board.
      const old = await this.channel(state.channelId);
      await old?.messages.delete(state.messageId).catch(() => undefined);
    }
    const channel = await this.channel(channelId);
    if (!channel) return;
    const sent: Message = await channel.send({ embeds, allowedMentions: { parse: [] }, nonce: messageNonce("tb", state?.messageId ?? channelId), enforceNonce: true });
    await ctx.run((db) => saveTimerBoardState(db, { channelId, messageId: sent.id }));
  }

  /** DMs everyone whose hourly role ended, whatever ended it. */
  private async sendTrackingNotices() {
    const { ctx } = this;
    const pending = await ctx.run((db) => pendingRoleNotices(db));
    for (const n of pending) {
      if (this.stopped) return;
      if (!(await ctx.run((db) => claimRoleNotice(db, n.id)))) continue;
      try {
        const actor = await ctx.actorFromRoster(n.memberId);
        const content = roleNoticeText(n, featureEnabled(ctx.guild.settings, "dkp", actor?.access));
        const user = await ctx.client.users.fetch(n.memberId);
        await user.send({ content, allowedMentions: { parse: [] }, nonce: messageNonce("tr", n.id), enforceNonce: true });
      } catch (err) {
        // Closed DMs and the like: the session is already marked, so it isn't retried every minute.
        log.warn(`[${ctx.guild.slug}] hourly role DM to ${n.memberId} failed: ${(err as Error).message}`);
      }
    }
  }

  private async channel(id: string): Promise<TextChannel | null> {
    const guild = await this.ctx.discordGuild();
    const ch = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id).catch(() => null));
    if (!ch || (ch.type !== ChannelType.GuildText && ch.type !== ChannelType.GuildAnnouncement)) {
      if (this.warnedFor !== id) log.warn(`[${this.ctx.guild.slug}] timers channel ${id} isn't a text channel the bot can see`);
      this.warnedFor = id;
      return null;
    }
    return ch as TextChannel;
  }
}
