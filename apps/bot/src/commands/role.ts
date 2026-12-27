import { MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { dkpVisible, formatLimit, formatSpan, roleIcon, setHourlyRoleEnabled, startRole, stopRole, suggestHourlyRoles, suggestRoleMobs, suggestRoleHolders } from "@tn/core";
import type { BotContext } from "../context";

/** Hourly roles (DKP Values > Hourly Roles): whatever roles officers have set up. Replaces /track. */
export const roleCommand = new SlashCommandBuilder()
  .setName("role")
  .setDescription("Hourly roles: jobs paid by the hour, like tracking a mob")
  .addSubcommand((s) =>
    s
      .setName("start")
      .setDescription("Sign in to an hourly role")
      .addStringOption((o) => o.setName("role").setDescription("The hourly role (the ones switched on now)").setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName("mob").setDescription("The mob. Only needed for some roles").setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("stop")
      .setDescription("Sign out of your hourly role (officers can sign someone else out)")
      .addStringOption((o) => o.setName("user").setDescription("Officers: who to sign out (people in a role now)").setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("enable")
      .setDescription("Officers: switch an hourly role on")
      .addStringOption((o) => o.setName("role").setDescription("The hourly role").setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("disable")
      .setDescription("Officers: switch an hourly role off and sign out everyone in it")
      .addStringOption((o) => o.setName("role").setDescription("The hourly role").setRequired(true).setAutocomplete(true)),
  );

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

export async function handleRole(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: () => void) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const sub = interaction.options.getSubcommand();
  if (sub === "start") {
    const r = await ctx.run((db) => startRole(db, actor, ctx.guild, { role: interaction.options.getString("role", true), mob: interaction.options.getString("mob") }));
    const head = `${roleIcon(r.role)} You're signed in as **${r.role.name}**${r.mob ? ` on **${r.mob.name}**` : ""}.`;
    const window = r.timer?.status === "in_window" ? ` Its window closes <t:${unix(r.timer.closesAt!)}:R>.` : r.timer?.status === "unknown" ? " No time of death is recorded for it yet." : "";
    const ends = [
      "Use `/role stop` when you're done",
      r.role.windowOnly ? "it also stops when the mob pops or a time of death is recorded" : r.mob ? "it also stops when a raid for the mob starts" : null,
      r.terms.maxMinutes !== null ? `after ${formatLimit(r.terms.maxMinutes)}` : null,
    ].filter(Boolean);
    const stops = ends.length > 1 ? `${ends[0]}; ${ends.slice(1).join(", or ")}.` : `${ends[0]}.`;
    const pay = dkpVisible(ctx.guild, actor.access) && r.terms.perHour > 0 ? ` It pays **${r.terms.perHour}** DKP per hour.` : "";
    const body = `${head}${window}${pay} ${stops}${r.instructions ? `\n\n${r.instructions}` : ""}`;
    await interaction.reply({ content: body.length > 2000 ? `${body.slice(0, 1997)}…` : body, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
    onChange?.();
    return;
  }
  if (sub === "enable" || sub === "disable") {
    const on = sub === "enable";
    const r = await ctx.run((db) => setHourlyRoleEnabled(db, actor, ctx.guild, interaction.options.getString("role", true), on));
    const out = r.closed.length ? ` Signed out: ${r.closed.map((c) => `<@${c.memberId}>`).join(", ")}.` : "";
    await interaction.reply({
      content: !r.changed ? `**${r.role.name}** is already switched ${on ? "on" : "off"}.` : `**${r.role.name}** is switched ${on ? "on" : "off"}.${out}`,
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });
    onChange?.();
    return;
  }
  const raw = interaction.options.getString("user");
  // The picker sends a Discord id; a typed mention works too.
  const target = raw ? (raw.match(/\d{17,20}/)?.[0] ?? raw) : null;
  const r = await ctx.run((db) => stopRole(db, actor, ctx.guild, target));
  const self = r.memberId === interaction.user.id;
  const points = r.amount !== null && dkpVisible(ctx.guild, actor.access) ? ` Earned **${r.amount}** DKP${r.characterName ? ` on ${r.characterName}` : ""}.` : "";
  const what = `**${r.roleName}**${r.mobName ? ` on **${r.mobName}**` : ""}`;
  await interaction.reply({
    content: `${self ? "You stopped" : `Stopped <@${r.memberId}>'s`} ${what} after ${formatSpan(r.ms)}.${points}`,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  });
  onChange?.();
}

export async function autocompleteRole(ctx: BotContext, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  const sub = interaction.options.getSubcommand();
  if (focused.name === "role") {
    // Signing in lists the roles switched on; officers' enable and disable list them all.
    const rows = await ctx.run((db) => suggestHourlyRoles(db, String(focused.value), { all: sub !== "start" }));
    return interaction.respond(rows.map((r) => ({ name: (sub === "start" || r.enabled ? r.name : `${r.name} (off)`).slice(0, 100), value: r.name.slice(0, 100) })));
  }
  if (focused.name === "mob") {
    // Discord shows the mob box for every role, so the list follows the role picked.
    const r = await ctx.run((db) => suggestRoleMobs(db, interaction.options.getString("role"), String(focused.value)));
    if (r.none) return interaction.respond([{ name: `No mob needed for ${r.role!.name}`.slice(0, 100), value: "" }]);
    return interaction.respond(r.mobs.map((m) => ({ name: m.name.slice(0, 100), value: m.name.slice(0, 100) })));
  }
  const rows = await ctx.run((db) => suggestRoleHolders(db, String(focused.value)));
  return interaction.respond(rows.map((t) => ({ name: `${t.name} (${t.roleName}${t.mobName ? `: ${t.mobName}` : ""}, ${formatSpan(Date.now() - t.since.getTime())})`.slice(0, 100), value: t.memberId })));
}
