import type { RESTPostAPIChatInputApplicationCommandsJSONBody } from "discord.js";
import { characterCommand } from "./character";
import { eventCommand } from "./event";
import { itemCommand } from "./item";
import { batphoneCommand, popCommand, todCommand } from "./pop";
import { whoCommand } from "./who";

/**
 * The one command list. Every bot connection, the shared DKPHall bot and any
 * guild's own bot, registers exactly this set, so they stay in feature parity.
 */
export const COMMANDS = [characterCommand, whoCommand, itemCommand, popCommand, todCommand, batphoneCommand, eventCommand];

export function commandPayload(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  return COMMANDS.map((c) => c.toJSON());
}
