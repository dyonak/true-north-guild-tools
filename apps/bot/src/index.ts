import { Client, Events, GatewayIntentBits, MessageFlags, Partials, type Interaction } from "discord.js";
import { loadConfig } from "@tn/config";
import { UserError } from "@tn/core";
import { closeDb, getDb } from "@tn/db";
import { startAuditFeed } from "./audit-feed";
import { autocompleteCharacter, characterCommand, handleCharacter } from "./commands/character";
import { autocompleteWho, handleWho, handleWhoSelect, whoCommand, WHO_SELECT_ID } from "./commands/who";
import { BotContext } from "./context";
import { log } from "./log";
import { fullSync, registerSync } from "./sync";

const config = loadConfig();
const db = getDb();

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // privileged: enable "Server Members Intent" in the developer portal
    GatewayIntentBits.GuildMessages, // message author and time only, for "last seen"; no message content
    GatewayIntentBits.GuildVoiceStates, // used from Phase 3 for attendance snapshots
  ],
  partials: [Partials.GuildMember],
});

const ctx = new BotContext(client, config, db);
const commands = [characterCommand, whoCommand];

client.once(Events.ClientReady, async (c) => {
  log.info(`Logged in as ${c.user.tag}`);
  try {
    const guild = await ctx.guild();
    await guild.commands.set(commands.map((cmd) => cmd.toJSON()));
    log.info(`Registered ${commands.length} slash commands in ${guild.name}`);
    await fullSync(ctx);
  } catch (err) {
    log.error("Startup failed", err);
  }
  startAuditFeed(ctx);
});

registerSync(ctx);

client.on(Events.InteractionCreate, async (interaction: Interaction) => {
  if (!interaction.inCachedGuild() || interaction.guildId !== config.discord.guildId) return;
  try {
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "character") await autocompleteCharacter(ctx, interaction);
      else if (interaction.commandName === "who") await autocompleteWho(ctx, interaction);
      return;
    }
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "character") await handleCharacter(ctx, interaction);
      else if (interaction.commandName === "who") await handleWho(ctx, interaction);
      return;
    }
    if (interaction.isStringSelectMenu() && interaction.customId === WHO_SELECT_ID) {
      await handleWhoSelect(ctx, interaction);
    }
  } catch (err) {
    if (interaction.isAutocomplete()) {
      log.error("Autocomplete failed", err);
      return interaction.respond([]).catch(() => {});
    }
    const message = err instanceof UserError ? err.message : "Something went wrong. The error was logged.";
    if (!(err instanceof UserError)) log.error(`Interaction ${interaction.id} failed`, err);
    if (interaction.isRepliable()) {
      const payload = { content: message, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } } as const;
      await (interaction.replied || interaction.deferred ? interaction.followUp(payload) : interaction.reply(payload)).catch(() => {});
    }
  }
});

async function shutdown(signal: string) {
  log.info(`${signal} received, shutting down`);
  await client.destroy();
  await closeDb();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

await client.login(config.discord.token);
