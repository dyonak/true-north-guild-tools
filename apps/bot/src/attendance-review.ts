import { ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError } from "discord.js";
import { attendanceReview, claimReviewDms, finishedReviewBatches, finishReviewDm, getEvent, reportReviewBatch, REVIEW_RESPONSIBILITY, reviewMessage, sendsAttendanceReviews, type AttendanceReview, type ReviewOutcome } from "@tn/core";
import { guildSiteUrl, platformDb } from "@tn/db";
import type { BotContext } from "./context";
import { attendanceButtonId, messageNonce } from "./events";
import { ITEM_ID } from "./event-items";
import { log } from "./log";

/**
 * Sends the attendance overview DMs (Dustin, 2026-12-29): when the officer
 * close warning goes out, everyone on the raid's attendance gets their checks,
 * what each is worth, their items, and buttons to fix either right in the DM.
 *
 * The close warning queues them in the database; this sends a few each pass,
 * so a big raid doesn't burst a hundred DMs at Discord and a restart carries
 * on where it stopped. The overview is built when it is sent, so it shows the
 * attendance as it stands then.
 */

/** DMs per pass (a pass runs about every 30 seconds). */
const PER_PASS = 10;

/** Discord's "can't post there" answers: unknown channel, no access, no permission. */
const NO_POST_CODES = [10003, 50001, 50013];

/** The overview's buttons. They carry the same ids as the raid panel's, and work the same from the DM. */
export function reviewButtons(r: Pick<AttendanceReview, "eventId" | "itemsOpen">, eventUrl?: string | null) {
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setCustomId(attendanceButtonId(r.eventId)).setLabel("Fix My Attendance").setStyle(ButtonStyle.Primary));
  if (r.itemsOpen) row.addComponents(new ButtonBuilder().setCustomId(ITEM_ID.add(r.eventId)).setLabel("Add Missed Item").setStyle(ButtonStyle.Success));
  if (eventUrl) row.addComponents(new ButtonBuilder().setURL(eventUrl).setLabel("Event page").setStyle(ButtonStyle.Link));
  return [row];
}

export async function sendAttendanceReviews(ctx: BotContext, stopping: () => boolean = () => false) {
  const queued = await ctx.run((db) => claimReviewDms(db, PER_PASS));
  let site: string | undefined;
  for (const row of queued) {
    // Left "sending": taken again after a few minutes, and the nonce keeps Discord from delivering it twice.
    if (stopping()) return;
    let outcome: ReviewOutcome = "retry";
    try {
      const ev = await ctx.run((db) => getEvent(db, row.eventId));
      // Nothing to check any more: the event is over or gone, or DKP was turned back down.
      const review = ev && (ev.status === "live" || ev.status === "closed") && sendsAttendanceReviews(ctx.guild, ev) ? await ctx.run((db) => attendanceReview(db, ctx.guild.settings, ev, row.memberId)) : null;
      if (!review) outcome = "skipped";
      else {
        // guild_domains is a platform table (no row-level security), so read it on the platform connection.
        site ??= (await guildSiteUrl(platformDb(), ctx.guild, ctx.config)).replace(/\/$/, "");
        const eventUrl = `${site}/schedule/${row.eventId}`;
        const user = await ctx.client.users.fetch(row.memberId);
        await user.send({
          content: reviewMessage(review, { guildName: ctx.guild.name, eventUrl }),
          components: reviewButtons(review, eventUrl),
          allowedMentions: { parse: [] },
          nonce: messageNonce("rv", row.eventId, row.memberId),
          enforceNonce: true,
        });
        outcome = "sent";
      }
    } catch (err) {
      // 50007: they don't take DMs from server members. 10013: unknown user. Anything else is tried again next pass.
      const code = (err as { code?: number }).code;
      if (code === 50007) outcome = "closed";
      else if (code === 10013) outcome = "failed";
      else log.warn(`[${ctx.guild.slug}] attendance overview for event ${row.eventId} to ${row.memberId} failed, will retry: ${(err as Error).message}`);
    }
    await ctx.run((db) => finishReviewDm(db, row.eventId, row.memberId, outcome));
  }

  // Events whose overviews are all out: point the people with closed DMs at the panel, and write the one audit entry.
  for (const batch of await ctx.run((db) => finishedReviewBatches(db))) {
    if (stopping()) return;
    const ev = await ctx.run((db) => getEvent(db, batch.eventId));
    if (!ev) continue;
    if (batch.closed.length && ev.channelId && (ev.status === "live" || ev.status === "closed")) {
      try {
        const guild = await ctx.discordGuild();
        const channel = await guild.channels.fetch(ev.channelId);
        if (channel?.isTextBased()) {
          for (let i = 0; i < batch.closed.length; i += 40) {
            const ids = batch.closed.slice(i, i + 40);
            await channel.send({
              content: `📋 ${ids.map((id) => `<@${id}>`).join(" ")} your attendance overview for **${ev.title}** couldn't be sent because your DMs are closed. Check your attendance with **My attendance** in the panel above, and the items listed there, before the raid closes.\n${REVIEW_RESPONSIBILITY}`,
              allowedMentions: { users: ids },
              nonce: messageNonce("rc", ev.id, i),
              enforceNonce: true,
            });
          }
        }
      } catch (err) {
        // The channel is gone or closed to the bot: nothing more to do. Anything else: try again next pass.
        if (!(err instanceof DiscordAPIError && NO_POST_CODES.includes(Number(err.code)))) {
          log.warn(`[${ctx.guild.slug}] event ${ev.id}: couldn't ping people with closed DMs about their attendance overview: ${(err as Error).message}`);
          continue;
        }
      }
    }
    await ctx.run((db) => reportReviewBatch(db, ev, batch));
  }
}
