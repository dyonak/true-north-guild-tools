import { EmbedBuilder, MessageFlags, SlashCommandBuilder, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { COMMAND_GUIDE, commandGuideFor, featureEnabled, type GuideCategory } from "@tn/core";
import type { BotContext } from "../context";

const COLOR = 0xd4a72c;

export const helpCommand = new SlashCommandBuilder()
  .setName("polarishelp")
  .setDescription("List the bot's commands, or pick a category for details and examples")
  .addStringOption((o) =>
    o
      .setName("category")
      .setDescription("Show what each command in this category does, with an example")
      .addChoices(...COMMAND_GUIDE.map((c) => ({ name: c.title, value: c.id }))),
  );

/** The short list: every category with its commands, no descriptions. */
export function helpOverviewEmbed(guide: GuideCategory[]) {
  const embed = new EmbedBuilder()
    .setTitle("Polaris commands")
    .setColor(COLOR)
    .setFooter({ text: "Use /polarishelp category: for what each command does, with an example." });
  for (const cat of guide) {
    const names = cat.commands.filter((c) => !c.notCommand).map((c) => `\`${c.command}\``);
    if (names.length) embed.addFields({ name: cat.title, value: names.join("\n") });
  }
  return embed;
}

/** One category in full: what each command does, any note, and an example. */
export function helpCategoryEmbed(cat: GuideCategory) {
  const embed = new EmbedBuilder().setTitle(`${cat.title} commands`).setColor(COLOR);
  for (const c of cat.commands.slice(0, 25)) {
    const lines = [c.what, c.note ? `-# ${c.note}` : null, `Example: \`${c.example}\``].filter(Boolean);
    embed.addFields({ name: c.notCommand ? c.command : `\`${c.command}\``, value: lines.join("\n").slice(0, 1024) });
  }
  return embed;
}

export async function handleHelp(ctx: BotContext, interaction: ChatInputCommandInteraction) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const guide = commandGuideFor(featureEnabled(ctx.guild.settings, "events", actor.access), featureEnabled(ctx.guild.settings, "dkp", actor.access), featureEnabled(ctx.guild.settings, "timers", actor.access));
  const pick = interaction.options.getString("category");
  if (!pick) {
    await interaction.reply({ embeds: [helpOverviewEmbed(guide)], flags: MessageFlags.Ephemeral });
    return;
  }
  const cat = guide.find((c) => c.id === pick);
  const title = COMMAND_GUIDE.find((c) => c.id === pick)?.title ?? pick;
  await interaction.reply(
    cat
      ? { embeds: [helpCategoryEmbed(cat)], flags: MessageFlags.Ephemeral }
      : { content: `${title} commands aren't turned on for you yet.`, flags: MessageFlags.Ephemeral },
  );
}
