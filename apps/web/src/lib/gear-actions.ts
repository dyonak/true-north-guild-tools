"use server";

import { redirect } from "next/navigation";
import { loadConfig } from "@tn/config";
import { createGearSet, deleteGearSet, queueGearShare, renameGearSet, setGearEnchant, setGearSlot, UserError, type GearItem } from "@tn/core";
import { guildSiteUrl, platformDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { shareChannelsFor, type ShareChannel } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireGearSets } from "@/lib/viewer";

const PATHS = ["/"];

function int(fd: FormData, key: string, what: string) {
  const n = Number(str(fd, key));
  if (!Number.isInteger(n) || n <= 0) throw new UserError(`Missing ${what}.`);
  return n;
}

/**
 * Puts an item in a gear slot or empties it (called directly by the gear set
 * page, which shows the result at once). setId null is the Default set.
 */
export async function setGearSlotAction(input: { characterId: number; setId: number | null; slot: string; itemId: number | null }): Promise<{ error: string } | { setId: number; item: GearItem | null }> {
  let result: { setId: number; item: GearItem | null } | undefined;
  const state = await runAction(async () => {
    const v = await requireGearSets();
    result = await scoped((db) => setGearSlot(db, v.actor, input));
  }, PATHS);
  return result && !state.error ? result : { error: state.error ?? "Something went wrong." };
}

/** Puts an enchant on the item in a gear slot, or takes it off (enchant null). */
export async function setGearEnchantAction(input: { characterId: number; setId: number | null; slot: string; enchant: string | null }): Promise<{ error: string } | { enchant: string | null }> {
  let result: { enchant: string | null } | undefined;
  const state = await runAction(async () => {
    const v = await requireGearSets();
    result = await scoped((db) => setGearEnchant(db, v.actor, input));
  }, PATHS);
  return result && !state.error ? result : { error: state.error ?? "Something went wrong." };
}

/** New gear set: named, empty or starting from the Default set. Opens the new set. */
export async function createGearSetAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let to: string | undefined;
  const state = await runAction(async () => {
    const v = await requireGearSets();
    const characterId = int(fd, "characterId", "character");
    const set = await scoped((db) => createGearSet(db, v.actor, { characterId, name: str(fd, "name") ?? "", copyDefault: str(fd, "start") === "default" }));
    to = `/gear/${characterId}?set=${set.id}`;
    return `Added ${set.name}.`;
  }, PATHS);
  if (to && !state.error) redirect(to);
  return state;
}

export async function renameGearSetAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireGearSets();
    const set = await scoped((db) => renameGearSet(db, v.actor, { characterId: int(fd, "characterId", "character"), setId: int(fd, "setId", "gear set"), name: str(fd, "name") ?? "" }));
    return `Renamed to ${set.name}.`;
  }, PATHS);
}

export async function deleteGearSetAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let to: string | undefined;
  const state = await runAction(async () => {
    const v = await requireGearSets();
    const characterId = int(fd, "characterId", "character");
    await scoped((db) => deleteGearSet(db, v.actor, { characterId, setId: int(fd, "setId", "gear set") }));
    to = `/gear/${characterId}`;
  }, PATHS);
  if (to && !state.error) redirect(to);
  return state;
}

/** The Discord channels the signed-in person can share a gear set into (asked for when the Share dialog opens). */
export async function gearShareChannelsAction(): Promise<{ error: string } | { channels: ShareChannel[] }> {
  try {
    const v = await requireGearSets();
    return { channels: await shareChannelsFor(v.guild, v.discordId) };
  } catch (err) {
    if (err && typeof err === "object" && "digest" in err) throw err;
    console.error(err);
    return { error: "Discord's channel list couldn't be read just now. Try again in a minute." };
  }
}

/** Queues a gear set to be posted by the bot in a channel the person can send to. */
export async function shareGearSetAction(input: { characterId: number; setId: number | null; channelId: string }): Promise<{ error: string } | { ok: string }> {
  const state = await runAction(async () => {
    const v = await requireGearSets();
    let channels: ShareChannel[];
    try {
      channels = await shareChannelsFor(v.guild, v.discordId);
    } catch (err) {
      console.error(err);
      throw new UserError("Discord's channel list couldn't be read just now. Try again in a minute.");
    }
    const channel = channels.find((c) => c.id === input.channelId);
    if (!channel) throw new UserError("You can't send messages in that channel. Pick another.");
    const siteUrl = await guildSiteUrl(platformDb(), v.guild, loadConfig());
    await scoped((db) => queueGearShare(db, v.actor, { characterId: input.characterId, setId: input.setId, channelId: channel.id, siteUrl }));
    return `Sent to #${channel.name}. It shows up there in a few seconds.`;
  });
  return state.error ? { error: state.error } : { ok: state.ok ?? "Sent." };
}
