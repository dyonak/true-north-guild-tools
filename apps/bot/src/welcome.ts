import { claimWelcome, finishWelcome, finishWelcomeTest, pendingWelcomes, pendingWelcomeTests, renderWelcome, WELCOME_MAX_AGE_MS } from "@tn/core";
import { guildSiteUrl, platformDb } from "@tn/db";
import type { BotContext } from "./context";
import { messageNonce } from "./events";
import { log } from "./log";

/**
 * Sends the applicant welcome DM. Core's syncMember queues it (welcome_state
 * pending) when someone is seen getting the Applicant role; this pass sends
 * whatever is queued, so a welcome queued while the bot was busy or
 * restarting still goes out.
 */
export class WelcomeRunner {
  private current?: Promise<void>;
  private stopped = false;

  constructor(private readonly ctx: BotContext) {}

  tick(): Promise<void> {
    if (this.current || this.stopped) return this.current ?? Promise.resolve();
    this.current = this.sendQueued()
      .catch((err) => log.error(`[${this.ctx.guild.slug}] welcome pass failed`, err))
      .finally(() => (this.current = undefined));
    return this.current;
  }

  /** Stops new passes and waits for a DM that is mid-send, so its state gets saved. */
  async stop() {
    this.stopped = true;
    await this.current;
  }

  private async sendQueued() {
    await this.sendTests();
    const { ctx } = this;
    const queued = await ctx.run((db) => pendingWelcomes(db));
    if (!queued.length) return;
    const settings = ctx.guild.settings;
    let site: string | undefined;
    for (const m of queued) {
      if (this.stopped) return;
      const tooOld = !m.queuedAt || Date.now() - m.queuedAt.getTime() > WELCOME_MAX_AGE_MS;
      if (!settings.welcome.enabled || tooOld) {
        const reason = !settings.welcome.enabled ? "the welcome is turned off in Settings" : "it waited over 2 days: the bot was offline or Discord kept refusing it";
        await ctx.run((db) => finishWelcome(db, m.discordId, m.displayName, "skipped", reason));
        continue;
      }
      if (!(await ctx.run((db) => claimWelcome(db, m.discordId)))) continue;
      let outcome: "sent" | "posted" | "failed" | "retry";
      let reason: string | undefined;
      try {
        // guild_domains is a platform table (no row-level security), so read it on the platform connection.
        site ??= await guildSiteUrl(platformDb(), ctx.guild, ctx.config);
        const content = renderWelcome(settings, { name: m.displayName, guild: ctx.guild.name, site });
        outcome = await this.deliver(m.discordId, content);
      } catch (err) {
        // Anything that goes wrong after the claim puts the welcome back in the queue,
        // so it is tried again (and audited as skipped if it still fails after 2 days).
        reason = (err as Error).message;
        outcome = "retry";
        log.warn(`[${ctx.guild.slug}] welcome to ${m.discordId} failed, will retry: ${reason}`);
      }
      await ctx.run((db) => finishWelcome(db, m.discordId, m.displayName, outcome, reason));
    }
  }

  /** "Send me a test" from Settings: DM the welcome to whoever pressed it. Never posts in the fallback channel. */
  private async sendTests() {
    const { ctx } = this;
    const tests = await ctx.run((db) => pendingWelcomeTests(db));
    for (const t of tests) {
      if (this.stopped) return;
      let outcome: "sent" | "failed" = "sent";
      let reason: string | undefined;
      try {
        const site = await guildSiteUrl(platformDb(), ctx.guild, ctx.config);
        const content = `🧪 **Test of the applicant welcome.** New applicants get this:\n\n${renderWelcome(ctx.guild.settings, { name: t.displayName, guild: ctx.guild.name, site })}`;
        const user = await ctx.client.users.fetch(t.discordId);
        const stamp = t.requestedAt ? Math.floor(t.requestedAt.getTime() / 1000) : 0;
        await user.send({ content: content.slice(0, 2000), allowedMentions: { parse: [] }, nonce: messageNonce("wt", t.discordId, stamp), enforceNonce: true });
        if (!ctx.guild.settings.welcome.enabled) reason = "note: the welcome is turned off, so real applicants won't get it";
      } catch (err) {
        outcome = "failed";
        const code = (err as { code?: number }).code;
        reason = code === 50007 ? "your DMs from server members are closed; a real applicant would get it in the fallback channel if one is set" : (err as Error).message;
        log.warn(`[${ctx.guild.slug}] welcome test to ${t.discordId} failed: ${(err as Error).message}`);
      }
      await ctx.run((db) => finishWelcomeTest(db, t.discordId, t.displayName, outcome, reason));
    }
  }

  /**
   * DMs the welcome. When their DMs are closed it goes to the fallback channel
   * with a ping, if one is set. Throws for errors worth retrying.
   */
  private async deliver(discordId: string, content: string): Promise<"sent" | "posted" | "failed"> {
    const { ctx } = this;
    try {
      const user = await ctx.client.users.fetch(discordId);
      // The nonce lets Discord drop a repeat if the bot restarts mid-send and tries again.
      await user.send({ content, allowedMentions: { parse: [] }, nonce: messageNonce("wl", discordId), enforceNonce: true });
      return "sent";
    } catch (err) {
      // 50007: they don't accept DMs from server members. 10013: unknown user.
      const code = (err as { code?: number }).code;
      if (code === 10013) return "failed";
      if (code !== 50007) throw err;
    }
    const channelId = ctx.guild.settings.channels.welcomeFallback;
    if (!channelId) return "failed";
    const guild = await ctx.discordGuild();
    const channel = await guild.channels.fetch(channelId).catch(() => null);
    if (!channel?.isTextBased()) return "failed";
    await channel.send({
      content: `<@${discordId}> ${content}`.slice(0, 2000),
      allowedMentions: { users: [discordId] },
      nonce: messageNonce("wc", discordId),
      enforceNonce: true,
    });
    return "posted";
  }
}
