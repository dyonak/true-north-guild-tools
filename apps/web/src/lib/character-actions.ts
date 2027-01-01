"use server";

import {
  addCharacterKey,
  createCharacter,
  deleteCharacter,
  removeCharacterKey,
  removeCharacterSkill,
  setCharacterSkill,
  updateCharacter,
  UserError,
} from "@tn/core";
import { optInt, runAction, str, type ActionState } from "@/lib/action";
import { requireMember } from "@/lib/viewer";
import { scoped } from "@/lib/site";

const PATHS = ["/"];

function id(fd: FormData, key = "id") {
  const n = Number(str(fd, key));
  if (!Number.isInteger(n) || n <= 0) throw new UserError("Missing character.");
  return n;
}

/** Reads a field the character form requires. Returns undefined when the field wasn't sent. */
function requiredInt(fd: FormData, key: string, label: string): number | undefined {
  const n = optInt(fd, key);
  if (n === null) throw new UserError(`${label} is required.`);
  return n;
}

export async function createCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const level = requiredInt(fd, "level", "Level");
    const classId = requiredInt(fd, "classId", "Class");
    const raceId = requiredInt(fd, "raceId", "Race");
    if (level === undefined) throw new UserError("Level is required.");
    if (classId === undefined) throw new UserError("Class is required.");
    if (raceId === undefined) throw new UserError("Race is required.");
    const isOriginalOwner = fd.get("isOriginalOwner") === "on";
    const originalOwner = isOriginalOwner ? null : str(fd, "originalOwner");
    if (!isOriginalOwner && !originalOwner) throw new UserError("Enter the original owner's Discord handle.");
    const c = await scoped((db) => createCharacter(db, v.actor, {
      name: [str(fd, "name"), str(fd, "lastName")].filter(Boolean).join(" "),
      level,
      classId,
      raceId,
      memberId: str(fd, "memberId") || undefined,
      originalOwner,
    }));
    return `Added ${c.name}.`;
  }, PATHS);
}

export async function updateCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    // Only the fields sent are changed, so the card can save one field at a time.
    // The name has its own form (renameCharacterAction).
    const c = await scoped((db) => updateCharacter(db, v.actor, id(fd), {
      level: requiredInt(fd, "level", "Level"),
      classId: requiredInt(fd, "classId", "Class"),
      raceId: requiredInt(fd, "raceId", "Race"),
      memberId: str(fd, "memberId") || undefined,
      originalOwner: fd.has("originalOwner") ? str(fd, "originalOwner") || null : undefined,
    }));
    return `Saved ${c.name}.`;
  }, PATHS);
}

/** Changes a character's first and last name (the owner, or an officer). */
export async function renameCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const name = [str(fd, "name"), str(fd, "lastName")].filter(Boolean).join(" ");
    const c = await scoped((db) => updateCharacter(db, v.actor, id(fd), { name }));
    return `Renamed to ${c.name}.`;
  }, PATHS);
}

export async function deleteCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const c = await scoped((db) => deleteCharacter(db, v.actor, id(fd)));
    return `Removed ${c.name}.`;
  }, PATHS);
}

export async function setSkillAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const skillId = optInt(fd, "skillId");
    const value = optInt(fd, "value");
    if (!skillId) throw new UserError("Pick a skill.");
    if (value === null || value === undefined) throw new UserError("Enter a value.");
    const r = await scoped((db) => setCharacterSkill(db, v.actor, id(fd), skillId, value));
    return `${r.skill} set to ${r.value}.`;
  }, PATHS);
}

export async function removeSkillAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const skillId = optInt(fd, "skillId");
    if (!skillId) throw new UserError("Pick a skill.");
    const r = await scoped((db) => removeCharacterSkill(db, v.actor, id(fd), skillId));
    return `Removed ${r.skill}.`;
  }, PATHS);
}

export async function addKeyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const keyId = optInt(fd, "keyId");
    if (!keyId) throw new UserError("Pick a key.");
    const r = await scoped((db) => addCharacterKey(db, v.actor, id(fd), keyId));
    return `Added ${r.key}.`;
  }, PATHS);
}

export async function removeKeyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const keyId = optInt(fd, "keyId");
    if (!keyId) throw new UserError("Pick a key.");
    const r = await scoped((db) => removeCharacterKey(db, v.actor, id(fd), keyId));
    return `Removed ${r.key}.`;
  }, PATHS);
}
