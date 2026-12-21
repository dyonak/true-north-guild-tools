import { claimWelcome, finishWelcome, pendingWelcomes, renderWelcome, WELCOME_MAX_AGE_MS } from "@tn/core";
import { guildSiteUrl } from "@tn/db";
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
    const { ctx } = this;
    const queued = await ctx.run((db) => pendingWelcomes(db));
    if (!queued.length) return;
    const settings = ctx.guild.settings;
    let site: string | undefined;
    for (const m of queued) {
      if (this.stopped) return;
      const stale = !m.queuedAt || Date.now() - m.queuedAt.getTime() > WELCOME_MAX_AGE_MS;
      if (!settings.welcome.enabled || stale) {
        await ctx.run((db) => finishWelcome(db, m.discordId, m.displayName, "skipped"));
        continue;
      }
      if (!(await ctx.run((db) => claimWelcome(db, m.discordId)))) continue;
      site ??= await ctx.run((db) => guildSiteUrl(db, ctx.guild, ctx.config));
      const content = renderWelcome(settings, { name: m.displayName, guild: ctx.guild.name, site });
      let outcome: "sent" | "failed" | "retry";
      try {
        const user = await ctx.client.users.fetch(m.discordId);
        // The nonce lets Discord drop a repeat if the bot restarts mid-send and tries again.
        await user.send({ content, allowedMentions: { parse: [] }, nonce: messageNonce("wl", m.discordId), enforceNonce: true });
        outcome = "sent";
      } catch (err) {
        // 50007: they don't accept DMs from the server. 10013: unknown user. Retrying won't help either.
        const code = (err as { code?: number }).code;
        outcome = code === 50007 || code === 10013 ? "failed" : "retry";
        if (outcome === "retry") log.warn(`[${ctx.guild.slug}] welcome DM to ${m.discordId} failed, will retry: ${(err as Error).message}`);
      }
      await ctx.run((db) => finishWelcome(db, m.discordId, m.displayName, outcome));
    }
  }
}
