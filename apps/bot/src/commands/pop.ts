import { ChannelType, MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember, type TextChannel } from "discord.js";
import { endEarthquake, featureInTesting, getEvent, MAX_EARTHQUAKE_MINUTES_AGO, MAX_TOD_MINUTES_AGO, popMob, startEarthquake, recordBatphone, recordTod, suggestMobs, UserError, type PhoneKind } from "@tn/core";
import type { BotContext } from "../context";
import type { EventRunner } from "../events";

export const popCommand = new SlashCommandBuilder()
  .setName("pop")
  .setDescription("A mob is up: mark it, and send the batphone to start a raid for it")
  .addStringOption((o) => o.setName("mob").setDescription("The mob that spawned").setRequired(true).setAutocomplete(true))
  .addBooleanOption((o) => o.setName("batphone").setDescription("Send an @everyone batphone and open a raid event with its own channel").setRequired(true));

export const todCommand = new SlashCommandBuilder()
  .setName("tod")
  .setDescription("Record a mob's time of death")
  .addStringOption((o) => o.setName("mob").setDescription("The mob that died (mobs with a respawn time)").setRequired(true).setAutocomplete(true))
  .addIntegerOption((o) => o.setName("minutes_ago").setDescription("How many minutes ago it died (default: now; adds to hours_ago)").setMinValue(0).setMaxValue(MAX_TOD_MINUTES_AGO))
  .addIntegerOption((o) => o.setName("hours_ago").setDescription("How many hours ago it died (adds to minutes_ago; up to 14 days)").setMinValue(0).setMaxValue(MAX_TOD_MINUTES_AGO / 60));

export const earthquakeCommand = new SlashCommandBuilder()
  .setName("earthquake")
  .setDescription("Officers: an earthquake respawned the world mobs. Flags them and sends an EARTHQUAKE! batphone")
  .addIntegerOption((o) => o.setName("minutes_ago").setDescription("How many minutes ago the earthquake hit (default: now)").setMinValue(0).setMaxValue(MAX_EARTHQUAKE_MINUTES_AGO))
  .addBooleanOption((o) => o.setName("end").setDescription("True ends the earthquake early: spawns nobody has called up are dropped. No batphone"));

/** Discord has no command aliases, so each short name is its own command with the same option and handler. */
const phoneCommand = (name: string, description: string) =>
  new SlashCommandBuilder()
    .setName(name)
    .setDescription(description)
    .addStringOption((o) => o.setName("message").setDescription("What to tell everyone").setRequired(true).setMaxLength(1500));

export const batphoneCommand = phoneCommand("batphone", "Send an @everyone message to the batphone channel");
export const bpCommand = phoneCommand("bp", "Short for /batphone: send an @everyone message to the batphone channel");
export const jokerphoneCommand = phoneCommand("jokerphone", "Send an @everyone message to the jokerphone channel (non-raid content)");
export const jpCommand = phoneCommand("jp", "Short for /jokerphone: send an @everyone message to the jokerphone channel");

/** Which phone a command name rings; undefined for other commands. */
export const PHONE_COMMANDS: Record<string, PhoneKind | undefined> = { batphone: "batphone", bp: "batphone", jokerphone: "jokerphone", jp: "jokerphone" };

const unix = (d: Date) => Math.floor(d.getTime() / 1000);

/** " Tracking stopped for @a, @b." when the command ended anyone's spawn-window role, by role name. */
function trackingNote(closed: { memberId: string; roleName: string }[]) {
  const roles = [...new Set(closed.map((c) => c.roleName))];
  return roles.map((role) => ` ${role} stopped for ${closed.filter((c) => c.roleName === role).map((c) => `<@${c.memberId}>`).join(", ")}.`).join("");
}

async function phoneChannel(ctx: BotContext, kind: PhoneKind): Promise<TextChannel> {
  const id = ctx.guild.settings.channels[kind];
  if (!id) throw new UserError(`No ${kind} channel is set. A Guild Leader or Admin picks one in Admin > Settings.`);
  const guild = await ctx.discordGuild();
  const ch = await guild.channels.fetch(id).catch(() => null);
  if (!ch || ch.type !== ChannelType.GuildText) throw new UserError(`The ${kind} channel in Settings doesn't exist any more. Pick another in Admin > Settings.`);
  return ch;
}

/**
 * Sends a batphone or a jokerphone. While events are still in testing (Guild Admins or
 * Officers only), it goes out without the @everyone ping so the guild isn't
 * woken up by a test.
 */
async function sendBatphone(ctx: BotContext, text: string, from: string, testMode: boolean, kind: PhoneKind = "batphone") {
  const channel = await phoneChannel(ctx, kind);
  const ping = testMode ? "(test, no ping) " : "@everyone ";
  await channel.send({ content: `📣 ${ping}${text}\n(sent by <@${from}>)`, allowedMentions: { parse: testMode ? [] : ["everyone"], users: [] } });
  return channel;
}

export async function handlePop(ctx: BotContext, interaction: ChatInputCommandInteraction, runner?: EventRunner) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const mobName = interaction.options.getString("mob", true);
  const batphone = interaction.options.getBoolean("batphone", true);
  await interaction.deferReply({ flags: batphone ? undefined : MessageFlags.Ephemeral });
  const r = await ctx.run((db) => popMob(db, actor, ctx.guild, mobName, batphone));
  if (!batphone || !r.event) {
    await interaction.editReply({ content: `**${r.mob.name}** is marked up. No batphone was sent.${trackingNote(r.trackingClosed)}`, allowedMentions: { parse: [] } });
    return;
  }
  if (r.debounced) {
    await interaction.editReply(`A batphone for **${r.mob.name}** went out in the last 30 seconds, so no second one was sent.`);
    return;
  }
  if (r.existing) {
    const where = r.event.channelId ? `<#${r.event.channelId}>` : "its channel (being made now)";
    await interaction.editReply(`**${r.mob.name}** already has a raid open: ${where}. No second batphone was sent.`);
    return;
  }
  // Make the event's channel now, so the batphone can point to it.
  await runner?.runNow();
  const ev = await ctx.run((db) => getEvent(db, r.event!.id));
  const where = ev?.channelId ? ` Raid channel: <#${ev.channelId}>.` : "";
  const channel = await sendBatphone(ctx, `**${r.mob.name}** is up!${r.earthquake ? " (earthquake spawn)" : ""}${where}`, interaction.user.id, r.testMode);
  await ctx.run((db) => recordBatphone(db, actor, ctx.guild, `${r.mob.name} is up`));
  await interaction.editReply(`**${r.mob.name}** is up. Batphone sent in <#${channel.id}>${ev?.channelId ? ` and the raid channel is <#${ev.channelId}>` : "; the raid channel is being made"}.`);
}

export async function handleTod(ctx: BotContext, interaction: ChatInputCommandInteraction, runner?: EventRunner) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const minutes = (interaction.options.getInteger("hours_ago") ?? 0) * 60 + (interaction.options.getInteger("minutes_ago") ?? 0);
  const r = await ctx.run((db) => recordTod(db, actor, ctx.guild, interaction.options.getString("mob", true), minutes));
  if (r.repeat) {
    // Several people reporting the same earthquake kill: only the first counts, and the rest hear so privately.
    await interaction.reply({ content: `**${r.mob.name}**'s earthquake kill is already recorded (<t:${unix(r.at)}:R>). Nothing changed, and its timer is as it was. If it really respawned since, use /pop first or ask an officer.`, flags: MessageFlags.Ephemeral });
    return;
  }
  if (r.earthquake) {
    await interaction.reply({
      content: `🌋 **${r.mob.name}** earthquake kill: <t:${unix(r.at)}:f>, recorded by ${actor.name}. Its timer is unchanged.${r.event ? ` Saved on the raid event ${r.event.title}.` : ""}${r.todRecorded ? " Recorded as the event's time of death." : ""}`,
      allowedMentions: { parse: [] },
    });
    if (r.event) await runner?.redrawSoon(r.event.id);
    if (r.todRecorded) void runner?.runNow().catch(() => undefined);
    return;
  }
  await interaction.reply({
    content: `☠️ **${r.mob.name}** time of death: <t:${unix(r.at)}:f> (<t:${unix(r.at)}:R>), recorded by ${actor.name}.${r.event ? ` Saved on the raid event ${r.event.title}.` : ""}${r.todRecorded ? " Recorded as the event's time of death." : ""}${trackingNote(r.trackingClosed)}`,
    allowedMentions: { parse: [] },
  });
  if (r.event) await runner?.redrawSoon(r.event.id);
  // A kill was recorded: read voice for it now rather than on the next pass.
  if (r.todRecorded) void runner?.runNow().catch(() => undefined);
}

/** /batphone, /bp, /jokerphone and /jp: the same message, to the batphone or the jokerphone channel. */
export async function handleBatphone(ctx: BotContext, interaction: ChatInputCommandInteraction, kind: PhoneKind = "batphone") {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  // Find the channel first, so a phone with no channel isn't written to the audit log as sent.
  await phoneChannel(ctx, kind);
  const text = await ctx.run((db) => recordBatphone(db, actor, ctx.guild, interaction.options.getString("message", true), kind));
  const testMode = featureInTesting(ctx.guild.settings, "events");
  const channel = await sendBatphone(ctx, text, interaction.user.id, testMode, kind);
  await interaction.reply({ content: `${kind === "jokerphone" ? "Jokerphone" : "Batphone"} sent in <#${channel.id}>.${testMode ? " (Events are still in testing, so it went out without @everyone.)" : ""}`, flags: MessageFlags.Ephemeral });
}

/**
 * /earthquake: flags every world mob with an earthquake spawn and sends one EARTHQUAKE! batphone
 * (signed, @everyone unless events are in testing). A repeat within 30 seconds does nothing.
 * end:True drops the spawns nobody has called up.
 */
export async function handleEarthquake(ctx: BotContext, interaction: ChatInputCommandInteraction) {
  const actor = ctx.actorFor(interaction.member as GuildMember);
  if (interaction.options.getBoolean("end")) {
    const r = await ctx.run((db) => endEarthquake(db, actor, ctx.guild));
    await interaction.reply({ content: `Earthquake ended: ${r.count} earthquake ${r.count === 1 ? "spawn was" : "spawns were"} dropped. Spawns already called up with /pop stay until their time of death.`, flags: MessageFlags.Ephemeral });
    return;
  }
  // Find the channel first, so an earthquake that can't be announced isn't half done.
  await phoneChannel(ctx, "batphone");
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const r = await ctx.run((db) => startEarthquake(db, actor, ctx.guild, interaction.options.getInteger("minutes_ago") ?? 0));
  if (r.debounced) {
    await interaction.editReply(`An earthquake was already called${r.by ? ` by ${r.by}` : ""} in the last 30 seconds, so nothing was sent again.`);
    return;
  }
  const channel = await sendBatphone(ctx, "**EARTHQUAKE!** The world mobs have respawned. Their timers are unchanged.", interaction.user.id, r.testMode);
  await interaction.editReply(
    `Earthquake batphone sent in <#${channel.id}>${r.testMode ? " (events are still in testing, so it went out without @everyone)" : ""}. ${r.count} world ${r.count === 1 ? "mob has" : "mobs have"} an earthquake spawn up: the first /tod on each uses it up and leaves the timer alone. Use /pop as usual to raid them.`,
  );
}

export async function autocompleteMob(ctx: BotContext, interaction: AutocompleteInteraction) {
  const timed = interaction.commandName === "tod";
  const rows = await ctx.run((db) => suggestMobs(db, String(interaction.options.getFocused()), 25, { timed }));
  return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
}
