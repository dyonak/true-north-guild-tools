"use server";

import {
  addCatalogEntry,
  addClassGroup,
  addKeyEntry,
  addMob,
  getMob,
  lookupItems,
  lookupMobLoot,
  recordLootItems,
  saveItemInfo,
  saveEventType,
  saveMobLoot,
  setClassGroup,
  setEventTypeActive,
  updateCatalogEntry,
  updateClassGroup,
  updateKeyEntry,
  updateMob,
  upgradeMob,
  startItemImport,
  stopItemImport,
  UserError,
  type CatalogKind,
} from "@tn/core";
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
        requiresMob: fd.get("requiresMob") === "on",
      }),
    );
    return id ? `Saved ${row.name}.` : `Added ${row.name}.`;
  }, ["/"]);
}

// ---------------------------------------------------------------------------
// Mobs
// ---------------------------------------------------------------------------

/**
 * Reads loot from the wiki and stores it, adds the loot to the item list, and
 * reads each new item's stats from its own wiki page. Returns a sentence for the officer.
 */
async function readLoot(actor: Parameters<typeof saveMobLoot>[1], id: number, name: string, wikiUrl: string, refresh = false) {
  const result = await lookupMobLoot(wikiUrl);
  await scoped((db) => saveMobLoot(db, actor, id, result));
  if ("error" in result) return `Saved ${name}, but its loot couldn't be read: ${result.error}`;
  const toRead = await scoped((db) => recordLootItems(db, actor, name, result.loot, { refresh, mobId: id }));
  const read = await lookupItems(toRead);
  await scoped(async (db) => {
    for (const r of read) await saveItemInfo(db, r.item.id, r.result);
  });
  const failed = read.filter((r) => "error" in r.result).length;
  const n = result.loot.length;
  return `Saved ${name} with ${n} loot item${n === 1 ? "" : "s"} from the wiki${read.length ? `; read stats for ${read.length - failed} item${read.length - failed === 1 ? "" : "s"}` : ""}${failed ? ` (${failed} couldn't be read)` : ""}.`;
}

function hours(fd: FormData, key: string): number | null {
  const v = str(fd, key);
  if (!v) return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UserError("Respawn and variance must be numbers of hours.");
  return n;
}

function readTimer(fd: FormData) {
  return { respawnHours: hours(fd, "respawnHours"), varianceHours: hours(fd, "varianceHours") };
}

export async function addMobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const mob = await scoped((db) => addMob(db, v.actor, { name: str(fd, "name") ?? "", wikiUrl: str(fd, "wikiUrl") ?? null, timer: readTimer(fd) }));
    if (!mob.wikiUrl) return `Added ${mob.name}.`;
    return readLoot(v.actor, mob.id, mob.name, mob.wikiUrl);
  }, ["/"]);
}

export async function updateMobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = Number(str(fd, "id"));
    const active = str(fd, "active");
    // The edit form always sends "fields"; the retire button sends only "active".
    const editing = fd.has("fields");
    const { mob, linkChanged } = await scoped((db) =>
      updateMob(db, v.actor, id, {
        name: editing ? (str(fd, "name") ?? "") : undefined,
        wikiUrl: editing ? (str(fd, "wikiUrl") ?? null) : undefined,
        timer: editing ? readTimer(fd) : undefined,
        active: active === undefined ? undefined : active === "1",
      }),
    );
    // Saving re-reads loot when the link changed or loot was never read.
    if (editing && mob.wikiUrl && (linkChanged || !mob.lootFetchedAt || mob.lootError)) return readLoot(v.actor, mob.id, mob.name, mob.wikiUrl);
    return "Saved.";
  }, ["/"]);
}

/** Rescan a mob's loot and zone: Guild Leaders and Guild Admins only. */
export async function refreshMobLootAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    if (!v.access.canManageSystem) throw new UserError("Only Guild Leaders and Guild Admins can rescan.");
    const mob = await scoped((db) => getMob(db, Number(str(fd, "id"))));
    if (!mob) throw new UserError("That mob no longer exists.");
    if (!mob.wikiUrl) throw new UserError(`${mob.name} has no wiki link.`);
    return readLoot(v.actor, mob.id, mob.name, mob.wikiUrl, true);
  }, ["/"]);
}

/** General mob → raid mob. Its loot is read from the wiki right away, like a newly added raid mob. */
export async function upgradeMobAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const mob = await scoped((db) => upgradeMob(db, v.actor, Number(str(fd, "id"))));
    const done = `${mob.name} is now a raid mob. Set its timer under Raids & Events > Raid mobs.`;
    if (!mob.wikiUrl) return done;
    return `${done} ${await readLoot(v.actor, mob.id, mob.name, mob.wikiUrl)}`;
  }, ["/"]);
}

/** Starts or stops the one-time import of the item list from the Miraheze wiki (the bot does the reading). */
export async function itemImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const op = str(fd, "op");
    if (op === "stop") {
      await scoped((db) => stopItemImport(db, v.actor));
      return "Stopped the item import.";
    }
    if (op === "links") {
      await scoped((db) => startItemImport(db, v.actor, "links"));
      return "Started filling in game links. The bot reads the wiki's item list a page of 50 at a time; reload to see progress.";
    }
    await scoped((db) => startItemImport(db, v.actor));
    return "Started. The bot reads the wiki's item list slowly, about one page of 50 items every 10 to 15 seconds; reload to see progress.";
  }, ["/"]);
}
