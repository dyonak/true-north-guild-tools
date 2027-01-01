import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import {
  characterKeys,
  characterSkills,
  characters,
  classes,
  eventLoot,
  eventTicks,
  events,
  keys,
  members,
  races,
  skills,
  tickAttendance,
  type Tx,
} from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError, isUniqueViolation } from "./errors";

export const MAX_LEVEL = 60;
export const MAX_SKILL = 300;
// A first name, and an optional last name (surname): plain letters, capital first.
const FIRST_NAME_RE = /^[A-Z][A-Za-z]{2,31}$/;
const LAST_NAME_RE = /^[A-Z][A-Za-z]{1,31}$/;

// ---------------------------------------------------------------------------
// Catalog
// ---------------------------------------------------------------------------

export type CatalogKind = "class" | "race" | "skill";
const catalogTable = { class: classes, race: races, skill: skills } as const;

export async function listCatalog(db: Tx, { includeInactive = false } = {}) {
  const where = <T extends typeof classes | typeof races | typeof skills>(t: T) =>
    includeInactive ? undefined : eq(t.active, true);
  const [c, r, s, k] = await Promise.all([
    db.select().from(classes).where(where(classes)).orderBy(asc(classes.name)),
    db.select().from(races).where(where(races)).orderBy(asc(races.name)),
    db.select().from(skills).where(where(skills)).orderBy(asc(skills.category), asc(skills.name)),
    db.select().from(keys).where(includeInactive ? undefined : eq(keys.active, true)).orderBy(asc(keys.name)),
  ]);
  return { classes: c, races: r, skills: s, keys: k };
}

// ---------------------------------------------------------------------------
// Keys catalog
// ---------------------------------------------------------------------------

/** Trims and checks a key's optional wiki link. Blank means no link. Only http(s) links are allowed. */
export function cleanWikiUrl(raw: string | null | undefined): string | null {
  const v = raw?.trim() ?? "";
  if (!v) return null;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    throw new UserError("The wiki link must be a full web address, starting with https://.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UserError("The wiki link must start with https:// or http://.");
  }
  if (v.length > 500) throw new UserError("The wiki link is too long.");
  return url.toString();
}

function cleanCatalogName(name: string) {
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2 || clean.length > 60) throw new UserError("Names must be 2 to 60 characters.");
  return clean;
}

export const MAX_KEY_DESCRIPTION = 300;

function cleanKeyDescription(raw: string | null | undefined): string {
  const v = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!v) throw new UserError("A key needs a description.");
  if (v.length > MAX_KEY_DESCRIPTION) throw new UserError(`Descriptions can be at most ${MAX_KEY_DESCRIPTION} characters.`);
  return v;
}

export interface KeyInput {
  name: string;
  /** Optional; blank or missing means the key has no wiki link. */
  wikiUrl?: string | null;
  description: string;
  isRaid?: boolean;
}

export async function addKeyEntry(db: Tx, actor: Actor, input: KeyInput) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the key list.");
  const name = cleanCatalogName(input.name);
  const wikiUrl = cleanWikiUrl(input.wikiUrl);
  const description = cleanKeyDescription(input.description);
  const isRaid = input.isRaid ?? false;
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(keys).where(sql`lower(${keys.name}) = lower(${name})`);
    if (existing) {
      if (existing.active) throw new UserError(`${name} already exists.`);
      const [row] = await tx.update(keys).set({ active: true, wikiUrl, description, isRaid }).where(eq(keys.id, existing.id)).returning();
      await recordAudit(tx, actor, {
        type: "roster",
        action: "key.restored",
        summary: `${actor.name} restored key ${existing.name}`,
        entityType: "key",
        entityId: existing.id,
        after: row,
      });
      return row!;
    }
    const [row] = await tx.insert(keys).values({ name, wikiUrl, description, isRaid }).returning();
    await recordAudit(tx, actor, {
      type: "roster",
      action: "key.added",
      summary: `${actor.name} added ${isRaid ? "raid key" : "key"} ${name}`,
      entityType: "key",
      entityId: row!.id,
      after: row,
    });
    return row!;
  });
}

export async function updateKeyEntry(db: Tx,
  actor: Actor,
  id: number,
  patch: { name?: string; wikiUrl?: string | null; description?: string; isRaid?: boolean; active?: boolean },
) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the key list.");
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(keys).where(eq(keys.id, id));
    if (!existing) throw new UserError("That key no longer exists.");
    const set: Partial<typeof keys.$inferInsert> = {};
    if (patch.name !== undefined) {
      const name = cleanCatalogName(patch.name);
      if (name !== existing.name) set.name = name;
    }
    if (patch.wikiUrl !== undefined) {
      const wikiUrl = cleanWikiUrl(patch.wikiUrl);
      if (wikiUrl !== existing.wikiUrl) set.wikiUrl = wikiUrl;
    }
    if (patch.description !== undefined) {
      const description = cleanKeyDescription(patch.description);
      if (description !== existing.description) set.description = description;
    }
    if (patch.isRaid !== undefined && patch.isRaid !== existing.isRaid) set.isRaid = patch.isRaid;
    if (patch.active !== undefined && patch.active !== existing.active) set.active = patch.active;
    if (Object.keys(set).length === 0) return existing;
    try {
      await tx.update(keys).set(set).where(eq(keys.id, id));
    } catch (err) {
      if (isUniqueViolation(err)) throw new UserError(`${set.name} already exists.`);
      throw err;
    }
    const verb = set.active === false ? "retired" : set.active === true ? "restored" : "edited";
    await recordAudit(tx, actor, {
      type: "roster",
      action: `key.${verb}`,
      summary: `${actor.name} ${verb} key ${existing.name}${set.name ? ` → ${set.name}` : ""}`,
      entityType: "key",
      entityId: id,
      before: Object.fromEntries(Object.keys(set).map((k) => [k, (existing as Record<string, unknown>)[k]])),
      after: set,
    });
    return { ...existing, ...set };
  });
}

async function findByName<T extends typeof classes | typeof races | typeof skills>(db: Tx, table: T, name: string) {
  const [row] = await db
    .select()
    .from(table as typeof classes)
    .where(sql`lower(${table.name}) = lower(${name.trim()})`);
  return row as (T["$inferSelect"] & { active: boolean }) | undefined;
}

export async function resolveCatalog(db: Tx, kind: CatalogKind, name: string) {
  const row = await findByName(db, catalogTable[kind], name);
  if (!row || !row.active) throw new UserError(`Unknown ${kind} "${name}".`);
  return row;
}

export async function addCatalogEntry(db: Tx,
  actor: Actor,
  kind: CatalogKind,
  name: string,
  category?: "crafting" | "gathering" | "refining" | "utility",
) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the class, race, and skill lists.");
  const clean = name.trim().replace(/\s+/g, " ");
  if (clean.length < 2 || clean.length > 60) throw new UserError("Names must be 2 to 60 characters.");
  if (kind === "skill" && !category) throw new UserError("A skill needs a category.");
  return db.transaction(async (tx) => {
    const existing = await findByName(tx, catalogTable[kind], clean);
    if (existing) {
      if (existing.active) throw new UserError(`${clean} already exists.`);
      await tx.update(catalogTable[kind] as typeof classes).set({ active: true }).where(eq(catalogTable[kind].id, existing.id));
      await recordAudit(tx, actor, {
        type: "roster",
        action: `${kind}.restored`,
        summary: `${actor.name} restored ${kind} ${existing.name}`,
        entityType: kind,
        entityId: existing.id,
      });
      return existing;
    }
    const [row] =
      kind === "skill"
        ? await tx.insert(skills).values({ name: clean, category: category! }).returning()
        : await tx.insert(catalogTable[kind] as typeof classes).values({ name: clean }).returning();
    await recordAudit(tx, actor, {
      type: "roster",
      action: `${kind}.added`,
      summary: `${actor.name} added ${kind} ${clean}`,
      entityType: kind,
      entityId: row!.id,
      after: row,
    });
    return row!;
  });
}

export async function updateCatalogEntry(db: Tx,
  actor: Actor,
  kind: CatalogKind,
  id: number,
  patch: { name?: string; active?: boolean; category?: "crafting" | "gathering" | "refining" | "utility" },
) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change the class, race, and skill lists.");
  const table = catalogTable[kind] as typeof skills;
  return db.transaction(async (tx) => {
    const [existing] = await tx.select().from(table).where(eq(table.id, id));
    if (!existing) throw new UserError(`That ${kind} no longer exists.`);
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) {
      const clean = patch.name.trim().replace(/\s+/g, " ");
      if (clean.length < 2 || clean.length > 60) throw new UserError("Names must be 2 to 60 characters.");
      if (clean !== existing.name) set.name = clean;
    }
    if (patch.active !== undefined && patch.active !== existing.active) set.active = patch.active;
    if (kind === "skill" && patch.category && patch.category !== existing.category) set.category = patch.category;
    if (Object.keys(set).length === 0) return existing;
    try {
      await tx.update(table).set(set).where(eq(table.id, id));
    } catch (err) {
      if (isUniqueViolation(err)) throw new UserError(`${set.name} already exists.`);
      throw err;
    }
    const verb = set.active === false ? "retired" : set.active === true ? "restored" : "renamed";
    await recordAudit(tx, actor, {
      type: "roster",
      action: `${kind}.${verb === "renamed" ? "edited" : verb}`,
      summary: `${actor.name} ${verb === "renamed" ? "edited" : verb} ${kind} ${existing.name}${set.name ? ` → ${set.name}` : ""}`,
      entityType: kind,
      entityId: id,
      before: Object.fromEntries(Object.keys(set).map((k) => [k, (existing as Record<string, unknown>)[k]])),
      after: set,
    });
    return { ...existing, ...set };
  });
}

// ---------------------------------------------------------------------------
// Characters
// ---------------------------------------------------------------------------

const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1);

/**
 * A character's full name: a first name, then an optional last name after one
 * space. The full name is the character's identity, so "Bob Smith", "Bob Jones"
 * and "Bob" are three different characters.
 */
export function normalizeCharacterName(raw: string): string {
  // The game requires each name to start with a capital letter.
  const words = raw.trim().split(/\s+/).map(cap);
  if (words.length > 2 || !FIRST_NAME_RE.test(words[0] ?? "") || (words[1] !== undefined && !LAST_NAME_RE.test(words[1]))) {
    throw new UserError("Character names are a first name of 3 to 32 letters and an optional last name, separated by one space, with no numbers or special characters.");
  }
  return words.join(" ");
}

/** The first and last name inside a full character name. */
export function splitCharacterName(name: string): { first: string; last: string | null } {
  const [first = "", last] = name.trim().split(/\s+/);
  return { first, last: last ?? null };
}

const NOT_AN_OWNER = new Set(["yes", "no", "y", "n", "true", "false", "me", "self", "myself", "n/a", "na", "none", "-"]);

/**
 * Returns the original owner's handle, or null when the value isn't a real
 * handle (blank, or a yes/no answer such as the sign-up sheet's "yes").
 */
export function cleanOriginalOwner(raw: string | null | undefined): string | null {
  const v = raw?.trim().replace(/^@/, "");
  if (!v || NOT_AN_OWNER.has(v.toLowerCase())) return null;
  return v;
}

function checkLevel(level: number | null | undefined) {
  if (level === null || level === undefined) return;
  if (!Number.isInteger(level) || level < 1 || level > MAX_LEVEL) throw new UserError(`Level must be 1 to ${MAX_LEVEL}.`);
}

function requireGuildMember(actor: Actor) {
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can manage characters.");
}

/** Officers manage everyone's characters; anyone else only their own. */
export function canManageCharactersOf(actor: Actor, ownerId: string) {
  return canManage(actor, ownerId);
}

function canManage(actor: Actor, ownerId: string) {
  return actor.access?.isOfficer || actor.discordId === ownerId;
}

const characterView = {
  id: characters.id,
  name: characters.name,
  level: characters.level,
  classId: characters.classId,
  className: classes.name,
  raceId: characters.raceId,
  raceName: races.name,
  memberId: characters.memberId,
  memberName: members.displayName,
  memberUsername: members.username,
  memberStatus: members.status,
  originalOwner: characters.originalOwner,
  updatedAt: characters.updatedAt,
};

export type CharacterView = {
  id: number;
  name: string;
  level: number | null;
  classId: number | null;
  className: string | null;
  raceId: number | null;
  raceName: string | null;
  memberId: string;
  memberName: string;
  memberUsername: string;
  memberStatus: "active" | "departed";
  originalOwner: string | null;
  updatedAt: Date;
};

function characterQuery(db: Tx) {
  return db
    .select(characterView)
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .leftJoin(classes, eq(classes.id, characters.classId))
    .leftJoin(races, eq(races.id, characters.raceId));
}

export async function getCharacter(db: Tx, id: number): Promise<CharacterView | undefined> {
  const [row] = await characterQuery(db).where(eq(characters.id, id));
  return row;
}

/** The character with exactly this full name. */
export async function findCharacterByName(db: Tx, name: string): Promise<CharacterView | undefined> {
  const [row] = await characterQuery(db).where(sql`lower(${characters.name}) = lower(${name.trim().replace(/\s+/g, " ")})`);
  return row;
}

/**
 * The character someone means by a typed name: the full name, or just a first
 * name when only one character has it. A first name that several characters
 * share is refused with their full names, so nobody is picked by guess.
 */
export async function resolveCharacterByName(db: Tx, raw: string): Promise<CharacterView | undefined> {
  const typed = raw.trim().replace(/\s+/g, " ");
  if (!typed) return undefined;
  const exact = await findCharacterByName(db, typed);
  if (exact || typed.includes(" ")) return exact;
  const sameFirst = await characterQuery(db)
    .where(sql`lower(split_part(${characters.name}, ' ', 1)) = lower(${typed})`)
    .orderBy(asc(characters.name))
    .limit(11);
  if (sameFirst.length <= 1) return sameFirst[0];
  const shown = sameFirst.slice(0, 10).map((c) => `${c.name} (${c.memberName})`).join(", ");
  throw new UserError(`More than one character is called ${cap(typed)}: ${shown}${sameFirst.length > 10 ? ", and more" : ""}. Use the full name.`);
}

export async function listMemberCharacters(db: Tx, memberId: string) {
  const rows = await characterQuery(db).where(eq(characters.memberId, memberId)).orderBy(asc(characters.name));
  const skillRows = rows.length
    ? await db
        .select({
          characterId: characterSkills.characterId,
          skillId: skills.id,
          skillName: skills.name,
          category: skills.category,
          value: characterSkills.value,
        })
        .from(characterSkills)
        .innerJoin(skills, eq(skills.id, characterSkills.skillId))
        .innerJoin(characters, eq(characters.id, characterSkills.characterId))
        .where(eq(characters.memberId, memberId))
        .orderBy(asc(skills.name))
    : [];
  const keyRows = rows.length
    ? await db
        .select({
          characterId: characterKeys.characterId,
          keyId: keys.id,
          keyName: keys.name,
          wikiUrl: keys.wikiUrl,
          description: keys.description,
          isRaid: keys.isRaid,
        })
        .from(characterKeys)
        .innerJoin(keys, eq(keys.id, characterKeys.keyId))
        .innerJoin(characters, eq(characters.id, characterKeys.characterId))
        .where(eq(characters.memberId, memberId))
        .orderBy(sql`${keys.isRaid} desc`, asc(keys.name))
    : [];
  return rows.map((c) => ({
    ...c,
    skills: skillRows.filter((s) => s.characterId === c.id),
    keys: keyRows.filter((k) => k.characterId === c.id),
  }));
}

export interface CharacterInput {
  name: string;
  level?: number | null;
  /** Class and race by name (Discord) or id (web). */
  className?: string | null;
  classId?: number | null;
  raceName?: string | null;
  raceId?: number | null;
  /** Defaults to the actor. Officers may set anyone. */
  memberId?: string;
  originalOwner?: string | null;
}

async function resolveClassRace(db: Tx, input: Partial<CharacterInput>) {
  const out: { classId?: number | null; raceId?: number | null } = {};
  if (input.className !== undefined) out.classId = input.className ? (await resolveCatalog(db, "class", input.className)).id : null;
  else if (input.classId !== undefined) out.classId = input.classId ? await checkCatalogId(db, classes, "class", input.classId) : null;
  if (input.raceName !== undefined) out.raceId = input.raceName ? (await resolveCatalog(db, "race", input.raceName)).id : null;
  else if (input.raceId !== undefined) out.raceId = input.raceId ? await checkCatalogId(db, races, "race", input.raceId) : null;
  return out;
}

/** An id from a form must be one of this guild's entries (row-level security hides the rest). */
async function checkCatalogId(db: Tx, table: typeof classes | typeof races, kind: CatalogKind, id: number) {
  const [row] = await db.select({ id: table.id }).from(table).where(eq(table.id, id));
  if (!row) throw new UserError(`Unknown ${kind}.`);
  return row.id;
}

async function nameTakenError(db: Tx, name: string) {
  const other = await findCharacterByName(db, name);
  return new UserError(
    other ? `${other.name} is already on the roster (played by ${other.memberName}).` : `${name} is already on the roster.`,
  );
}

export async function createCharacter(db: Tx, actor: Actor, input: CharacterInput) {
  requireGuildMember(actor);
  const memberId = input.memberId ?? actor.discordId!;
  if (!canManage(actor, memberId)) throw new PermissionError("Only officers can add characters for someone else.");
  const name = normalizeCharacterName(input.name);
  checkLevel(input.level);
  return db.transaction(async (tx) => {
    const [owner] = await tx.select().from(members).where(eq(members.discordId, memberId));
    if (!owner) throw new UserError("That person isn't on the roster yet.");
    const refs = await resolveClassRace(tx, input);
    if (await findCharacterByName(tx, name)) throw await nameTakenError(tx, name);
    let row;
    try {
      [row] = await tx
        .insert(characters)
        .values({
          name,
          level: input.level ?? null,
          classId: refs.classId ?? null,
          raceId: refs.raceId ?? null,
          memberId,
          originalOwner: cleanOriginalOwner(input.originalOwner),
        })
        .returning();
    } catch (err) {
      // Lost a race with someone adding the same name; the transaction is aborted, so no lookup.
      if (isUniqueViolation(err)) throw new UserError(`${name} is already on the roster.`);
      throw err;
    }
    const view = (await getCharacter(tx, row!.id))!;
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.created",
      summary: `${actor.name} added ${describe(view)}${memberId !== actor.discordId ? ` for ${owner.displayName}` : ""}`,
      entityType: "character",
      entityId: row!.id,
      after: snapshot(view),
    });
    return view;
  });
}

export type CharacterPatch = Partial<Omit<CharacterInput, "memberId">> & { memberId?: string };

export async function updateCharacter(db: Tx, actor: Actor, id: number, patch: CharacterPatch) {
  requireGuildMember(actor);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, id);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only edit your own characters.");
    if ((patch.memberId !== undefined && patch.memberId !== current.memberId) && !actor.access?.isOfficer) {
      throw new PermissionError("Only officers can change who plays a character.");
    }
    if (patch.originalOwner !== undefined && cleanOriginalOwner(patch.originalOwner) !== current.originalOwner && !actor.access?.isOfficer) {
      throw new PermissionError("Only officers can change the original owner.");
    }
    const set: Partial<typeof characters.$inferInsert> = {};
    if (patch.name !== undefined) {
      const name = normalizeCharacterName(patch.name);
      if (name !== current.name) set.name = name;
    }
    if (patch.level !== undefined) {
      checkLevel(patch.level);
      if (patch.level !== current.level) set.level = patch.level;
    }
    const refs = await resolveClassRace(tx, patch);
    if (refs.classId !== undefined && refs.classId !== current.classId) set.classId = refs.classId;
    if (refs.raceId !== undefined && refs.raceId !== current.raceId) set.raceId = refs.raceId;
    if (patch.memberId !== undefined && patch.memberId !== current.memberId) {
      const [owner] = await tx.select().from(members).where(eq(members.discordId, patch.memberId));
      if (!owner) throw new UserError("That person isn't on the roster yet.");
      set.memberId = patch.memberId;
    }
    if (patch.originalOwner !== undefined && cleanOriginalOwner(patch.originalOwner) !== current.originalOwner) {
      set.originalOwner = cleanOriginalOwner(patch.originalOwner);
    }
    if (Object.keys(set).length === 0) return current;
    if (set.name) {
      const other = await findCharacterByName(tx, set.name);
      if (other && other.id !== id) throw await nameTakenError(tx, set.name);
    }
    try {
      await tx
        .update(characters)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(characters.id, id));
    } catch (err) {
      if (isUniqueViolation(err)) throw new UserError(`${set.name} is already on the roster.`);
      throw err;
    }
    // Items the character won carry a copy of its name: keep it in step with a rename.
    if (set.name) await tx.update(eventLoot).set({ characterName: set.name }).where(eq(eventLoot.characterId, id));
    const updated = (await getCharacter(tx, id))!;
    const before = snapshot(current);
    const after = snapshot(updated);
    const changedKeys = (Object.keys(after) as (keyof typeof after)[]).filter((k) => before[k] !== after[k]);
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.updated",
      summary: `${actor.name} edited ${current.name}: ${changedKeys
        .map((k) => `${k} ${before[k] ?? "—"} → ${after[k] ?? "—"}`)
        .join(", ")}`,
      entityType: "character",
      entityId: id,
      before: Object.fromEntries(changedKeys.map((k) => [k, before[k]])),
      after: Object.fromEntries(changedKeys.map((k) => [k, after[k]])),
    });
    return updated;
  });
}

export async function deleteCharacter(db: Tx, actor: Actor, id: number) {
  requireGuildMember(actor);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, id);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only remove your own characters.");
    const skillRows = await tx.select().from(characterSkills).where(eq(characterSkills.characterId, id));
    const keyRows = await tx.select({ name: keys.name }).from(characterKeys).innerJoin(keys, eq(keys.id, characterKeys.keyId)).where(eq(characterKeys.characterId, id));
    await tx.delete(characters).where(eq(characters.id, id));
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.deleted",
      summary: `${actor.name} removed ${describe(current)} (played by ${current.memberName})`,
      entityType: "character",
      entityId: id,
      before: { ...snapshot(current), skills: skillRows.map((s) => ({ skillId: s.skillId, value: s.value })), keys: keyRows.map((k) => k.name) },
    });
    return current;
  });
}

export async function setCharacterSkill(db: Tx, actor: Actor, characterId: number, skill: string | number, value: number) {
  requireGuildMember(actor);
  if (!Number.isInteger(value) || value < 0 || value > MAX_SKILL) throw new UserError(`Skill values must be 0 to ${MAX_SKILL}.`);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, characterId);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only edit your own characters.");
    const skillRow =
      typeof skill === "number"
        ? (await tx.select().from(skills).where(eq(skills.id, skill)))[0]
        : await resolveCatalog(tx, "skill", skill);
    if (!skillRow) throw new UserError("Unknown skill.");
    const [old] = await tx
      .select()
      .from(characterSkills)
      .where(and(eq(characterSkills.characterId, characterId), eq(characterSkills.skillId, skillRow.id)));
    if (old?.value === value) return { skill: skillRow.name, value };
    await tx
      .insert(characterSkills)
      .values({ characterId, skillId: skillRow.id, value })
      .onConflictDoUpdate({
        target: [characterSkills.characterId, characterSkills.skillId],
        set: { value, updatedAt: new Date() },
      });
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.skill_set",
      summary: `${actor.name} set ${current.name}'s ${skillRow.name} to ${value}${old ? ` (was ${old.value})` : ""}`,
      entityType: "character",
      entityId: characterId,
      before: old ? { [skillRow.name]: old.value } : undefined,
      after: { [skillRow.name]: value },
    });
    return { skill: skillRow.name, value };
  });
}

export async function removeCharacterSkill(db: Tx, actor: Actor, characterId: number, skill: string | number) {
  requireGuildMember(actor);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, characterId);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only edit your own characters.");
    const skillRow =
      typeof skill === "number"
        ? (await tx.select().from(skills).where(eq(skills.id, skill)))[0]
        : await findByName(tx, skills, skill);
    if (!skillRow) throw new UserError("Unknown skill.");
    const removed = await tx
      .delete(characterSkills)
      .where(and(eq(characterSkills.characterId, characterId), eq(characterSkills.skillId, skillRow.id)))
      .returning();
    if (removed.length === 0) throw new UserError(`${current.name} has no ${skillRow.name} value.`);
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.skill_removed",
      summary: `${actor.name} removed ${skillRow.name} (${removed[0]!.value}) from ${current.name}`,
      entityType: "character",
      entityId: characterId,
      before: { [skillRow.name]: removed[0]!.value },
    });
    return { skill: skillRow.name };
  });
}

export async function addCharacterKey(db: Tx, actor: Actor, characterId: number, key: string | number) {
  requireGuildMember(actor);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, characterId);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only edit your own characters.");
    const [keyRow] = await tx
      .select()
      .from(keys)
      .where(typeof key === "number" ? eq(keys.id, key) : sql`lower(${keys.name}) = lower(${key.trim()})`);
    if (!keyRow || !keyRow.active) throw new UserError("Unknown key.");
    const inserted = await tx
      .insert(characterKeys)
      .values({ characterId, keyId: keyRow.id })
      .onConflictDoNothing()
      .returning();
    if (inserted.length === 0) throw new UserError(`${current.name} already has ${keyRow.name}.`);
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.key_added",
      summary: `${actor.name} added key ${keyRow.name} to ${current.name}`,
      entityType: "character",
      entityId: characterId,
      after: { key: keyRow.name },
    });
    return { key: keyRow.name };
  });
}

export async function removeCharacterKey(db: Tx, actor: Actor, characterId: number, key: string | number) {
  requireGuildMember(actor);
  return db.transaction(async (tx) => {
    const current = await getCharacter(tx, characterId);
    if (!current) throw new UserError("That character no longer exists.");
    if (!canManage(actor, current.memberId)) throw new PermissionError("You can only edit your own characters.");
    const [keyRow] = await tx
      .select()
      .from(keys)
      .where(typeof key === "number" ? eq(keys.id, key) : sql`lower(${keys.name}) = lower(${key.trim()})`);
    if (!keyRow) throw new UserError("Unknown key.");
    const removed = await tx
      .delete(characterKeys)
      .where(and(eq(characterKeys.characterId, characterId), eq(characterKeys.keyId, keyRow.id)))
      .returning();
    if (removed.length === 0) throw new UserError(`${current.name} doesn't have ${keyRow.name}.`);
    await recordAudit(tx, actor, {
      type: "roster",
      action: "character.key_removed",
      summary: `${actor.name} removed key ${keyRow.name} from ${current.name}`,
      entityType: "character",
      entityId: characterId,
      before: { key: keyRow.name },
    });
    return { key: keyRow.name };
  });
}

function describe(c: CharacterView) {
  const bits = [c.level ? `level ${c.level}` : null, c.raceName, c.className].filter(Boolean);
  return bits.length ? `${c.name} (${bits.join(" ")})` : c.name;
}

function snapshot(c: CharacterView) {
  return {
    name: c.name,
    level: c.level,
    class: c.className,
    race: c.raceName,
    player: c.memberName,
    originalOwner: c.originalOwner,
  };
}

// ---------------------------------------------------------------------------
// Roster search
// ---------------------------------------------------------------------------

export interface RosterFilters {
  q?: string;
  classId?: number;
  raceId?: number;
  minLevel?: number;
  maxLevel?: number;
  skillId?: number;
  minSkill?: number;
  includeDeparted?: boolean;
  memberId?: string;
}

export async function searchRoster(db: Tx, f: RosterFilters) {
  const conds: SQL[] = [];
  if (!f.includeDeparted) conds.push(eq(members.status, "active"));
  if (f.classId) conds.push(eq(characters.classId, f.classId));
  if (f.raceId) conds.push(eq(characters.raceId, f.raceId));
  if (f.minLevel) conds.push(gte(characters.level, f.minLevel));
  if (f.maxLevel) conds.push(lte(characters.level, f.maxLevel));
  if (f.memberId) conds.push(eq(characters.memberId, f.memberId));
  if (f.q?.trim()) {
    const like = `%${f.q.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%`;
    conds.push(or(ilike(characters.name, like), ilike(members.displayName, like), ilike(members.username, like))!);
  }
  const skillValue = f.skillId
    ? sql<number | null>`(select value from character_skills cs where cs.character_id = ${characters.id} and cs.skill_id = ${f.skillId})`
    : sql<number | null>`null`;
  if (f.skillId) {
    conds.push(
      sql`exists (select 1 from character_skills cs where cs.character_id = ${characters.id} and cs.skill_id = ${f.skillId} and cs.value >= ${f.minSkill ?? 0})`,
    );
  }
  const rows = await db
    .select({ ...characterView, skillValue })
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .leftJoin(classes, eq(classes.id, characters.classId))
    .leftJoin(races, eq(races.id, characters.raceId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(
      ...(f.skillId ? [sql`${skillValue} desc nulls last`] : []),
      asc(sql`lower(${members.displayName})`),
      asc(characters.name),
    )
    .limit(1000);
  return rows;
}

/** The keys and tradeskills of the listed characters, for the roster's Characters view. */
export async function rosterCharacterDetails(db: Tx, characterIds: number[]) {
  const out = new Map<number, { keys: { id: number; name: string; wikiUrl: string | null; description: string; isRaid: boolean }[]; skills: { id: number; name: string; value: number }[] }>();
  if (!characterIds.length) return out;
  for (const id of characterIds) out.set(id, { keys: [], skills: [] });
  const [keyRows, skillRows] = await Promise.all([
    db
      .select({ characterId: characterKeys.characterId, id: keys.id, name: keys.name, wikiUrl: keys.wikiUrl, description: keys.description, isRaid: keys.isRaid })
      .from(characterKeys)
      .innerJoin(keys, eq(keys.id, characterKeys.keyId))
      .where(inArray(characterKeys.characterId, characterIds))
      .orderBy(sql`${keys.isRaid} desc`, asc(keys.name)),
    db
      .select({ characterId: characterSkills.characterId, id: skills.id, name: skills.name, value: characterSkills.value })
      .from(characterSkills)
      .innerJoin(skills, eq(skills.id, characterSkills.skillId))
      .where(inArray(characterSkills.characterId, characterIds))
      .orderBy(asc(skills.name)),
  ]);
  for (const { characterId, ...k } of keyRows) out.get(characterId)?.keys.push(k);
  for (const { characterId, ...s } of skillRows) out.get(characterId)?.skills.push(s);
  return out;
}

/**
 * Every member for the roster's Members view, by name, including those with
 * no characters. `lastPurchase` is the latest item they won at an event
 * (test events don't count).
 */
export async function rosterMembers(db: Tx, opts: { includeDeparted?: boolean } = {}) {
  const [rows, loot, seen, counts] = await Promise.all([
    db
      .select({
        discordId: members.discordId,
        displayName: members.displayName,
        username: members.username,
        roles: members.roles,
        status: members.status,
        inServer: members.inServer,
        lastMessageAt: members.lastMessageAt,
        trackedSince: members.createdAt,
      })
      .from(members)
      .where(opts.includeDeparted ? undefined : eq(members.status, "active"))
      .orderBy(asc(sql`lower(${members.displayName})`)),
    db
      .selectDistinctOn([eventLoot.memberId], {
        memberId: eventLoot.memberId,
        name: eventLoot.name,
        url: eventLoot.url,
        itemId: eventLoot.itemId,
        cost: eventLoot.cost,
        at: eventLoot.createdAt,
      })
      .from(eventLoot)
      .innerJoin(events, eq(events.id, eventLoot.eventId))
      .where(and(sql`${eventLoot.memberId} is not null`, eq(events.testMode, false)))
      .orderBy(eventLoot.memberId, desc(eventLoot.createdAt), desc(eventLoot.id)),
    // Latest attendance check each member is on. Test events don't count.
    db
      .select({ memberId: tickAttendance.memberId, at: sql<string>`max(${eventTicks.takenAt})` })
      .from(tickAttendance)
      .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
      .innerJoin(events, eq(events.id, eventTicks.eventId))
      .where(eq(events.testMode, false))
      .groupBy(tickAttendance.memberId),
    db.select({ memberId: characters.memberId, n: sql<number>`count(*)::int` }).from(characters).groupBy(characters.memberId),
  ]);
  const last = new Map(loot.map(({ memberId, ...l }) => [memberId!, l]));
  const attended = new Map(seen.map((r) => [r.memberId, new Date(r.at)]));
  const chars = new Map(counts.map((r) => [r.memberId, r.n]));
  return rows.map((m) => ({
    ...m,
    lastPurchase: last.get(m.discordId) ?? null,
    lastAttendanceAt: attended.get(m.discordId) ?? null,
    characterCount: chars.get(m.discordId) ?? 0,
  }));
}

/** Missing Members Report: how long without a Discord message or an attendance check. */
export const MISSING_MONTHS = 6;

/** The moment MISSING_MONTHS calendar months before `now`. */
export function missingCutoff(now = new Date()): Date {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - MISSING_MONTHS);
  // Aug 31 less 6 months is the end of February, not early March.
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return d;
}

/** The later of a member's last Discord message and last attendance check; null when the bot has seen neither. */
export function lastSeenAt(m: { lastMessageAt: Date | null; lastAttendanceAt: Date | null }): Date | null {
  if (m.lastMessageAt && m.lastAttendanceAt) return m.lastMessageAt > m.lastAttendanceAt ? m.lastMessageAt : m.lastAttendanceAt;
  return m.lastMessageAt ?? m.lastAttendanceAt;
}

/**
 * Not seen in MISSING_MONTHS months. A member the bot has never seen counts
 * from the day it started tracking them, so nobody is listed only because
 * nothing was being recorded yet.
 */
export function isMissing(m: { lastMessageAt: Date | null; lastAttendanceAt: Date | null; trackedSince: Date }, now = new Date()): boolean {
  return (lastSeenAt(m) ?? m.trackedSince) < missingCutoff(now);
}

/** When the bot started recording this guild's members: the report can't reach back past it. */
export async function rosterTrackingStart(db: Tx): Promise<Date | null> {
  const [row] = await db.select({ at: sql<string | null>`min(${members.createdAt})` }).from(members);
  return row?.at ? new Date(row.at) : null;
}

/** Autocomplete helper: characters the actor can manage whose name starts with the text. */
export async function suggestCharacters(db: Tx, actor: Actor, text: string, limit = 25) {
  const q = text.trim().replace(/[%_\\]/g, "").replace(/\s+/g, " ");
  const conds: SQL[] = [or(ilike(characters.name, `${q}%`), ilike(characters.name, `% ${q}%`))!];
  if (!actor.access?.isOfficer) conds.push(eq(characters.memberId, actor.discordId ?? ""));
  return db
    .select({ id: characters.id, name: characters.name, memberName: members.displayName })
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .where(and(...conds))
    .orderBy(asc(characters.name))
    .limit(limit);
}
