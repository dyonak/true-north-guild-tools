import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { dkpVisible, formatSpan, startTracking, stopTracking, suggestTrackableMobs, suggestTrackers } from "@tn/core";
import type { BotContext } from "../context";

export const trackCommand = new SlashCommandBuilder()
  .setName("track")
  .setDescription("Track a mob's spawn window")
  .addSubcommand((s) =>
    s
      .setName("start")
      .setDescription("Start tracking a mob's spawn window")
      .addStringOption((o) => o.setName("mob").setDescription("The mob to track (mobs with a spawn window)").setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("stop")
      .setDescription("Stop tracking (officers can stop someone else)")
      .addStringOption((o) => o.setName("user").setDescription("Officers: who to stop (people tracking now)").setAutocomplete(true)),
  );

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

export async function handleTrack(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: () => void) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const sub = interaction.options.getSubcommand();
  if (sub === "start") {
    const r = await ctx.run((db) => startTracking(db, actor, ctx.guild, interaction.options.getString("mob", true)));
    const window =
      r.timer.status === "in_window"
        ? ` Its window closes <t:${unix(r.timer.closesAt!)}:R>.`
        : r.timer.status === "unknown"
          ? " No time of death is recorded for it yet."
          : "";
    await interaction.reply({
      content: `👁️ You're tracking **${r.mob.name}**.${window} Use \`/track stop\` when you're done; it also stops when the mob pops or a time of death is recorded.`,
      flags: MessageFlags.Ephemeral,
    });
    onChange?.();
    return;
  }
  const raw = interaction.options.getString("user");
  // The picker sends a Discord id; a typed mention works too.
  const target = raw ? (raw.match(/\d{17,20}/)?.[0] ?? raw) : null;
  const r = await ctx.run((db) => stopTracking(db, actor, ctx.guild, target));
  const self = r.memberId === interaction.user.id;
  const points = r.amount !== null && dkpVisible(ctx.guild, actor.access) ? ` Earned **${r.amount}** DKP${r.characterName ? ` on ${r.characterName}` : ""}.` : "";
  await interaction.reply({
    content: `${self ? "You stopped" : `Stopped <@${r.memberId}>`} tracking **${r.mobName}** after ${formatSpan(r.ms)}.${points}`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  onChange?.();
}

export async function autocompleteTrack(ctx: BotContext, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  if (focused.name === "mob") {
    const rows = await ctx.run((db) => suggestTrackableMobs(db, String(focused.value)));
    return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
  }
  const rows = await ctx.run((db) => suggestTrackers(db, String(focused.value)));
  return interaction.respond(rows.map((t) => ({ name: `${t.name} (${t.mobName}, ${formatSpan(Date.now() - t.since.getTime())})`.slice(0, 100), value: t.memberId })));
}
