import { randomBytes } from "node:crypto";
import {
  ActionRowBuilder,
  DiscordAPIError,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
  type ButtonInteraction,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import { eventMobLoot, LOOT_NOTICE_MAX_AGE_MS, lootLine, lootNoticeDone, pendingLootNotices, featureEnabled, itemCostRequired, MIN_ITEM_COST, findItem, listEventLoot, lootDeleteOptions, matchLootItem, MAX_AMOUNT, removeEventLoot, requireItemButtons, UserError, winnerCharacters, type Actor, type EventRow } from "@tn/core";
import type { BotContext } from "./context";
import { recordEventItem } from "./commands/item";
import { log } from "./log";

/**
 * The raid panel's Add Item and Delete Item buttons (Dustin, 2026-12-27).
 *
 * Each opens a Discord form, so they work in a channel where people can't send
 * messages or use slash commands. Discord forms can't suggest text as you type
 * the way /event item add does, so the Add Item form gets as close as it can:
 * a pick list of what the event's mob drops, a member search for the winner,
 * and, for a typed name that isn't exact, a list of the closest items to pick
 * from before anything is recorded.
 *
 * What a button did is announced in the event's discussion thread, not the
 * event channel (Dustin, 2026-12-29).
 */

/** Custom ids: ev:<action>:<eventId>[:<token>] */
export const ITEM_ID = {
  add: (id: number) => `ev:additem:${id}`,
  remove: (id: number) => `ev:delitem:${id}`,
  addForm: (id: number) => `ev:additemform:${id}`,
  removeForm: (id: number) => `ev:delitemform:${id}`,
  pickItem: (id: number, token: string) => `ev:itempick:${id}:${token}`,
  pickCharacter: (id: number, token: string) => `ev:charpick:${id}:${token}`,
};

export const ITEM_ACTIONS = new Set(["additem", "delitem", "additemform", "delitemform", "itempick", "charpick"]);

const F = { known: "known", item: "item", winner: "winner", cost: "cost", loot: "loot" };

/** The "keep what I typed" choice under the close matches. */
const AS_TYPED = "~typed~";

/** An Add Item form that still needs a pick (which item, which character) before it's recorded. */
interface Pending {
  eventId: number;
  userId: string;
  /** The item as it will be recorded, once known. */
  item: string | null;
  typed: string;
  matches: string[];
  winnerId: string;
  character: string | null;
  characters: { name: string; detail: string }[];
  cost: number | null;
  at: number;
}

/** How long a half-finished form waits for its picks. Kept in memory: after a restart the person presses Add Item again. */
const PENDING_MS = 15 * 60_000;
const pending = new Map<string, Pending>();

function remember(p: Pending) {
  const now = Date.now();
  for (const [k, v] of pending) if (now - v.at > PENDING_MS) pending.delete(k);
  const token = randomBytes(8).toString("hex");
  pending.set(token, p);
  return token;
}

const quiet = { flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] as never[] } } as const;

/** "25" → 25; empty → null. */
export function parseCost(raw: string, required = false): number | null {
  const text = raw.trim().replace(/\s*dkp$/i, "");
  if (!text && !required) return null;
  const min = required ? MIN_ITEM_COST : 0;
  if (!/^\d+$/.test(text) || Number(text) < min || Number(text) > MAX_AMOUNT) throw new UserError(`The DKP must be a whole number from ${min} to ${MAX_AMOUNT}${required ? "" : ", or left empty"}.`);
  return Number(text);
}

/** `own` = opened from the attendance overview DM: the item is one the person won themselves, so there is no winner to pick. */
export function addItemForm(eventId: number, mobLoot: Awaited<ReturnType<typeof eventMobLoot>>, withCost: boolean, costRequired = false, own = false) {
  const title = own ? "Add Missed Item" : "Add Item";
  const modal = new ModalBuilder().setCustomId(ITEM_ID.addForm(eventId)).setTitle(title);
  if (mobLoot) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel(`Dropped by ${mobLoot.mobName}`.slice(0, 45))
        .setDescription("Pick the item here, or type it below.")
        .setStringSelectMenuComponent(
          new StringSelectMenuBuilder()
            .setCustomId(F.known)
            .setPlaceholder("Pick an item")
            .setRequired(false)
            .addOptions(mobLoot.items.map((i) => ({ label: i.name, value: i.name }))),
        ),
    );
  }
  modal.addLabelComponents(
    new LabelBuilder()
      .setLabel(mobLoot ? "Or another item" : "Item")
      .setDescription("The start of its name is enough: you'll get the closest matches to pick from. A wiki link works too.")
      .setTextInputComponent(new TextInputBuilder().setCustomId(F.item).setStyle(TextInputStyle.Short).setMaxLength(300).setRequired(!mobLoot).setPlaceholder("Robe of Shifting Sand")),
  );
  if (!own) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel("Winner")
        .setDescription("Start typing a name to search. The character they signed up with is used.")
        .setUserSelectMenuComponent(new UserSelectMenuBuilder().setCustomId(F.winner).setPlaceholder("Who won it").setMinValues(1).setMaxValues(1)),
    );
  }
  if (withCost) {
    modal.addLabelComponents(
      new LabelBuilder()
        .setLabel("DKP")
        .setDescription(costRequired ? `The winning bid, at least ${MIN_ITEM_COST}.` : "The winning bid. Leave empty if no DKP was spent.")
        .setTextInputComponent(new TextInputBuilder().setCustomId(F.cost).setStyle(TextInputStyle.Short).setMinLength(costRequired ? 1 : 0).setMaxLength(6).setRequired(costRequired).setPlaceholder("25")),
    );
  }
  return modal;
}

export function deleteItemForm(eventId: number, options: { label: string; value: string }[]) {
  return new ModalBuilder()
    .setCustomId(ITEM_ID.removeForm(eventId))
    .setTitle("Delete Item")
    .addLabelComponents(
      new LabelBuilder()
        .setLabel("Item to delete")
        .setDescription("Any DKP spent on it goes back to the winner.")
        .setStringSelectMenuComponent(new StringSelectMenuBuilder().setCustomId(F.loot).setPlaceholder("Pick an item").setMinValues(1).setMaxValues(1).addOptions(options)),
    );
}

/** The private message asking for whatever the form left open. */
function pickMessage(token: string, p: Pending) {
  const rows: ActionRowBuilder<StringSelectMenuBuilder>[] = [];
  const lines: string[] = [];
  if (p.item === null) {
    lines.push(`**${p.typed}** isn't an exact item name. Pick the item you meant.`);
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(ITEM_ID.pickItem(p.eventId, token))
          .setPlaceholder("Pick the item")
          .addOptions([...p.matches.map((m) => ({ label: m, value: m })), { label: `Keep as typed: ${p.typed}`.slice(0, 100), value: AS_TYPED, description: "For an item that isn't on the item list yet" }]),
      ),
    );
  } else lines.push(`Item: **${p.item}**`);
  if (p.character === null) {
    lines.push(`<@${p.winnerId}> has several characters and didn't sign up with one. Pick the character who won it.`);
    rows.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(ITEM_ID.pickCharacter(p.eventId, token))
          .setPlaceholder("Pick the character")
          .addOptions(p.characters.map((c) => ({ label: c.name, description: c.detail.slice(0, 100), value: c.name }))),
      ),
    );
  } else lines.push(`Winner: **${p.character}**`);
  return { content: `${lines.join("\n")}\n-# Nothing is recorded until you finish picking.`, components: rows };
}

/** Posts in the event's discussion thread. False when there is no thread or the bot can't post there. */
async function postInThread(ctx: BotContext, ev: Pick<EventRow, "id" | "threadId">, content: string) {
  if (!ev.threadId) return false;
  try {
    const guild = await ctx.discordGuild();
    const thread = await guild.channels.fetch(ev.threadId);
    if (!thread?.isThread() || thread.locked) return false;
    await thread.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    log.error(`item message for event ${ev.id} couldn't be posted in its thread`, err);
    return false;
  }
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
    const content = `${lootLine(row.loot, row.title)}${by}`.slice(0, 2000);
    let posted = false;
    let retry = false;
    for (const id of [row.threadId, row.channelId]) {
      if (!id || posted) continue;
      try {
        const target = await guild.channels.fetch(id);
        if (!target?.isTextBased() || (target.isThread() && target.locked)) continue;
        await target.send({ content, allowedMentions: { parse: [] }, nonce: nonce(row.loot.id), enforceNonce: true });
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

/**
 * Says what an item button did. The public message goes to the event's
 * discussion thread, so the event channel stays clear (Dustin, 2026-12-29),
 * and the person who pressed the button gets a private note pointing there.
 * With no thread to post in, it's posted in the channel as before.
 */
export async function deliver(ctx: BotContext, ev: Pick<EventRow, "id" | "threadId">, interaction: ModalSubmitInteraction | StringSelectMenuInteraction, content: string) {
  const posted = interaction.channelId !== ev.threadId && (await postInThread(ctx, ev, content));
  const note = posted ? `Posted in <#${ev.threadId}>: ${content}`.slice(0, 2000) : "Done.";
  const none = { parse: [] as never[] };
  // A pick list's own private message is rewritten; a form gets a new private reply.
  if (interaction.isStringSelectMenu() || interaction.deferred) {
    await interaction.editReply({ content: note, components: [], allowedMentions: none });
    if (!posted) await interaction.followUp({ content, allowedMentions: none });
  } else if (posted) await interaction.reply({ ...quiet, content: note });
  else await interaction.reply({ content, allowedMentions: none });
}

type ItemInteraction = ButtonInteraction | StringSelectMenuInteraction | ModalSubmitInteraction;

/** Handles the item buttons, their forms and their follow-up picks. `redraw` refreshes the panel. */
export async function handleItemForms(ctx: BotContext, actor: Actor, ev: EventRow, interaction: ItemInteraction, action: string, token: string | undefined, redraw: () => Promise<void>) {
  const withCost = featureEnabled(ctx.guild.settings, "dkp", actor.access);
  const costRequired = itemCostRequired(ctx.guild, ev);

  if (interaction.isButton() && action === "additem") {
    requireItemButtons(ctx.guild, actor, ev, "add");
    const mobLoot = await ctx.run((db) => eventMobLoot(db, ev));
    // In a DM (the attendance overview) there is nobody else to pick: the item is the presser's own.
    await interaction.showModal(addItemForm(ev.id, mobLoot, withCost, costRequired, !interaction.inGuild()));
    return;
  }

  if (interaction.isButton() && action === "delitem") {
    requireItemButtons(ctx.guild, actor, ev, "delete");
    const loot = await ctx.run((db) => listEventLoot(db, ev.id));
    if (!loot.length) throw new UserError("No items have been added to this event yet.");
    const options = lootDeleteOptions(loot, actor.access, actor.discordId, ev, withCost);
    if (!options.length) throw new UserError("You can only delete items you added. Ask an officer or the event's creator to delete any other.");
    await interaction.showModal(deleteItemForm(ev.id, options));
    return;
  }

  if (interaction.isModalSubmit() && action === "delitemform") {
    const id = Number(interaction.fields.getStringSelectValues(F.loot)[0]);
    const r = await ctx.run((db) => removeEventLoot(db, actor, ctx.guild, id));
    await deliver(ctx, ev, interaction, `🗑️ ${actor.name} deleted **${r.loot.name}**${r.loot.characterName ? ` → **${r.loot.characterName}**` : ""}${r.loot.cost ? ` (${r.loot.cost} DKP, given back)` : ""} from ${ev.title}'s items.`);
    return redraw();
  }

  if (interaction.isModalSubmit() && action === "additemform") {
    requireItemButtons(ctx.guild, actor, ev, "add");
    const fields = interaction.fields;
    const has = (id: string) => fields.fields.has(id);
    const typed = has(F.item) ? fields.getTextInputValue(F.item).trim() : "";
    const known = has(F.known) ? (fields.getStringSelectValues(F.known)[0] ?? "") : "";
    if (!typed && !known) throw new UserError("Pick an item from the list or type its name.");
    const winnerId = has(F.winner) ? fields.getSelectedUsers(F.winner, true).first()?.id : interaction.user.id;
    if (!winnerId) throw new UserError("Pick who won the item.");
    const cost = has(F.cost) ? parseCost(fields.getTextInputValue(F.cost), costRequired) : null;

    const p: Pending = { eventId: ev.id, userId: interaction.user.id, item: null, typed, matches: [], winnerId, character: null, characters: [], cost, at: Date.now() };
    if (typed) {
      const m = await ctx.run((db) => matchLootItem(db, typed));
      if ("exact" in m) p.item = m.exact;
      else if (!m.matches.length) p.item = m.typed;
      else Object.assign(p, { typed: m.typed, matches: m.matches });
    } else {
      // From the mob's drop list: use its wiki link when the item list doesn't have it yet, so it's added with its stats.
      const url = (await ctx.run((db) => eventMobLoot(db, ev)))?.items.find((i) => i.name === known)?.url;
      p.item = url && !(await ctx.run((db) => findItem(db, known))) ? url : known;
    }
    const w = await ctx.run((db) => winnerCharacters(db, ev.id, winnerId));
    if ("character" in w) p.character = w.character;
    else p.characters = w.choices;

    if (p.item !== null && p.character !== null) {
      const content = await recordEventItem(ctx, actor, ev, p.item, p.character, p.cost, () => interaction.deferReply(quiet).then(() => undefined));
      await deliver(ctx, ev, interaction, content);
      return redraw();
    }
    await interaction.reply({ ...quiet, ...pickMessage(remember(p), p) });
    return;
  }

  if (interaction.isStringSelectMenu() && (action === "itempick" || action === "charpick")) {
    const p = token ? pending.get(token) : undefined;
    if (!p || p.eventId !== ev.id || p.userId !== interaction.user.id || Date.now() - p.at > PENDING_MS) {
      await interaction.update({ content: "That form timed out. Press **Add Item** again.", components: [] });
      return;
    }
    const value = interaction.values[0]!;
    if (action === "itempick") p.item = value === AS_TYPED ? p.typed : value;
    else p.character = value;
    if (p.item === null || p.character === null) {
      await interaction.update({ ...pickMessage(token!, p), allowedMentions: { parse: [] } });
      return;
    }
    pending.delete(token!);
    await interaction.deferUpdate();
    try {
      const content = await recordEventItem(ctx, actor, ev, p.item, p.character, p.cost);
      await deliver(ctx, ev, interaction, content);
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      await interaction.editReply({ content: err.message, components: [] });
      return;
    }
    return redraw();
  }
}
