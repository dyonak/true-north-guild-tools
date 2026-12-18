import { EmbedBuilder, MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { addEventLoot, eventForChannel, findItem, itemByUrl, listEventLoot, pastedWikiLink, readWikiItem, removeEventLoot, suggestItems, suggestRosterCharacters, UserError, type WikiLookup } from "@tn/core";
import type { BotContext } from "../context";

export const itemCommand = new SlashCommandBuilder()
  .setName("item")
  .setDescription("Look up items, and record drops in an event's discussion thread")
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
  )
  .addSubcommand((s) =>
    s
      .setName("search")
      .setDescription("Show an item's details and stats")
      .addStringOption((o) => o.setName("item").setDescription("Item name").setRequired(true).setAutocomplete(true)),
  );

/** A clean card for one item: slot, flags, stats, who can use it, where it drops. */
export function itemEmbed(item: NonNullable<Awaited<ReturnType<typeof findItem>>>) {
  const embed = new EmbedBuilder().setTitle(item.name.slice(0, 256)).setColor(0xd4a72c);
  if (item.wikiUrl) embed.setURL(item.wikiUrl);
  if (item.imageUrl) embed.setThumbnail(item.imageUrl);
  const top = [item.slot ? `**Slot:** ${item.slot}` : null, item.flags?.length ? `**Flags:** ${item.flags.join(", ")}` : null].filter(Boolean);
  if (top.length) embed.setDescription(top.join("\n"));
  for (const st of item.stats.slice(0, 18)) embed.addFields({ name: st.label.slice(0, 256) || "\u200b", value: st.value.slice(0, 1024) || "—", inline: true });
  if (item.usableClasses?.length) embed.addFields({ name: "Usable by", value: item.usableClasses.join(", ").slice(0, 1024) });
  if (item.dropSources?.length) embed.addFields({ name: "Drops from", value: item.dropSources.join(", ").slice(0, 1024) });
  if (!item.stats.length && !item.slot) embed.setFooter({ text: item.statsError ? `Stats couldn't be read: ${item.statsError}`.slice(0, 2048) : "No stats read from the wiki yet." });
  return embed;
}

async function eventHere(ctx: BotContext, channelId: string) {
  const ev = await ctx.run((db) => eventForChannel(db, channelId));
  if (!ev) throw new UserError("Items can only be added or removed in an event's channel or its discussion thread.");
  return ev;
}

export async function handleItem(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: (eventId: number) => Promise<void>) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const sub = interaction.options.getSubcommand();
  if (sub === "search") {
    if (!actor.access?.isGuildMember) throw new UserError("/item search is for guild applicants and members.");
    const name = interaction.options.getString("item", true);
    const item = await ctx.run((db) => findItem(db, name));
    if (!item) throw new UserError(`"${name}" isn't on the item list yet. Items are added from mob loot and from /item add.`);
    await interaction.reply({ embeds: [itemEmbed(item)], allowedMentions: { parse: [] } });
    return;
  }
  const ev = await eventHere(ctx, interaction.channelId);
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
  if (interaction.options.getSubcommand() === "search") return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
  const out = rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) }));
  // Let a typed name or pasted link through even when the list has no match.
  if (text.trim() && !out.some((o) => o.value.toLowerCase() === text.trim().toLowerCase())) out.unshift({ name: text.trim().slice(0, 100), value: text.trim().slice(0, 100) });
  return interaction.respond(out.slice(0, 25));
}
