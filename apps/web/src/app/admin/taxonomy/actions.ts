"use server";

import { addCatalogEntry, addKeyEntry, updateCatalogEntry, updateKeyEntry, UserError, type CatalogKind } from "@tn/core";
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
