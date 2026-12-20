import { EmbedBuilder, MessageFlags, SlashCommandBuilder, type AutocompleteInteraction, type ChatInputCommandInteraction, type GuildMember } from "discord.js";
import { changeEventType, checkpointLabel, EVENT_LIST_HOURS, eventForChannel, recordKill, suggestEventTypes, suggestMobs, upcomingList, UserError } from "@tn/core";
import type { BotContext } from "../context";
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
          .addIntegerOption((o) => o.setName("cost").setDescription("What the winner spent on it (the winning bid), if your guild records it").setMinValue(0).setMaxValue(100000)),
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
    const when = e.status === "live" ? "🔴 Live now" : `${t(e.startAt, "t")} (${t(e.startAt, "R")})`;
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
  if (!ev) throw new UserError(`Use /event ${sub} in the event's channel or its discussion thread.`);
  if (sub === "kill") {
    const r = await ctx.run((db) => recordKill(db, actor, ctx.guild, ev, interaction.options.getString("mob")));
    await interaction.reply({ content: `☠️ ${checkpointLabel(r.tick, r.mobName)} recorded at **${ev.title}** by ${actor.name}. Reading who is in voice…`, allowedMentions: { parse: [] } });
    await onChange?.(ev.id, true);
    return;
  }
  const r = await ctx.run((db) => changeEventType(db, actor, ctx.guild, ev, interaction.options.getString("type", true)));
  await interaction.reply({ content: `🔁 **${ev.title}** is now a **${r.type.name}**${r.from ? ` (was ${r.from})` : ""}, changed by ${actor.name}.`, allowedMentions: { parse: [] } });
  await onChange?.(ev.id);
}

export async function autocompleteEventType(ctx: BotContext, interaction: AutocompleteInteraction) {
  if (interaction.options.getSubcommandGroup() === "item") return autocompleteEventItem(ctx, interaction);
  if (interaction.options.getSubcommand() === "kill") {
    const mobs = await ctx.run((db) => suggestMobs(db, String(interaction.options.getFocused())));
    return interaction.respond(mobs.map((m) => ({ name: m.name.slice(0, 100), value: m.name.slice(0, 100) })));
  }
  const rows = await ctx.run((db) => suggestEventTypes(db, String(interaction.options.getFocused())));
  return interaction.respond(rows.map((r) => ({ name: r.name.slice(0, 100), value: r.name.slice(0, 100) })));
}
