"use server";

import {
  createCharacter,
  deleteCharacter,
  removeCharacterSkill,
  setCharacterSkill,
  updateCharacter,
  UserError,
} from "@tn/core";
import { getDb } from "@tn/db";
import { optInt, runAction, str, type ActionState } from "@/lib/action";
import { requireMember } from "@/lib/viewer";

const PATHS = ["/"];

function id(fd: FormData, key = "id") {
  const n = Number(str(fd, key));
  if (!Number.isInteger(n) || n <= 0) throw new UserError("Missing character.");
  return n;
}

export async function createCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const c = await createCharacter(getDb(), v.actor, {
      name: str(fd, "name") ?? "",
      level: optInt(fd, "level") ?? null,
      classId: optInt(fd, "classId") ?? null,
      raceId: optInt(fd, "raceId") ?? null,
      memberId: str(fd, "memberId") || undefined,
      originalOwner: str(fd, "originalOwner") || null,
    });
    return `Added ${c.name}.`;
  }, PATHS);
}

export async function updateCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const c = await updateCharacter(getDb(), v.actor, id(fd), {
      name: str(fd, "name"),
      level: optInt(fd, "level"),
      classId: optInt(fd, "classId"),
      raceId: optInt(fd, "raceId"),
      memberId: str(fd, "memberId") || undefined,
      originalOwner: fd.has("originalOwner") ? str(fd, "originalOwner") || null : undefined,
    });
    return `Saved ${c.name}.`;
  }, PATHS);
}

export async function deleteCharacterAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const c = await deleteCharacter(getDb(), v.actor, id(fd));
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
    const r = await setCharacterSkill(getDb(), v.actor, id(fd), skillId, value);
    return `${r.skill} set to ${r.value}.`;
  }, PATHS);
}

export async function removeSkillAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireMember();
    const skillId = optInt(fd, "skillId");
    if (!skillId) throw new UserError("Pick a skill.");
    const r = await removeCharacterSkill(getDb(), v.actor, id(fd), skillId);
    return `Removed ${r.skill}.`;
  }, PATHS);
}
