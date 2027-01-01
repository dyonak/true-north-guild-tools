import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import { addEventLoot, eventForChannel, findItem, formatDrop, gameLink, getItem, itemByUrl, itemDrops, itemSiteLinks, type Actor, type ItemDrop, listEventLoot, lootLine, duplicateLootAlert, earlierSameLoot, pastedWikiLink, readWikiItem, removeEventLoot, suggestItems, suggestRosterCharacters, UserError, type WikiLookup } from "@tn/core";
import type { BotContext } from "../context";
import { PUBLIC_OPTION, PUBLIC_OPTION_TEXT } from "./who";

export const itemCommand = new SlashCommandBuilder()
  .setName("item")
  .setDescription("Look up an item's details (record drops with /event item add)")
  .addSubcommand((s) =>
    s
      .setName("search")
      .setDescription("Show an item's details and stats")
      .addStringOption((o) => o.setName("item").setDescription("Item name").setRequired(true).setAutocomplete(true))
      .addBooleanOption((o) => o.setName(PUBLIC_OPTION).setDescription(PUBLIC_OPTION_TEXT)),
  );

/** Most droppers listed on the card; the rest are counted. */
const MAX_DROPS_SHOWN = 15;

/** The "Drops from" lines: "Thrallmaster Zladen (Fallen Pass)", raid mobs first. */
export function dropsText(drops: Pick<ItemDrop, "name" | "zone">[]) {
  const lines: string[] = [];
  let used = 0;
  for (const d of drops.slice(0, MAX_DROPS_SHOWN)) {
    const line = formatDrop(d);
    if (used + line.length + 1 > 1000) break;
    lines.push(line);
    used += line.length + 1;
  }
  const more = drops.length - lines.length;
  return lines.join("\n") + (more > 0 ? `\n…and ${more} more` : "");
}

/** A clean card for one item: slot, flags, stats, who can use it, where it drops. */
export function itemEmbed(item: NonNullable<Awaited<ReturnType<typeof findItem>>>, drops?: Pick<ItemDrop, "name" | "zone">[]) {
  const embed = new EmbedBuilder().setTitle(item.name.slice(0, 256)).setColor(0xd4a72c);
  if (item.imageUrl) embed.setThumbnail(item.imageUrl);
  const top = [item.slot ? `**Slot:** ${item.slot}` : null, item.flags?.length ? `**Flags:** ${item.flags.join(", ")}` : null].filter(Boolean);
  if (top.length) embed.setDescription(top.join("\n"));
  for (const st of item.stats.slice(0, 18)) embed.addFields({ name: st.label.slice(0, 256) || "\u200b", value: st.value.slice(0, 1024) || "—", inline: true });
  if (item.usableClasses?.length) embed.addFields({ name: "Usable by", value: item.usableClasses.join(", ").slice(0, 1024) });
  const dropList = drops ?? (item.dropSources ?? []).map((name) => ({ name, zone: null }));
  if (dropList.length) embed.addFields({ name: "Drops From:", value: dropsText(dropList) });
  // The chat link, ready to copy and paste in game.
  if (item.gameLinkId) embed.addFields({ name: "Game Link", value: `\`\`\`\n${gameLink(item.name, item.gameLinkId)}\n\`\`\``.slice(0, 1024) });
  embed.addFields({ name: "Links", value: itemSiteLinks(item).map((l) => `[${l.label}](${l.url})`).join(" · ") });
  if (!item.stats.length && !item.slot) embed.setFooter({ text: item.statsError ? `Stats couldn't be read: ${item.statsError}`.slice(0, 2048) : "No stats read from the wiki yet." });
  return embed;
}

/** The old Create Game Link button's id prefix (cards now show the link in a code block); still answered on cards posted before. */
export const ITEM_LINK_PREFIX = "item:link:";

/** Create Game Link: replies with the item's chat link, ready to copy (Discord can't write to the clipboard). */
export async function handleItemButton(ctx: BotContext, interaction: ButtonInteraction) {
  const id = Number(interaction.customId.slice(ITEM_LINK_PREFIX.length));
  const item = await ctx.run((db) => getItem(db, id));
  if (!item?.gameLinkId) throw new UserError("That item has no in-game link.");
  // Under a card only you can see, the link is only for you too; under a public card it's posted in the channel.
  const privateCard = interaction.message.flags.has(MessageFlags.Ephemeral);
  await interaction.reply({
    ...(privateCard ? { flags: MessageFlags.Ephemeral } : {}),
    content: `Game link for **${item.name}** (copy it and paste it into game chat):\n\`\`\`\n${gameLink(item.name, item.gameLinkId)}\n\`\`\``,
    allowedMentions: { parse: [] },
  });
}

async function eventHere(ctx: BotContext, channelId: string) {
  const ev = await ctx.run((db) => eventForChannel(db, channelId));
  if (!ev) throw new UserError("Items can only be added or deleted in an event's channel or its discussion thread.");
  return ev;
}

/** Shown in the delete list, and as the reply, when an event has no items yet. */
export const NO_EVENT_ITEMS = "No items have been added to this event yet.";
const NO_ITEMS_VALUE = "none";

/** /item search: works anywhere. */
export async function handleItem(ctx: BotContext, interaction: ChatInputCommandInteraction, dmActor?: Actor) {
  const actor = dmActor ?? ctx.actorFor(interaction.member as GuildMember);
  if (!actor.access?.isGuildMember) throw new UserError("/item search is for guild applicants and members.");
  const name = interaction.options.getString("item", true);
  const item = await ctx.run((db) => findItem(db, name));
  if (!item) throw new UserError(`"${name}" isn't on the item list yet. Items are added from mob loot and from /event item add.`);
  const drops = await ctx.run((db) => itemDrops(db, item));
  const isPublic = interaction.options.getBoolean(PUBLIC_OPTION) ?? false;
  await interaction.reply({
    embeds: [itemEmbed(item, drops)],
    ...(isPublic ? {} : { flags: MessageFlags.Ephemeral }),
    allowedMentions: { parse: [] },
  });
}

/**
 * Records an item at an event and returns the public message about it. Used by
 * /event item add. `beforeWikiRead` runs
 * first when a new wiki link has to be read, which can take a while.
 */
export async function recordEventItem(ctx: BotContext, actor: Actor, ev: { id: number; title: string }, raw: string, character: string, cost: number | null, beforeWikiRead?: () => Promise<void>) {
  // A new wiki link: read the page (name and stats) before touching the database.
  const link = pastedWikiLink(raw);
  let wiki: WikiLookup | undefined;
  if (link && !(await ctx.run((db) => itemByUrl(db, link)))) {
    await beforeWikiRead?.();
    wiki = await readWikiItem(link);
  }
  const r = await ctx.run((db) => addEventLoot(db, actor, ctx.guild, ev.id, raw, character, wiki, cost));
  const note = r.added ? (wiki?.error ? ` Added to the item list, but its stats couldn't be read: ${wiki.error}` : " Added to the item list.") : r.known ? "" : " (Not in the item list; kept as typed.)";
  const tod = r.todSet ? ` ☠️ Time of death set to <t:${Math.floor(r.todSet.getTime() / 1000)}:t> from this first item (fix it with \`/tod\` if needed).` : "";
  // The reply is public, so the reminder waits until points are on for everyone.
  const remind = r.costMissing && ctx.guild.settings.features.dkp === "everyone";
  const spent = r.loot.cost ? "" : remind ? " ⚠️ No cost was entered, so nothing was charged. If you bid on it, delete it and add it again with your winning bid as the cost." : "";
  // The same item for the same person again: the winner and whoever entered it are told, in case one is a mistake.
  const again = duplicateLootAlert(r.loot, await ctx.run((db) => earlierSameLoot(db, r.loot)));
  return { content: `${lootLine(r.loot, ev.title)}${spent}${note}${tod}${again?.text ?? ""}`.slice(0, 2000), ping: again?.ping ?? [] };
}

/** /event item add and /event item delete, in an event's channel or discussion thread. */
export async function handleEventItem(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: (eventId: number, runNow?: boolean) => Promise<void>) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const sub = interaction.options.getSubcommand();
  const ev = await eventHere(ctx, interaction.channelId);
  if (sub === "add") {
    const raw = interaction.options.getString("item", true);
    const character = interaction.options.getString("character", true);
    const { content, ping } = await recordEventItem(ctx, actor, ev, raw, character, interaction.options.getInteger("cost"), () => interaction.deferReply().then(() => undefined));
    if (interaction.deferred) await interaction.editReply({ content, allowedMentions: { parse: [], users: ping } });
    else await interaction.reply({ content, allowedMentions: { parse: [], users: ping } });
  } else {
    const loot = await ctx.run((db) => listEventLoot(db, ev.id));
    if (!loot.length) throw new UserError(NO_EVENT_ITEMS);
    const id = Number(interaction.options.getString("item", true));
    if (!Number.isInteger(id) || !loot.some((l) => l.id === id)) throw new UserError("Pick the item and who won it from the list.");
    const r = await ctx.run((db) => removeEventLoot(db, actor, ctx.guild, id));
    await interaction.reply({ content: `🗑️ Deleted **${r.loot.name}**${r.loot.characterName ? ` → **${r.loot.characterName}**` : ""} from ${ev.title}'s items.`, allowedMentions: { parse: [] } });
  }
  await onChange?.(ev.id);
}

/** "Item → Character" choices for /event item delete; repeats of the same pair get a number. */
export function deleteChoices(loot: { id: number; name: string; characterName: string | null }[], text: string) {
  if (!loot.length) return [{ name: NO_EVENT_ITEMS, value: NO_ITEMS_VALUE }];
  const label = (l: (typeof loot)[number]) => `${l.name}${l.characterName ? ` → ${l.characterName}` : ""}`;
  const counts = new Map<string, number>();
  for (const l of loot) counts.set(label(l), (counts.get(label(l)) ?? 0) + 1);
  const seen = new Map<string, number>();
  const all = loot.map((l) => {
    const base = label(l);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { name: (counts.get(base)! > 1 ? `${base} (${n} of ${counts.get(base)})` : base).slice(0, 100), value: String(l.id) };
  });
  const q = text.trim().toLowerCase();
  return all.filter((c) => c.name.toLowerCase().includes(q)).slice(-25);
}

export async function autocompleteEventItem(ctx: BotContext, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  const text = String(focused.value);
  if (interaction.options.getSubcommand() === "delete") {
    const ev = interaction.channelId ? await ctx.run((db) => eventForChannel(db, interaction.channelId!)) : undefined;
    if (!ev) return interaction.respond([]);
    const loot = await ctx.run((db) => listEventLoot(db, ev.id));
    return interaction.respond(deleteChoices(loot, text));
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

/** /item search autocomplete. */
export async function autocompleteItem(ctx: BotContext, interaction: AutocompleteInteraction) {
  const rows = await ctx.run((db) => suggestItems(db, String(interaction.options.getFocused())));
  return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
}
