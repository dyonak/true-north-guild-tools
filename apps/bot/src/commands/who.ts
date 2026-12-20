import {
  ActionRowBuilder,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type StringSelectMenuInteraction,
} from "discord.js";
import { computeAccess, durationSince, findMembers, memberActivity, memberDkp, memberSummary, PermissionError, type Actor } from "@tn/core";
import type { BotContext } from "../context";

export const WHO_SELECT_ID = "who:select";
/** The picker's id when the answer should be posted for everyone. */
const WHO_SELECT_PUBLIC = `${WHO_SELECT_ID}:public`;

/** The "public" option on /who and /item search: answers are only shown to you unless it's set. */
export const PUBLIC_OPTION = "public";
export const PUBLIC_OPTION_TEXT = "Post the answer in the channel for everyone (default: only you see it)";

export const whoCommand = new SlashCommandBuilder()
  .setName("who")
  .setDescription("Look up a guild member by Discord name or character name")
  .addStringOption((o) =>
    o.setName("name").setDescription("Discord display name, handle, or character name").setRequired(true).setAutocomplete(true),
  )
  .addBooleanOption((o) => o.setName(PUBLIC_OPTION).setDescription(PUBLIC_OPTION_TEXT));

/** `dmActor` is who the person is when they use the command in a DM with the bot. */
function requireRole(ctx: BotContext, interaction: { member: unknown }, dmActor?: Actor) {
  const actor = dmActor ?? ctx.actorFor(interaction.member as GuildMember);
  if (!actor.access?.isGuildMember) throw new PermissionError("/who is for guild applicants and members.");
}

export async function handleWho(ctx: BotContext, interaction: ChatInputCommandInteraction, dmActor?: Actor) {
  requireRole(ctx, interaction, dmActor);
  const query = interaction.options.getString("name", true);
  const isPublic = interaction.options.getBoolean(PUBLIC_OPTION) ?? false;
  const matches = await ctx.run((db) => findMembers(db, query));
  if (matches.length === 0) {
    return interaction.reply({ content: `Nobody on the roster matches "${query}".`, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  }
  if (matches.length === 1) {
    return interaction.reply({
      embeds: [await whoEmbed(ctx, matches[0]!.discordId)],
      ...(isPublic ? {} : { flags: MessageFlags.Ephemeral }),
      allowedMentions: { parse: [] },
    });
  }
  // The picker itself is only shown to you; a public answer is posted once you pick.
  const menu = new StringSelectMenuBuilder()
    .setCustomId(isPublic ? WHO_SELECT_PUBLIC : WHO_SELECT_ID)
    .setPlaceholder(`${matches.length} matches for "${query}"`)
    .addOptions(
      matches.slice(0, 25).map((m) => ({
        label: m.displayName.slice(0, 100),
        description: (m.matchedOn !== m.displayName ? `Character: ${m.matchedOn} · @${m.username}` : `@${m.username}`).slice(0, 100),
        value: m.discordId,
      })),
    );
  return interaction.reply({
    content: `More than one member matches "${query}". Pick one:`,
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)],
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

export async function handleWhoSelect(ctx: BotContext, interaction: StringSelectMenuInteraction, dmActor?: Actor) {
  requireRole(ctx, interaction, dmActor);
  const id = interaction.values[0]!;
  const embed = await whoEmbed(ctx, id);
  if (interaction.customId === WHO_SELECT_PUBLIC) {
    await interaction.update({ content: "Posted below.", components: [] });
    await interaction.followUp({ embeds: [embed], allowedMentions: { parse: [] } });
    return;
  }
  await interaction.update({ content: "", components: [], embeds: [embed] });
}

export async function whoEmbed(ctx: BotContext, discordId: string) {
  const summary = await ctx.run((db) => memberSummary(db, discordId));
  if (!summary) return new EmbedBuilder().setDescription("That member is no longer on the roster.");
  const { member, characters, guildStart } = summary;
  const access = computeAccess(member.discordId, member.roles, ctx.guild.settings, { inServer: member.inServer });
  const badges = [
    access.isGuildLeader ? "👑 Guild Leader" : access.isOfficer ? "🛡️ Officer" : null,
    member.roles.includes("recruiter") ? "Recruiter" : null,
    member.roles.includes("applicant") && !member.roles.includes("member") ? "Applicant" : null,
    member.status === "departed" ? "Departed" : null,
  ].filter(Boolean);

  const lastSeen = member.lastMessageAt ? `<t:${Math.floor(member.lastMessageAt.getTime() / 1000)}:R>` : "no messages seen yet";
  const membership = [
    badges.length ? badges.join(" · ") : null,
    `In guild: ${durationSince(guildStart)}${guildStart ? ` (since <t:${Math.floor(guildStart.getTime() / 1000)}:D>)` : ""}`,
    `Last seen in Discord: ${lastSeen}`,
  ]
    .filter(Boolean)
    .join("\n");

  const charLines = characters.length
    ? characters.map((c) => `**${c.name}** · ${c.level ?? "?"} ${c.className ?? "unknown class"}`).join("\n")
    : "No characters entered yet.";

  const embed = new EmbedBuilder()
    .setTitle(member.displayName)
    .setDescription(`<@${member.discordId}> · @${member.username}`)
    .setColor(member.status === "departed" ? 0x718096 : access.isOfficer ? 0xd69e2e : 0x2b6cb0)
    .addFields(
      { name: "Membership", value: membership },
      { name: `Characters (${characters.length})`, value: charLines.slice(0, 1024) },
    );
  // Once DKP is out for everyone: totals, 30-day attendance, recent events and items.
  if (ctx.guild.settings.features.dkp === "everyone") {
    const [dkp, act] = await Promise.all([ctx.run((db) => memberDkp(db, discordId, { recent: 1 })), ctx.run((db) => memberActivity(db, discordId))]);
    const pooled = (ctx.guild.settings.dkp?.spending ?? "pooled") === "pooled";
    const perChar = dkp.characters.filter((c) => c.earned || c.spent).map((c) => `${c.name}: ${c.balance}`);
    const d = (t: Date) => `<t:${Math.floor(t.getTime() / 1000)}:d>`;
    embed.addFields(
      { name: "DKP", value: `**${dkp.total.balance}**${pooled ? " (pooled)" : ""}${!pooled && perChar.length ? `\n${perChar.join(" · ")}` : ""}`.slice(0, 1024), inline: true },
      { name: `Attendance (${act.days} days)`, value: act.percent === null ? "No events yet" : `**${act.percent}%** (${act.attended} of ${act.total} events)`, inline: true },
      { name: "Recent events", value: (act.recentEvents.map((e) => `${d(e.startAt)} ${e.title}`).join("\n") || "None yet").slice(0, 1024) },
      {
        name: "Recent items",
        value: (act.recentLoot.map((l) => `${d(l.createdAt)} ${l.url ? `[${l.name}](<${l.url}>)` : l.name}${l.characterName ? ` → ${l.characterName}` : ""}${l.cost != null ? ` (${l.cost})` : ""}`).join("\n") || "None yet").slice(0, 1024),
      },
    );
  }
  if (member.avatarUrl) embed.setThumbnail(member.avatarUrl);
  return embed;
}

export async function autocompleteWho(ctx: BotContext, interaction: AutocompleteInteraction) {
  const text = interaction.options.getFocused();
  if (!text.trim()) return interaction.respond([]);
  const matches = await ctx.run((db) => findMembers(db, text, 25));
  return interaction.respond(
    matches.map((m) => ({
      name: (m.matchedOn !== m.displayName ? `${m.matchedOn} (${m.displayName})` : m.displayName).slice(0, 100),
      value: m.matchedOn.slice(0, 100),
    })),
  );
}
