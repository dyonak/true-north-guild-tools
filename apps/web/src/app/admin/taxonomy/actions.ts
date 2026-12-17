"use server";

import {
  addCatalogEntry,
  addClassGroup,
  addKeyEntry,
  saveEventType,
  setClassGroup,
  setEventTypeActive,
  updateCatalogEntry,
  updateClassGroup,
  updateKeyEntry,
  UserError,
  type CatalogKind,
} from "@tn/core";
import { readCap, readRoleSlots } from "@/lib/event-form";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireOfficer } from "@/lib/viewer";
import { scoped } from "@/lib/site";

const CATS = ["crafting", "gathering", "refining", "utility"] as const;
type Cat = (typeof CATS)[number];

function kind(fd: FormData): CatalogKind {
  const k = str(fd, "kind");
  if (k !== "class" && k !== "race" && k !== "skill") throw new UserError("Unknown list.");
  return k;
}
function category(fd: FormData): Cat | undefined {
  const c = str(fd, "category");
  return CATS.includes(c as Cat) ? (c as Cat) : undefined;
}

export async function addEntryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const row = await scoped((db) => addCatalogEntry(db, v.actor, kind(fd), str(fd, "name") ?? "", category(fd)));
    return `Added ${row.name}.`;
  }, ["/"]);
}

export async function updateEntryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = Number(str(fd, "id"));
    const active = str(fd, "active");
    await scoped((db) => updateCatalogEntry(db, v.actor, kind(fd), id, {
      name: str(fd, "name"),
      category: category(fd),
      active: active === undefined ? undefined : active === "1",
    }));
    return "Saved.";
  }, ["/"]);
}

export async function addKeyEntryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const row = await scoped((db) => addKeyEntry(db, v.actor, {
      name: str(fd, "name") ?? "",
      wikiUrl: str(fd, "wikiUrl") ?? "",
      description: str(fd, "description") ?? "",
      isRaid: fd.get("isRaid") === "on",
    }));
    return `Added ${row.name}.`;
  }, ["/"]);
}

export async function updateKeyEntryAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = Number(str(fd, "id"));
    const active = str(fd, "active");
    // The edit form always sends "fields"; the retire button sends only "active".
    const editing = fd.has("fields");
    await scoped((db) => updateKeyEntry(db, v.actor, id, {
      name: editing ? str(fd, "name") : undefined,
      wikiUrl: editing ? str(fd, "wikiUrl") : undefined,
      description: editing ? str(fd, "description") : undefined,
      isRaid: editing ? fd.get("isRaid") === "on" : undefined,
      active: active === undefined ? undefined : active === "1",
    }));
    return "Saved.";
  }, ["/"]);
}

// ---------------------------------------------------------------------------
// Event roles (class groups) and event types
// ---------------------------------------------------------------------------

export async function addClassGroupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const row = await scoped((db) => addClassGroup(db, v.actor, str(fd, "name") ?? ""));
    return `Added the role ${row.name}.`;
  }, ["/"]);
}

export async function updateClassGroupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = Number(str(fd, "id"));
    const op = str(fd, "op");
    await scoped((db) =>
      updateClassGroup(db, v.actor, id, op === "retire" ? { active: false } : op === "restore" ? { active: true } : op === "default" ? { isDefault: true } : { name: str(fd, "name") }),
    );
    return "Saved.";
  }, ["/"]);
}

export async function setClassGroupAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const g = str(fd, "groupId");
    await scoped((db) => setClassGroup(db, v.actor, Number(str(fd, "classId")), g ? Number(g) : null));
    return "Saved.";
  }, ["/"]);
}

export async function saveEventTypeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = str(fd, "id");
    const op = str(fd, "op");
    if (id && (op === "retire" || op === "restore")) {
      await scoped((db) => setEventTypeActive(db, v.actor, Number(id), op === "restore"));
      return "Saved.";
    }
    const row = await scoped((db) =>
      saveEventType(db, v.actor, id ? Number(id) : null, {
        name: str(fd, "name") ?? "",
        description: str(fd, "description"),
        roleSlots: readRoleSlots(fd),
        signupCap: readCap(fd),
      }),
    );
    return id ? `Saved ${row.name}.` : `Added ${row.name}.`;
  }, ["/"]);
}
