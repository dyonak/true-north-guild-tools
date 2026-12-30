import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ButtonInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { ALL_CHECKS, bonusChecks, bonusText, canSetBonus, changeEventType, checkpointLabel, controlRaid, EVENT_LIST_HOURS, eventForChannel, featureInTesting, getEvent, MAX_AMOUNT, MAX_JUSTIFICATION, MAX_MULTIPLIER, recordKill, recordNoKill, sameBonus, setCheckBonus, setSingleOutcome, suggestEventTypes, suggestMobs, upcomingList, UserError } from "@tn/core";
import type { CheckBonus } from "@tn/db";
import type { BotContext } from "../context";
import { raidControlMessage } from "../events";
import { autocompleteEventItem, handleEventItem } from "./item";

export const eventCommand = new SlashCommandBuilder()
  .setName("event")
  .setDescription("See what's coming up, record drops, and change an event from its discussion thread")
  .addSubcommand((s) =>
    s
      .setName("type")
      .setDescription("Change this event's type (say, a Single Raid Event that turned into an hourly raid)")
      .addStringOption((o) => o.setName("type").setDescription("The new event type").setRequired(true).setAutocomplete(true)),
  )
  .addSubcommandGroup((g) =>
    g
      .setName("item")
      .setDescription("Record or delete drops in this event's channel or discussion thread")
      .addSubcommand((s) =>
        s
          .setName("add")
          .setDescription("Record an item that dropped at this event")
          .addStringOption((o) => o.setName("item").setDescription("Item name or wiki link").setRequired(true).setAutocomplete(true).setMaxLength(300))
          .addStringOption((o) => o.setName("character").setDescription("The character who won it").setRequired(true).setAutocomplete(true))
          .addIntegerOption((o) => o.setName("cost").setDescription("What the winner spent on it (the winning bid). Needed once your guild uses DKP").setMinValue(0).setMaxValue(100000)),
      )
      .addSubcommand((s) =>
        s
          .setName("delete")
          .setDescription("Delete an item recorded at this event by mistake")
          .addStringOption((o) => o.setName("item").setDescription("The item and who won it").setRequired(true).setAutocomplete(true)),
      ),
  )
  .addSubcommand((s) =>
    s
      .setName("kill")
      .setDescription("Record a kill at this event (people in voice now are credited); an event can have several")
      .addStringOption((o) => o.setName("mob").setDescription("The mob that died (default: the event's mob)").setAutocomplete(true)),
  )
  .addSubcommand((s) => s.setName("nokill").setDescription("Officers: record a failed attempt at this event (people in voice now get the No Kill value)"))
  .addSubcommandGroup((g) =>
    g
      .setName("bonus")
      .setDescription("Officer tools: a one-time bonus on this event's attendance checks")
      .addSubcommand((s) =>
        s
          .setName("multiplier")
          .setDescription("Multiply what one attendance check, or all of them, is worth (officers and up)")
          .addStringOption((o) => o.setName("check").setDescription("Which attendance check, or All checks").setRequired(true).setAutocomplete(true))
          .addNumberOption((o) => o.setName("value").setDescription("Such as 1.5 or 2").setRequired(true).setMinValue(0.01).setMaxValue(MAX_MULTIPLIER))
          .addStringOption((o) => o.setName("justification").setDescription("Why the bonus is being given (shown on the event's page)").setRequired(true).setMaxLength(MAX_JUSTIFICATION)),
      )
      .addSubcommand((s) =>
        s
          .setName("flat")
          .setDescription("Add a flat amount to one attendance check, or to every one of them (officers and up)")
          .addStringOption((o) => o.setName("check").setDescription("Which attendance check, or All checks").setRequired(true).setAutocomplete(true))
          .addIntegerOption((o) => o.setName("value").setDescription("How much to add at the check").setRequired(true).setMinValue(1).setMaxValue(MAX_AMOUNT))
          .addStringOption((o) => o.setName("justification").setDescription("Why the bonus is being given (shown on the event's page)").setRequired(true).setMaxLength(MAX_JUSTIFICATION)),
      )
      .addSubcommand((s) =>
        s
          .setName("remove")
          .setDescription("Remove a bonus set by mistake (officers and up)")
          .addStringOption((o) => o.setName("check").setDescription("The bonus to remove").setRequired(true).setAutocomplete(true)),
      ),
  )
  .addSubcommand((s) => s.setName("end").setDescription("Stop this event's hourly attendance checks for good (items stay open until it closes)"))
  .addSubcommand((s) => s.setName("list").setDescription(`Events and mob spawn windows in the next ${EVENT_LIST_HOURS} hours`));

const t = (d: Date, style = "t") => `<t:${Math.floor(d.getTime() / 1000)}:${style}>`;

/** Lines that fit one embed field, with a count of what was left out. */
function fit(lines: string[], max = 1024) {
  const out: string[] = [];
  let len = 0;
  for (const [i, line] of lines.entries()) {
    const more = `…and ${lines.length - i} more`;
    if (len + line.length + 1 > max - more.length - 1) {
      out.push(more);
      break;
    }
    out.push(line);
    len += line.length + 1;
  }
  return out.join("\n");
}

export function eventListEmbed(r: Awaited<ReturnType<typeof upcomingList>>, now = new Date()) {
  const evLines = r.events.map((e) => {
    const when = e.status === "live" ? (e.endedAt ? "⏹️ Ended" : e.checksPausedAt ? "⏸️ Paused" : "🔴 Live now") : `${t(e.startAt, "t")} (${t(e.startAt, "R")})`;
    const bits = [e.typeName, e.mobName && e.mobName !== e.title ? e.mobName : null].filter(Boolean).join(" · ");
    return `${when} **${e.title}**${bits ? ` · ${bits}` : ""}${e.channelId ? ` <#${e.channelId}>` : ""}`;
  });
  const mobLines = r.windows.map((w) => {
    if (w.isUp) return `🟢 **${w.name}** is up`;
    if (w.opensAt <= now) return `🟡 **${w.name}** in window now, until ${t(w.closesAt, "t")} (${t(w.closesAt, "R")})`;
    const range = w.closesAt.getTime() === w.opensAt.getTime() ? "" : ` to ${t(w.closesAt, "t")}`;
    return `⏳ **${w.name}** window ${t(w.opensAt, "t")}${range} (opens ${t(w.opensAt, "R")})`;
  });
  return new EmbedBuilder()
    .setTitle(`Next ${EVENT_LIST_HOURS} hours`)
    .setColor(0xd4a72c)
    .addFields(
      { name: "Events", value: evLines.length ? fit(evLines) : "Nothing scheduled." },
      { name: "Mob windows", value: mobLines.length ? fit(mobLines) : "No mob windows. Windows come from a mob's last time of death (/tod) and its respawn time in Taxonomy." },
    );
}

/** The message after /event bonus: what the check (or each payout) pays now, and who changed it. */
export function bonusReply(r: Pick<Awaited<ReturnType<typeof setCheckBonus>>, "label" | "bonus" | "check" | "lines" | "own">, by: string) {
  const head = r.bonus ? `✅ **${bonusText(r.bonus)}** on **${r.label}**${r.check ? "" : ", including later ones"}, set by ${by}${r.bonus.why ? ` · ${r.bonus.why}` : ""}` : `🗑️ Bonus removed from **${r.label}** by ${by}`;
  if (r.check) {
    const { base, pays, people, inherited } = r.check;
    const to = people === null ? "when it's taken" : `to ${people} ${people === 1 ? "person" : "people"}`;
    const worth = r.bonus ? (pays === base ? `It still pays **${pays}** DKP each` : `It now pays **${pays}** DKP each instead of ${base}`) : `It pays **${pays}** DKP each again`;
    return `${head}. ${worth}, ${to}.${inherited ? ` The ${bonusText(inherited)} on all checks applies here.` : ""}`;
  }
  const lines = r.lines.map((l) => (l.base === l.pays ? `${l.name} **${l.pays}**` : `${l.name} ${l.base} → **${l.pays}**`)).join(" · ");
  const own = r.own.length ? `\nKeeping their own bonus: ${r.own.map((o) => `${o.label} (${bonusText(o.bonus)})`).join(", ")}.` : "";
  return `${head}.${lines ? `\nDKP each: ${lines}` : ""}${own}`.slice(0, 2000);
}

/** evbonus:<eventId>:<check>:<kind>:<value>: the button only removes the bonus its message announced. */
export const BONUS_BUTTON_PREFIX = "evbonus:";

function removeBonusButton(eventId: number, r: { key: string; bonus: CheckBonus }) {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(`${BONUS_BUTTON_PREFIX}${eventId}:${r.key}:${r.bonus.kind}:${r.bonus.value}`).setLabel("Remove Bonus").setStyle(ButtonStyle.Danger),
  );
}

/** The Remove Bonus button under a public /event bonus message. Everyone sees it (Discord can't hide a button); only officers can use it. */
export async function handleBonusButton(ctx: BotContext, interaction: ButtonInteraction<"cached">) {
  const [, rawId, key = "", kind, value] = interaction.customId.split(":");
  const actor = ctx.actorFor(interaction.member);
  if (!canSetBonus(ctx.guild, actor.access)) throw new UserError("Only officers can remove a bonus.");
  const eventId = Number(rawId);
  const announced = { kind: kind as CheckBonus["kind"], value: Number(value) };
  const ev = await ctx.run((db) => getEvent(db, eventId));
  if (!ev || ev.status === "archived" || !sameBonus(ev.bonuses[key], announced)) {
    // Out of date: take the button away and say why, only to them.
    await interaction.update({ components: [] });
    await interaction.followUp({ content: ev?.status === "archived" ? "That event is archived; its awards are final." : "That bonus was already changed or removed.", flags: MessageFlags.Ephemeral });
    return;
  }
  const r = await ctx.run((db) => setCheckBonus(db, actor, ctx.guild, eventId, key, null, announced));
  // The announcement stays, crossed out, with who removed it and what the check pays again.
  const old = interaction.message.content.split("\n").map((l) => `~~${l}~~`).join("\n");
  await interaction.update({ content: `${old}\n${bonusReply(r, actor.name)}`.slice(0, 2000), components: [], allowedMentions: { parse: [] } });
}

/** How many checks still to come the dropdown lists before anything is typed. */
const UPCOMING_SHOWN = 3;

/** The /event bonus dropdown: All checks, then each check (for remove, only what has a bonus). */
export function bonusCheckChoices(checks: Awaited<ReturnType<typeof bonusChecks>>, all: Parameters<typeof bonusText>[0] | null, text: string, timeZone: string, remove = false) {
  const q = text.trim().toLowerCase();
  const time = new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" });
  const tag = (b: typeof all) => (b ? ` · bonus ${bonusText(b)}` : "");
  let upcoming = 0;
  const rows = checks
    .filter((c) => (remove ? c.bonus : c.people !== null || q || upcoming++ < UPCOMING_SHOWN))
    .map((c) => ({ name: `${c.label.slice(0, 50)} · ${time.format(c.at)} · ${c.people === null ? "upcoming" : `${c.people} ${c.people === 1 ? "person" : "people"}`}${tag(c.bonus)}`.slice(0, 100), value: c.key }));
  if (!remove || all) rows.unshift({ name: `All checks (including later ones)${tag(all)}`, value: ALL_CHECKS });
  return rows.filter((r) => !q || r.name.toLowerCase().includes(q)).slice(0, 25);
}

export async function handleEvent(ctx: BotContext, interaction: ChatInputCommandInteraction, onChange?: (eventId: number, runNow?: boolean) => Promise<void>) {
  if (interaction.options.getSubcommandGroup() === "item") return handleEventItem(ctx, interaction, onChange);
  const actor = ctx.actorFor(interaction.member as GuildMember);
  const sub = interaction.options.getSubcommand();
  if (sub === "list") {
    if (!actor.access?.isGuildMember) throw new UserError("/event list is for guild applicants and members.");
    const r = await ctx.run((db) => upcomingList(db, actor, ctx.guild));
    await interaction.reply({ embeds: [eventListEmbed(r)], flags: MessageFlags.Ephemeral });
    return;
  }
  const ev = await ctx.run((db) => eventForChannel(db, interaction.channelId));
  if (!ev) throw new UserError(`Use /event ${[interaction.options.getSubcommandGroup(), sub].filter(Boolean).join(" ")} in the event's channel or its discussion thread.`);
  if (interaction.options.getSubcommandGroup() === "bonus") {
    const value = sub === "flat" ? interaction.options.getInteger("value", true) : sub === "multiplier" ? interaction.options.getNumber("value", true) : null;
    const bonus = value === null ? null : { kind: sub as "flat" | "multiplier", value, why: interaction.options.getString("justification", true) };
    const r = await ctx.run((db) => setCheckBonus(db, actor, ctx.guild, ev.id, interaction.options.getString("check", true), bonus));
    // Public, except while DKP is still being tested: then nobody else should see it.
    const testing = featureInTesting(ctx.guild.settings, "dkp");
    await interaction.reply({
      content: `${bonusReply(r, actor.name)}${testing ? "\n-# Only you see this until DKP is set to Everyone in Settings." : ""}`,
      components: r.bonus ? [removeBonusButton(ev.id, { key: r.key, bonus: r.bonus })] : [],
      flags: testing ? MessageFlags.Ephemeral : undefined,
      allowedMentions: { parse: [] },
    });
    return;
  }
  if (sub === "kill" || sub === "nokill") {
    // A single award raid has one award: the commands mark it, like its Kill and No Kill buttons.
    if (ev.singleAward) {
      const r = await ctx.run((db) => setSingleOutcome(db, actor, ctx.guild, ev, sub === "kill" ? "kill" : "no_kill"));
      await interaction.reply({
        content: r.changed
          ? `${sub === "kill" ? "☠️" : "🚫"} **${ev.title}** was marked **${r.word}** by ${actor.name}${r.from ? ` (was ${r.from})` : ""}. Everyone on its attendance gets the ${r.word} award.${r.read ? " Reading who is in voice…" : ""}`
          : `**${ev.title}** is already marked ${r.word}.`,
        flags: r.changed ? undefined : MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
      await onChange?.(ev.id, r.read);
      return;
    }
  }
  if (sub === "nokill") {
    const r = await ctx.run((db) => recordNoKill(db, actor, ctx.guild, ev));
    await interaction.reply({ content: `🚫 ${checkpointLabel(r.tick)} recorded at **${ev.title}** by ${actor.name}. Reading who is in voice…`, allowedMentions: { parse: [] } });
    await onChange?.(ev.id, true);
    return;
  }
  if (sub === "kill") {
    const r = await ctx.run((db) => recordKill(db, actor, ctx.guild, ev, interaction.options.getString("mob")));
    await interaction.reply({ content: `☠️ ${checkpointLabel(r.tick, r.mobName)} recorded at **${ev.title}** by ${actor.name}. Reading who is in voice…`, allowedMentions: { parse: [] } });
    await onChange?.(ev.id, true);
    return;
  }
  if (sub === "end") {
    const r = await ctx.run((db) => controlRaid(db, actor, ctx.guild, ev.id, "end"));
    await interaction.reply({ content: raidControlMessage("end", r, actor.name), allowedMentions: { parse: [] } });
    // A final check: read voice for it now, before people leave.
    await onChange?.(ev.id, !!r.final);
    return;
  }
  const r = await ctx.run((db) => changeEventType(db, actor, ctx.guild, ev, interaction.options.getString("type", true)));
  await interaction.reply({ content: `🔁 **${ev.title}** is now a **${r.type.name}**${r.from ? ` (was ${r.from})` : ""}, changed by ${actor.name}.`, allowedMentions: { parse: [] } });
  await onChange?.(ev.id);
}

export async function autocompleteEventType(ctx: BotContext, interaction: AutocompleteInteraction) {
  if (interaction.options.getSubcommandGroup() === "item") return autocompleteEventItem(ctx, interaction);
  if (interaction.options.getSubcommandGroup() === "bonus") {
    if (!interaction.channelId || !canSetBonus(ctx.guild, ctx.actorFor(interaction.member as GuildMember).access)) return interaction.respond([]);
    const found = await ctx.run(async (db) => {
      const ev = await eventForChannel(db, interaction.channelId!);
      return ev && !["archived", "cancelled"].includes(ev.status) ? { ev, checks: await bonusChecks(db, ev) } : null;
    });
    if (!found) return interaction.respond([]);
    return interaction.respond(bonusCheckChoices(found.checks, found.ev.bonuses[ALL_CHECKS] ?? null, String(interaction.options.getFocused()), ctx.guild.timezone, interaction.options.getSubcommand() === "remove"));
  }
  if (interaction.options.getSubcommand() === "kill") {
    const mobs = await ctx.run((db) => suggestMobs(db, String(interaction.options.getFocused())));
    return interaction.respond(mobs.map((m) => ({ name: m.name.slice(0, 100), value: m.name.slice(0, 100) })));
  }
  const rows = await ctx.run((db) => suggestEventTypes(db, String(interaction.options.getFocused())));
  return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
}
