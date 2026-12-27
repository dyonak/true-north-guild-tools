"use server";

import { redirect } from "next/navigation";
import { createGearSet, deleteGearSet, renameGearSet, setGearSlot, UserError, type GearItem } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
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
