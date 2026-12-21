import { ApplicationIntegrationType, InteractionContextType, type RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import { characterCommand } from "./character";
import { dkpCommand } from "./dkp";
import { eventCommand } from "./event";
import { helpCommand } from "./help";
import { itemCommand } from "./item";
import { batphoneCommand, popCommand, todCommand } from "./pop";
import { trackCommand } from "./track";
import { whoCommand } from "./who";

/**
 * The one command list. Every bot connection, the shared DKPHall bot and any
 * guild's own bot, registers exactly this set, so they stay in feature parity.
 */
export const COMMANDS = [characterCommand, whoCommand, itemCommand, popCommand, todCommand, batphoneCommand, eventCommand, dkpCommand, trackCommand, helpCommand];

export function commandPayload(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return COMMANDS.map((c) => c.toJSON());
}

/** Commands members and applicants can also use in a DM with the bot. */
export const DM_COMMANDS = [whoCommand, itemCommand];

/**
 * The DM copies, registered once per bot connection as global commands that
 * show only in DMs with the bot (the server copies stay per server).
 */
export function dmCommandPayload(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return DM_COMMANDS.map((c) => ({
    ...c.toJSON(),
    contexts: [InteractionContextType.BotDM],
    integration_types: [ApplicationIntegrationType.GuildInstall],
  }));
}
