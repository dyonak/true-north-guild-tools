import { ActionRowBuilder, ButtonBuilder, ButtonStyle, DiscordAPIError, MessageFlags, type ButtonInteraction, type ModalSubmitInteraction, type StringSelectMenuInteraction } from "discord.js";
import { LOOT_NOTICE_MAX_AGE_MS, lootLine, duplicateLootAlert, earlierSameLoot, lootNoticeDone, pendingLootNotices, featureEnabled, itemCostRequired, MIN_ITEM_COST, requireItemButtons, type Actor, type EventRow } from "@tn/core";
import type { BotContext } from "./context";
import { log } from "./log";

/**
 * The raid panel's Add Item and Delete Item buttons.
 *
 * Items are added and deleted in Discord with /event item add and
 * /event item delete only (Dustin, 2026-12-30): the commands suggest items and
 * character names as you type, which a Discord form can't, and a form could
 * only find the winner by Discord name. The event channel is closed to
 * messages, so the commands are typed in the event's discussion thread.
 *
 * A button press can't move someone into a thread, so each button answers
 * privately with how to type its command, a link to the thread in the text,
 * and an Open Thread link button under it.
 */

/** Custom ids: ev:<action>:<eventId> */
export const ITEM_ID = {
  add: (id: number) => `ev:additem:${id}`,
  remove: (id: number) => `ev:delitem:${id}`,
};

/** The last four are the retired forms' ids: a form or pick list still open from before gets the instructions too. */
export const ITEM_ACTIONS = new Set(["additem", "delitem", "additemform", "delitemform", "itempick", "charpick"]);

const quiet = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] as never[] } } as const;

export interface ItemHelpOptions {
  /** The Discord server, for the thread link. */
  serverId: string;
  /** The person sees DKP, so the cost is mentioned. */
  withCost: boolean;
  /** A cost of at least 1 is needed (DKP is on for Everyone). */
  costRequired: boolean;
}

/** The private answer to an item button: how to type the command, and where. */
export function itemHelp(what: "add" | "delete", ev: Pick<EventRow, "threadId" | "channelId">, o: ItemHelpOptions) {
  const placeId = ev.threadId ?? ev.channelId;
  const place = ev.threadId ? `this raid's thread <#${ev.threadId}>` : ev.channelId ? `the raid's channel <#${ev.channelId}>` : "the raid's channel";
  const lines =
    what === "add"
      ? [
          `**To add an item**, open ${place} and type \`/event item add\`. Discord then asks for:`,
          "• `item`: start typing its name and pick it from the list, or paste its wiki link.",
          "• `character`: the character who won it. Start typing the in-game name and pick it from the list.",
          ...(o.withCost ? [o.costRequired ? `• \`cost\`: the winning bid in DKP, at least ${MIN_ITEM_COST}.` : "• `cost`: the winning bid in DKP. Leave it out if no DKP was spent."] : []),
        ]
      : [
          `**To delete an item**, open ${place} and type \`/event item delete\`.`,
          "• `item`: pick the item and its winner from the list.",
          `You can delete items you added; officers and the event's creator can delete any.${o.withCost ? " Any DKP spent on it goes back to the winner." : ""}`,
        ];
  if (ev.threadId) lines.push("-# The command works in the thread, not in the event channel itself.");
  const components = placeId ? [new ActionRowBuilder<ButtonBuilder>().addComponents(new ButtonBuilder().setURL(`https://discord.com/channels/${o.serverId}/${placeId}`).setLabel(ev.threadId ? "Open Thread" : "Open Channel").setStyle(ButtonStyle.Link))] : [];
  return { content: lines.join("\n"), components };
}

/** Discord's "this can't work" answers for a channel or thread: unknown channel, no access, no permission, archived and locked. */
const NO_POST_CODES = [10003, 50001, 50013, 50083];

/**
 * Announces items added on the site (Dustin, 2026-12-29): the same line the
 * Add Item button posts, in the event's discussion thread, or its channel
 * when the thread can't take it. The rows wait in the database
 * (event_loot.announce), so a restart carries on, and the nonce keeps a retry
 * from posting twice.
 */
export async function announceSiteItems(ctx: BotContext, nonce: (lootId: number) => string, now = Date.now()) {
  const rows = await ctx.run((db) => pendingLootNotices(db));
  if (!rows.length) return;
  const guild = await ctx.discordGuild();
  for (const row of rows) {
    const done = () => ctx.run((db) => lootNoticeDone(db, row.loot.id));
    // Too old to be news (the bot was down a while), or nowhere to say it.
    if (now - row.loot.createdAt.getTime() > LOOT_NOTICE_MAX_AGE_MS || (!row.threadId && !row.channelId)) {
      await done();
      continue;
    }
    const by = row.addedByName ? ` Added on the site by ${row.addedByName}.` : " Added on the site.";
    const again = duplicateLootAlert(row.loot, await ctx.run((db) => earlierSameLoot(db, row.loot)));
    const content = `${lootLine(row.loot, row.title)}${by}${again?.text ?? ""}`.slice(0, 2000);
    let posted = false;
    let retry = false;
    for (const id of [row.threadId, row.channelId]) {
      if (!id || posted) continue;
      try {
        const target = await guild.channels.fetch(id);
        if (!target?.isTextBased() || (target.isThread() && target.locked)) continue;
        await target.send({ content, allowedMentions: { parse: [], users: again?.ping ?? [] }, nonce: nonce(row.loot.id), enforceNonce: true });
        posted = true;
      } catch (err) {
        // Gone or closed to the bot: try the next place. Anything else (Discord unreachable): try again next pass.
        if (err instanceof DiscordAPIError && NO_POST_CODES.includes(Number(err.code))) continue;
        log.error(`item ${row.loot.id} of event ${row.loot.eventId} couldn't be announced`, err);
        retry = true;
        break;
      }
    }
    if (!retry) await done();
  }
}

type ItemInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

/** Answers the item buttons (and anything left open from the retired forms) with the instructions. */
export async function handleItemButtons(ctx: BotContext, actor: Actor, ev: EventRow, interaction: ItemInteraction, action: string) {
  const what = action.startsWith("del") ? "delete" : "add";
  requireItemButtons(ctx.guild, actor, ev, what);
  const help = itemHelp(what, ev, { serverId: ctx.serverId, withCost: featureEnabled(ctx.guild.settings, "dkp", actor.access), costRequired: itemCostRequired(ctx.guild, ev) });
  await interaction.reply({ ...quiet, ...help });
}
