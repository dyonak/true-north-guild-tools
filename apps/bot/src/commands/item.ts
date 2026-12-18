import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { addEventLoot, eventForChannel, itemByUrl, listEventLoot, pastedWikiLink, readWikiItem, removeEventLoot, suggestItems, suggestRosterCharacters, UserError, type WikiLookup } from "@tn/core";
import type { BotContext } from "../context";

export const itemCommand = new SlashCommandBuilder()
  .setName("item")
  .setDescription("Record items that dropped at an event (use it in the event's channel)")
  .addSubcommand((s) =>
    s
      .setName("add")
      .setDescription("Record an item that dropped at this event")
      .addStringOption((o) => o.setName("item").setDescription("Item name or wiki link").setRequired(true).setAutocomplete(true).setMaxLength(300))
      .addStringOption((o) => o.setName("character").setDescription("The character who won it").setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("remove")
      .setDescription("Take back an item recorded at this event by mistake")
      .addStringOption((o) => o.setName("entry").setDescription("The item to remove").setRequired(true).setAutocomplete(true)),
  );

async function eventHere(ctx: BotContext, channelId: string) {
  const ev = await ctx.run((db) => eventForChannel(db, channelId));
  if (!ev) throw new UserError("Use /item in the event's channel or its discussion thread.");
  return ev;
}

export async function handleItem(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: (eventId: number) => Promise<void>) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const ev = await eventHere(ctx, interaction.channelId);
  const sub = interaction.options.getSubcommand();
  if (sub === "add") {
    const raw = interaction.options.getString("item", true);
    const character = interaction.options.getString("character", true);
    // A new wiki link: read the page (name and stats) before touching the database.
    const link = pastedWikiLink(raw);
    let wiki: WikiLookup | undefined;
    if (link && !(await ctx.run((db) => itemByUrl(db, link)))) {
      await interaction.deferReply();
      wiki = await readWikiItem(link);
    }
    const r = await ctx.run((db) => addEventLoot(db, actor, ctx.guild, ev.id, raw, character, wiki));
    const name = r.loot.url ? `[${r.loot.name}](<${r.loot.url}>)` : `**${r.loot.name}**`;
    const note = r.added ? (wiki?.error ? ` Added to the item list, but its stats couldn't be read: ${wiki.error}` : " Added to the item list.") : r.known ? "" : " (Not in the item list; kept as typed.)";
    const tod = r.todSet ? ` ☠️ Time of death set to <t:${Math.floor(r.todSet.getTime() / 1000)}:t> from this first item (fix it with \`/tod\` if needed).` : "";
    const content = `💰 ${name} went to **${r.loot.characterName}** <@${r.loot.memberId}> at ${ev.title}.${note}${tod}`;
    if (interaction.deferred) await interaction.editReply({ content, allowedMentions: { parse: [] } });
    else await interaction.reply({ content, allowedMentions: { parse: [] } });
  } else {
    const id = Number(interaction.options.getString("entry", true));
    if (!Number.isInteger(id)) throw new UserError("Pick the item from the list.");
    const r = await ctx.run((db) => removeEventLoot(db, actor, ctx.guild, id));
    if (r.event.id !== ev.id) throw new UserError("That item belongs to another event.");
    await interaction.reply({ content: `Removed **${r.loot.name}** from ${ev.title}'s items.`, allowedMentions: { parse: [] } });
  }
  await onChange?.(ev.id);
}

export async function autocompleteItem(ctx: BotContext, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  const text = String(focused.value);
  if (focused.name === "entry") {
    const ev = interaction.channelId ? await ctx.run((db) => eventForChannel(db, interaction.channelId!)) : undefined;
    if (!ev) return interaction.respond([]);
    const loot = await ctx.run((db) => listEventLoot(db, ev.id));
    const q = text.toLowerCase();
    return interaction.respond(
      loot
        .filter((l) => l.name.toLowerCase().includes(q))
        .slice(-25)
        .map((l) => ({ name: `${l.name}${l.characterName ? ` → ${l.characterName}` : ""} (#${l.id})`.slice(0, 100), value: String(l.id) })),
    );
  }
  if (focused.name === "character") {
    const rows = await ctx.run((db) => suggestRosterCharacters(db, text));
    return interaction.respond(rows.map((r) => ({ name: `${r.name} (${r.memberName})`.slice(0, 100), value: r.name })));
  }
  const rows = await ctx.run((db) => suggestItems(db, text));
  const out = rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) }));
  // Let a typed name or pasted link through even when the list has no match.
  if (text.trim() && !out.some((o) => o.value.toLowerCase() === text.trim().toLowerCase())) out.unshift({ name: text.trim().slice(0, 100), value: text.trim().slice(0, 100) });
  return interaction.respond(out.slice(0, 25));
}
