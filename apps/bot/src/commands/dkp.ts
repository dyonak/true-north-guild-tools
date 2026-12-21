import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { adjustDkp, MAX_AMOUNT, suggestRosterCharacters } from "@tn/core";
import type { BotContext } from "../context";

export const dkpCommand = new SlashCommandBuilder()
  .setName("dkp")
  .setDescription("Officer tools for points")
  .addSubcommand((s) =>
    s
      .setName("adjust")
      .setDescription("Add or take away points from a character, with a reason (officers and up)")
      .addStringOption((o) => o.setName("name").setDescription("Character (or member) name").setRequired(true).setAutocomplete(true))
      .addIntegerOption((o) => o.setName("amount").setDescription("Points to add; negative to take away").setRequired(true).setMinValue(-MAX_AMOUNT).setMaxValue(MAX_AMOUNT))
      .addStringOption((o) => o.setName("justification").setDescription("Why (shown in the history and the audit log)").setRequired(true).setMaxLength(200)),
  );

export async function handleDkp(ctx: BotContext, interaction: ChatInputCommandInteraction) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const r = await ctx.run((db) =>
    adjustDkp(db, actor, ctx.guild, interaction.options.getString("name", true), interaction.options.getInteger("amount", true), interaction.options.getString("justification", true)),
  );
  const who = r.characterName ? `**${r.characterName}** (<@${r.memberId}>)` : `<@${r.memberId}>`;
  const pooled = (ctx.guild.settings.dkp?.spending ?? "pooled") === "pooled";
  await interaction.reply({
    content: `✅ Adjusted ${who} by **${r.amount > 0 ? `+${r.amount}` : r.amount}**: ${r.justification}\nBalance now **${r.balance}**${pooled ? " (pooled across their characters)" : ""}.`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
}

export async function autocompleteDkp(ctx: BotContext, interaction: AutocompleteInteraction) {
  const rows = await ctx.run((db) => suggestRosterCharacters(db, String(interaction.options.getFocused())));
  return interaction.respond(rows.map((r) => ({ name: `${r.name} (${r.memberName})`.slice(0, 100), value: r.name })));
}
