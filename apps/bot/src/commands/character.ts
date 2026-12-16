import {
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
} from "discord.js";
import {
  createCharacter,
  deleteCharacter,
  findCharacterByName,
  listCatalog,
  listMemberCharacters,
  MAX_LEVEL,
  MAX_SKILL,
  PermissionError,
  removeCharacterSkill,
  setCharacterSkill,
  suggestCharacters,
  updateCharacter,
  UserError,
} from "@tn/core";
import type { BotContext } from "../context";

export const characterCommand = new SlashCommandBuilder()
  .setName("character")
  .setDescription("Manage your characters")
  .addSubcommand((s) =>
    s
      .setName("add")
      .setDescription("Add a character")
      .addStringOption((o) => o.setName("name").setDescription("Character name").setRequired(true).setMaxLength(32))
      .addStringOption((o) => o.setName("class").setDescription("Class").setAutocomplete(true))
      .addStringOption((o) => o.setName("race").setDescription("Race").setAutocomplete(true))
      .addIntegerOption((o) => o.setName("level").setDescription("Level").setMinValue(1).setMaxValue(MAX_LEVEL))
      .addUserOption((o) => o.setName("player").setDescription("Officers: add for someone else")),
  )
  .addSubcommand((s) =>
    s
      .setName("edit")
      .setDescription("Edit a character")
      .addStringOption((o) => o.setName("character").setDescription("Character to edit").setRequired(true).setAutocomplete(true))
      .addStringOption((o) => o.setName("name").setDescription("New name").setMaxLength(32))
      .addStringOption((o) => o.setName("class").setDescription("Class").setAutocomplete(true))
      .addStringOption((o) => o.setName("race").setDescription("Race").setAutocomplete(true))
      .addIntegerOption((o) => o.setName("level").setDescription("Level").setMinValue(1).setMaxValue(MAX_LEVEL))
      .addUserOption((o) => o.setName("player").setDescription("Officers: move to another player")),
  )
  .addSubcommand((s) =>
    s
      .setName("remove")
      .setDescription("Remove a character")
      .addStringOption((o) => o.setName("character").setDescription("Character to remove").setRequired(true).setAutocomplete(true)),
  )
  .addSubcommand((s) =>
    s
      .setName("list")
      .setDescription("List characters and skills")
      .addUserOption((o) => o.setName("player").setDescription("Whose characters (default: yours)")),
  )
  .addSubcommandGroup((g) =>
    g
      .setName("skill")
      .setDescription("Character skills")
      .addSubcommand((s) =>
        s
          .setName("set")
          .setDescription("Set a skill value, e.g. Carpentry 186")
          .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true))
          .addStringOption((o) => o.setName("skill").setDescription("Skill").setRequired(true).setAutocomplete(true))
          .addIntegerOption((o) => o.setName("value").setDescription("Value").setRequired(true).setMinValue(0).setMaxValue(MAX_SKILL)),
      )
      .addSubcommand((s) =>
        s
          .setName("remove")
          .setDescription("Remove a skill from a character")
          .addStringOption((o) => o.setName("character").setDescription("Character").setRequired(true).setAutocomplete(true))
          .addStringOption((o) => o.setName("skill").setDescription("Skill").setRequired(true).setAutocomplete(true)),
      ),
  );

async function characterId(ctx: BotContext, name: string) {
  const c = await ctx.run((db) => findCharacterByName(db, name));
  if (!c) throw new UserError(`No character named "${name}".`);
  return c.id;
}

function describe(c: { name: string; level: number | null; raceName: string | null; className: string | null }) {
  const bits = [c.level ? `level ${c.level}` : null, c.raceName, c.className].filter(Boolean).join(" ");
  return bits ? `**${c.name}** (${bits})` : `**${c.name}**`;
}

export async function handleCharacter(ctx: BotContext, interaction: ChatInputCommandInteraction) {
  const member = interaction.member as GuildMember;
  const actor = ctx.actorFor(member);
  const group = interaction.options.getSubcommandGroup(false);
  const sub = interaction.options.getSubcommand();
  const opt = interaction.options;
  const reply = (content: string) => interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });

  if (group === "skill") {
    const id = await characterId(ctx, opt.getString("character", true));
    if (sub === "set") {
      const r = await ctx.run((db) => setCharacterSkill(db, actor, id, opt.getString("skill", true), opt.getInteger("value", true)));
      return reply(`Set ${r.skill} to ${r.value}.`);
    }
    const r = await ctx.run((db) => removeCharacterSkill(db, actor, id, opt.getString("skill", true)));
    return reply(`Removed ${r.skill}.`);
  }

  switch (sub) {
    case "add": {
      const player = opt.getUser("player");
      const c = await ctx.run((db) => createCharacter(db, actor, {
        name: opt.getString("name", true),
        className: opt.getString("class") ?? undefined,
        raceName: opt.getString("race") ?? undefined,
        level: opt.getInteger("level") ?? undefined,
        memberId: player?.id,
      }));
      return reply(`Added ${describe(c)}${player && player.id !== member.id ? ` for ${c.memberName}` : ""}.`);
    }
    case "edit": {
      const id = await characterId(ctx, opt.getString("character", true));
      const player = opt.getUser("player");
      const c = await ctx.run((db) => updateCharacter(db, actor, id, {
        name: opt.getString("name") ?? undefined,
        className: opt.getString("class") ?? undefined,
        raceName: opt.getString("race") ?? undefined,
        level: opt.getInteger("level") ?? undefined,
        memberId: player?.id,
      }));
      return reply(`Saved ${describe(c)}, played by ${c.memberName}.`);
    }
    case "remove": {
      const id = await characterId(ctx, opt.getString("character", true));
      const c = await ctx.run((db) => deleteCharacter(db, actor, id));
      return reply(`Removed **${c.name}**.`);
    }
    case "list": {
      if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use this.");
      const user = opt.getUser("player") ?? interaction.user;
      const chars = await ctx.run((db) => listMemberCharacters(db, user.id));
      if (!chars.length) {
        return reply(user.id === interaction.user.id ? "You have no characters yet. Add one with `/character add`." : "No characters on the roster.");
      }
      const embed = new EmbedBuilder().setTitle(`Characters: ${chars[0]!.memberName}`).setColor(0x2b6cb0);
      for (const c of chars.slice(0, 25)) {
        const skillText = c.skills.length ? c.skills.map((s) => `${s.skillName} ${s.value}`).join(", ") : "No skills entered";
        embed.addFields({ name: [c.name, c.level ? `${c.level}` : null, c.raceName, c.className].filter(Boolean).join(" · "), value: skillText.slice(0, 1024) });
      }
      return interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
  }
}

export async function autocompleteCharacter(ctx: BotContext, interaction: AutocompleteInteraction) {
  const focused = interaction.options.getFocused(true);
  const text = String(focused.value).toLowerCase();
  const member = interaction.member as GuildMember;
  if (focused.name === "character") {
    const rows = await ctx.run((db) => suggestCharacters(db, ctx.actorFor(member), text));
    const isOfficer = ctx.actorFor(member).access?.isOfficer;
    return interaction.respond(rows.map((r) => ({ name: isOfficer ? `${r.name} (${r.memberName})` : r.name, value: r.name })));
  }
  const catalog = await ctx.run((db) => listCatalog(db));
  const list =
    focused.name === "class"
      ? catalog.classes.map((c) => c.name)
      : focused.name === "race"
        ? catalog.races.map((r) => r.name)
        : focused.name === "skill"
          ? catalog.skills.map((s) => s.name)
          : [];
  const starts = list.filter((n) => n.toLowerCase().startsWith(text));
  const contains = list.filter((n) => !n.toLowerCase().startsWith(text) && n.toLowerCase().includes(text));
  return interaction.respond([...starts, ...contains].slice(0, 25).map((n) => ({ name: n, value: n })));
}
