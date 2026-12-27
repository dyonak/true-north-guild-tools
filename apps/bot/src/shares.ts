import { and, asc, inArray, isNull } from "drizzle-orm";
import { DiscordAPIError, PermissionFlagsBits, type GuildTextBasedChannel } from "discord.js";
import { MAX_SHARE_ATTEMPTS, SHARE_MAX_AGE_MS, shareFailed, shareSent } from "@tn/core";
import { discordShares, type Db } from "@tn/db";
import type { BotContext } from "./context";
import { messageNonce } from "./events";
import { log } from "./log";

const POLL_MS = 3_000;
const COLOR = 0x5b9bd5;

/** A share that can't work however often it's tried (as opposed to Discord being briefly unreachable). */
class Refused extends Error {}

/**
 * Posts what members shared from the site (gear sets) to the channel they
 * picked. Rows come from the discord_shares table, so a restart carries on;
 * the nonce keeps a retry after a timeout from posting twice. Before posting,
 * the bot checks that the person who asked can send in that channel
 * themselves, whatever the site offered them.
 */
export function startShareFeed(db: Db, guilds: () => BotContext[]) {
  let current: Promise<void> | null = null;
  let stopped = false;

  const postOne = async (ctx: BotContext, row: typeof discordShares.$inferSelect) => {
    if (Date.now() - row.createdAt.getTime() > SHARE_MAX_AGE_MS) throw new Refused("Waited too long to be posted");
    const channel = await ctx.client.channels.fetch(row.channelId).catch((e) => {
      if (e instanceof DiscordAPIError && [10003, 50001].includes(Number(e.code))) return null;
      throw e;
    });
    if (!channel || !("guildId" in channel) || channel.guildId !== ctx.serverId || !channel.isTextBased() || channel.isThread()) throw new Refused("The channel is gone, or isn't a text channel of this server");
    const target = channel as GuildTextBasedChannel;
    const guild = await ctx.discordGuild();
    const member = await guild.members.fetch(row.requestedBy).catch(() => null);
    if (!member) throw new Refused("The person who shared this isn't in the server");
    if (!target.permissionsFor(member)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages]) || member.isCommunicationDisabled()) {
      throw new Refused("The person who shared this can't send messages in that channel");
    }
    const me = guild.members.me ?? (await guild.members.fetchMe());
    if (!target.permissionsFor(me)?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
      throw new Refused("The bot can't post embeds in that channel");
    }
    const p = row.payload;
    const sent = await target.send({
      embeds: [{ title: p.title, url: p.url, description: p.description, fields: p.fields, color: COLOR, ...(p.footer ? { footer: { text: p.footer } } : {}) }],
      allowedMentions: { parse: [] },
      nonce: messageNonce("sh", row.id),
      enforceNonce: true,
    });
    await shareSent(db, row.id, sent.id);
  };

  const pass = async () => {
    try {
      const active = new Map(guilds().map((c) => [c.guild.id, c]));
      if (!active.size) return;
      const rows = await db
        .select()
        .from(discordShares)
        .where(and(isNull(discordShares.doneAt), inArray(discordShares.guildId, [...active.keys()])))
        .orderBy(asc(discordShares.id))
        .limit(10);
      for (const row of rows) {
        if (stopped) return;
        const ctx = active.get(row.guildId)!;
        try {
          await postOne(ctx, row);
        } catch (err) {
          const final = err instanceof Refused || (err instanceof DiscordAPIError && err.status >= 400 && err.status < 500 && err.status !== 429);
          if (final || row.attempts + 1 >= MAX_SHARE_ATTEMPTS) log.warn(`[${ctx.guild.slug}] Share ${row.id} to channel ${row.channelId} was not posted: ${(err as Error).message}`);
          await shareFailed(db, row.id, (err as Error).message, final);
        }
      }
    } catch (err) {
      log.error("Share feed tick failed", err);
    }
  };
  const tick = () => {
    if (current || stopped) return;
    current = pass().finally(() => {
      current = null;
    });
  };
  const timer = setInterval(tick, POLL_MS);
  tick();
  return {
    /** Stop polling and let a post in progress be recorded. */
    async stop() {
      stopped = true;
      clearInterval(timer);
      await current;
    },
  };
}
