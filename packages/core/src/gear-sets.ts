/**
 * Gear sets: each character's named sets of equipped items, laid out like the
 * game's inventory window. Every character has a default set; it has no row
 * until it's first edited. Sets are seen by everyone the feature is on for and
 * edited by the character's player (and officers, as with the rest of a
 * character).
 *
 * Only a set being added is written to the audit log (a named set created, or
 * the Default set getting its first item). Slot changes, renames and removals
 * and enchants are not: Dustin found one entry per slot too noisy.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { gearSetItems, gearSets, itemIcons, items, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { GEAR_SLOT_INFO, gearEnchant, gearStatNumbers, gearSummary, isGearSlot, slotFits, type GearItem, type GearSlotKey } from "./gear-math";
import { gameClassCode, gameRaceCode, itemClassCodes, itemRaceCodes } from "./item-catalog";
import { canManageCharactersOf, getCharacter, type CharacterView } from "./roster";
import type { ItemStat } from "./wiki-loot";

/** The default set's name. No other set of the character can take it. */
export const DEFAULT_GEAR_SET_NAME = "Default";
export const MAX_GEAR_SETS = 12;
export const MAX_GEAR_SET_NAME = 40;
/** How many items the slot picker offers at a time. */
export const GEAR_SUGGESTIONS = 25;

/** A gear set as a tag on a character's panel. */
export interface GearSetTag {
  /** Null for a default set nobody has edited yet. */
  id: number | null;
  name: string;
  isDefault: boolean;
  /** How many slots are filled. An empty set is shown greyed out. */
  itemCount: number;
}

function requireGuildMember(actor: Actor) {
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use gear sets.");
}

function withDefault(rows: GearSetTag[]): GearSetTag[] {
  const rest = rows.filter((r) => !r.isDefault);
  const def = rows.find((r) => r.isDefault) ?? { id: null, name: DEFAULT_GEAR_SET_NAME, isDefault: true, itemCount: 0 };
  return [def, ...rest];
}

/** Every listed character's gear sets, default first, then by name. */
export async function listGearSetTags(db: Tx, characterIds: number[]): Promise<Map<number, GearSetTag[]>> {
  const out = new Map<number, GearSetTag[]>();
  if (!characterIds.length) return out;
  const rows = await db
    .select({
      id: gearSets.id,
      characterId: gearSets.characterId,
      name: gearSets.name,
      isDefault: gearSets.isDefault,
      itemCount: sql<number>`(select count(*)::int from ${gearSetItems} where ${gearSetItems.gearSetId} = ${gearSets.id})`,
    })
    .from(gearSets)
    .where(inArray(gearSets.characterId, characterIds))
    .orderBy(asc(sql`lower(${gearSets.name})`));
  for (const id of characterIds) {
    out.set(id, withDefault(rows.filter((r) => r.characterId === id).map(({ id, name, isDefault, itemCount }) => ({ id, name, isDefault, itemCount }))));
  }
  return out;
}

function toGearItem(r: { id: number; name: string; stats: unknown; flags: string[] | null; iconId: string | null; hasIcon: boolean | null }): GearItem {
  const stats = Array.isArray(r.stats) ? (r.stats as ItemStat[]) : [];
  const n = gearStatNumbers(stats);
  return { id: r.id, name: r.name, icon: r.iconId && r.hasIcon ? r.iconId : null, n, summary: gearSummary(n), flags: r.flags ?? [], stats };
}

const gearItemColumns = {
  id: items.id,
  name: items.name,
  stats: items.stats,
  flags: items.flags,
  iconId: items.iconId,
  hasIcon: sql<boolean>`${itemIcons.data} is not null`,
};

export interface GearSetView {
  character: CharacterView;
  /** The set shown. id is null for a default set nobody has edited yet. */
  set: GearSetTag;
  slots: Partial<Record<GearSlotKey, GearItem>>;
  /** All of the character's sets, for switching between them. */
  sets: GearSetTag[];
}

/** One gear set with its items. `setId` null (or the default's id) is the default set. */
export async function getGearSet(db: Tx, characterId: number, setId: number | null): Promise<GearSetView | undefined> {
  if (!Number.isInteger(characterId) || characterId <= 0) return undefined;
  const character = await getCharacter(db, characterId);
  if (!character) return undefined;
  const sets = (await listGearSetTags(db, [characterId])).get(characterId)!;
  const set = setId === null ? sets[0]! : sets.find((s) => s.id === setId);
  if (!set) return undefined;
  const slots: GearSetView["slots"] = {};
  if (set.id !== null) {
    const rows = await db
      .select({ slot: gearSetItems.slot, enchant: gearSetItems.enchant, ...gearItemColumns })
      .from(gearSetItems)
      .innerJoin(items, eq(items.id, gearSetItems.itemId))
      .leftJoin(itemIcons, eq(itemIcons.iconId, items.iconId))
      .where(eq(gearSetItems.gearSetId, set.id));
    // An enchant the list no longer has (or that doesn't go on this slot) is left out.
    for (const r of rows) if (isGearSlot(r.slot)) slots[r.slot] = { ...toGearItem(r), enchant: gearEnchant(r.slot, r.enchant)?.id ?? null };
  }
  return { character, set, slots, sets };
}

/** Whether a character of this class and race can use the item. What the wiki doesn't say isn't held against it. */
function usableBy(item: { usableClasses: string[] | null; stats: unknown }, cls: string | null, race: string | null) {
  const stats = Array.isArray(item.stats) ? (item.stats as ItemStat[]) : [];
  const classes = itemClassCodes({ usableClasses: item.usableClasses, stats });
  const races = itemRaceCodes({ stats });
  if (cls && classes !== "all" && classes.length && !classes.includes(cls)) return false;
  if (race && races !== "all" && races.length && !races.includes(race)) return false;
  return true;
}

/**
 * Items that fit a slot and that the character's class and race can use,
 * matching what's typed: names starting with it first, then names containing it.
 */
export async function suggestGearItems(db: Tx, characterId: number, slot: GearSlotKey, query: string): Promise<GearItem[]> {
  const character = await getCharacter(db, characterId);
  if (!character) return [];
  const cls = gameClassCode(character.className);
  const race = gameRaceCode(character.raceName);
  const q = query.trim().toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`);
  const word = GEAR_SLOT_INFO[slot].wiki;
  const rows = await db
    .select({ ...gearItemColumns, usableClasses: items.usableClasses })
    .from(items)
    .leftJoin(itemIcons, eq(itemIcons.iconId, items.iconId))
    .where(
      and(
        sql`${word} = any(regexp_split_to_array(upper(coalesce(${items.slot}, '')), '[\\s,]+'))`,
        q ? sql`lower(${items.name}) like ${`%${q}%`}` : undefined,
      ),
    )
    .orderBy(sql`case when lower(${items.name}) like ${`${q}%`} then 0 else 1 end`, asc(sql`lower(${items.name})`))
    // Class and race are checked here, not in SQL (the wikis word them several ways), so read some extra.
    .limit(GEAR_SUGGESTIONS * 12);
  const out: GearItem[] = [];
  for (const r of rows) {
    if (!usableBy(r, cls, race)) continue;
    out.push(toGearItem(r));
    if (out.length >= GEAR_SUGGESTIONS) break;
  }
  return out;
}

async function editableCharacter(db: Tx, actor: Actor, characterId: number) {
  requireGuildMember(actor);
  const character = await getCharacter(db, characterId);
  if (!character) throw new UserError("That character isn't on the roster.");
  if (!canManageCharactersOf(actor, character.memberId)) throw new PermissionError("Only the character's player can change its gear sets.");
  return character;
}

async function findSet(db: Tx, characterId: number, setId: number | null) {
  const [row] = await db
    .select()
    .from(gearSets)
    .where(and(eq(gearSets.characterId, characterId), setId === null ? eq(gearSets.isDefault, true) : eq(gearSets.id, setId)));
  return row;
}

/** The set to change; the default set's row is made the first time it's edited. */
async function setForEdit(db: Tx, characterId: number, setId: number | null) {
  const found = await findSet(db, characterId, setId);
  if (found) return found;
  if (setId !== null) throw new UserError("That gear set is gone.");
  const [made] = await db.insert(gearSets).values({ characterId, name: DEFAULT_GEAR_SET_NAME, isDefault: true }).returning();
  return made!;
}

/**
 * Puts an item in a slot of a gear set, or empties the slot (itemId null).
 * Returns the item now in the slot.
 */
export async function setGearSlot(
  db: Tx,
  actor: Actor,
  input: { characterId: number; setId: number | null; slot: string; itemId: number | null },
): Promise<{ setId: number; item: GearItem | null }> {
  const character = await editableCharacter(db, actor, input.characterId);
  if (!isGearSlot(input.slot)) throw new UserError("Unknown gear slot.");
  const slot = input.slot;
  const label = GEAR_SLOT_INFO[slot].label;
  return db.transaction(async (tx) => {
    const set = await setForEdit(tx, character.id, input.setId);
    const [before] = await tx
      .select({ itemId: gearSetItems.itemId, name: items.name, enchant: gearSetItems.enchant })
      .from(gearSetItems)
      .innerJoin(items, eq(items.id, gearSetItems.itemId))
      .where(and(eq(gearSetItems.gearSetId, set.id), eq(gearSetItems.slot, slot)));
    if (input.itemId === null) {
      if (!before) return { setId: set.id, item: null };
      await tx.delete(gearSetItems).where(and(eq(gearSetItems.gearSetId, set.id), eq(gearSetItems.slot, slot)));
      await tx.update(gearSets).set({ updatedAt: new Date() }).where(eq(gearSets.id, set.id));
      return { setId: set.id, item: null };
    }
    const [row] = await tx
      .select({ ...gearItemColumns, slot: items.slot, usableClasses: items.usableClasses })
      .from(items)
      .leftJoin(itemIcons, eq(itemIcons.iconId, items.iconId))
      .where(eq(items.id, input.itemId));
    if (!row) throw new UserError("That item isn't on the item list.");
    if (!slotFits(row.slot, slot)) throw new UserError(`${row.name} doesn't go in the ${label} slot.`);
    if (!usableBy(row, gameClassCode(character.className), gameRaceCode(character.raceName))) {
      throw new UserError(`${row.name} can't be used by ${[character.raceName, character.className].filter(Boolean).join(" ") || "this character"}.`);
    }
    if (before?.itemId !== row.id) {
      await tx
        .insert(gearSetItems)
        .values({ gearSetId: set.id, slot, itemId: row.id })
        .onConflictDoUpdate({ target: [gearSetItems.gearSetId, gearSetItems.slot], set: { itemId: row.id, enchant: null, createdAt: new Date() } });
      await tx.update(gearSets).set({ updatedAt: new Date() }).where(eq(gearSets.id, set.id));
      // The Default set getting its first item is the one slot change that's recorded: it's how that set gets added.
      if (set.isDefault && !before) {
        const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(gearSetItems).where(eq(gearSetItems.gearSetId, set.id));
        if (n === 1) {
          const whose = actor.discordId === character.memberId ? character.name : `${character.name} (${character.memberName})`;
          await recordAudit(tx, actor, {
            type: "roster",
            action: "gear_set.created",
            summary: `${actor.name} started the ${set.name} gear set of ${whose}`,
            entityType: "gear_set",
            entityId: set.id,
            after: { characterId: character.id, name: set.name, slot, itemId: row.id, item: row.name },
          });
        }
      }
    }
    // The enchant is on the item: the same item keeps it, another item starts without one.
    return { setId: set.id, item: { ...toGearItem(row), enchant: before?.itemId === row.id ? (gearEnchant(slot, before.enchant)?.id ?? null) : null } };
  });
}

/**
 * Puts an enchant on the item in a slot of a gear set, or takes it off
 * (enchant null). Not written to the audit log, like other slot changes.
 */
export async function setGearEnchant(
  db: Tx,
  actor: Actor,
  input: { characterId: number; setId: number | null; slot: string; enchant: string | null },
): Promise<{ enchant: string | null }> {
  const character = await editableCharacter(db, actor, input.characterId);
  if (!isGearSlot(input.slot)) throw new UserError("Unknown gear slot.");
  const slot = input.slot;
  const label = GEAR_SLOT_INFO[slot].label;
  const enchant = input.enchant === null ? null : gearEnchant(slot, input.enchant);
  if (enchant === undefined) throw new UserError(`That enchant doesn't go on ${label.toLowerCase()} items.`);
  const set = await findSet(db, character.id, input.setId);
  const changed = set
    ? await db
        .update(gearSetItems)
        .set({ enchant: enchant?.id ?? null })
        .where(and(eq(gearSetItems.gearSetId, set.id), eq(gearSetItems.slot, slot)))
        .returning({ slot: gearSetItems.slot })
    : [];
  if (!changed.length) {
    if (!enchant) return { enchant: null };
    throw new UserError(`Put an item in the ${label} slot before enchanting it.`);
  }
  await db.update(gearSets).set({ updatedAt: new Date() }).where(eq(gearSets.id, set!.id));
  return { enchant: enchant?.id ?? null };
}

function cleanSetName(raw: string) {
  const name = raw.trim().replace(/\s+/g, " ");
  if (!name) throw new UserError("Give the gear set a name.");
  if (name.length > MAX_GEAR_SET_NAME) throw new UserError(`A gear set's name can be up to ${MAX_GEAR_SET_NAME} characters.`);
  if (name.toLowerCase() === DEFAULT_GEAR_SET_NAME.toLowerCase()) throw new UserError(`"${DEFAULT_GEAR_SET_NAME}" is the name of the character's first gear set. Pick another name.`);
  return name;
}

async function nameTaken(db: Tx, characterId: number, name: string, exceptId?: number) {
  const rows = await db
    .select({ id: gearSets.id })
    .from(gearSets)
    .where(and(eq(gearSets.characterId, characterId), sql`lower(${gearSets.name}) = ${name.toLowerCase()}`));
  return rows.some((r) => r.id !== exceptId);
}

/** Adds a named gear set to a character: empty, or starting with the default set's items. */
export async function createGearSet(db: Tx, actor: Actor, input: { characterId: number; name: string; copyDefault: boolean }) {
  const character = await editableCharacter(db, actor, input.characterId);
  const name = cleanSetName(input.name);
  return db.transaction(async (tx) => {
    const existing = await tx.select({ id: gearSets.id, isDefault: gearSets.isDefault }).from(gearSets).where(eq(gearSets.characterId, character.id));
    // The default set counts whether or not it has a row yet.
    if (existing.filter((s) => !s.isDefault).length + 1 >= MAX_GEAR_SETS) throw new UserError(`A character can have up to ${MAX_GEAR_SETS} gear sets.`);
    if (await nameTaken(tx, character.id, name)) throw new UserError(`${character.name} already has a gear set named ${name}.`);
    const [set] = await tx.insert(gearSets).values({ characterId: character.id, name }).returning();
    let copied = 0;
    const def = existing.find((s) => s.isDefault);
    if (input.copyDefault && def) {
      const from = await tx.select({ slot: gearSetItems.slot, itemId: gearSetItems.itemId, enchant: gearSetItems.enchant }).from(gearSetItems).where(eq(gearSetItems.gearSetId, def.id));
      if (from.length) await tx.insert(gearSetItems).values(from.map((r) => ({ gearSetId: set!.id, slot: r.slot, itemId: r.itemId, enchant: r.enchant })));
      copied = from.length;
    }
    await recordAudit(tx, actor, {
      type: "roster",
      action: "gear_set.created",
      summary: `${actor.name} added the gear set ${name} to ${character.name}${input.copyDefault ? ` (started from the ${DEFAULT_GEAR_SET_NAME} set, ${copied} item${copied === 1 ? "" : "s"})` : ""}`,
      entityType: "gear_set",
      entityId: set!.id,
      after: { characterId: character.id, name, copied },
    });
    return set!;
  });
}

async function namedSet(db: Tx, characterId: number, setId: number) {
  const set = await findSet(db, characterId, setId);
  if (!set) throw new UserError("That gear set is gone.");
  if (set.isDefault) throw new UserError(`The ${DEFAULT_GEAR_SET_NAME} gear set can't be renamed or removed.`);
  return set;
}

export async function renameGearSet(db: Tx, actor: Actor, input: { characterId: number; setId: number; name: string }) {
  const character = await editableCharacter(db, actor, input.characterId);
  const set = await namedSet(db, character.id, input.setId);
  const name = cleanSetName(input.name);
  if (name === set.name) return set;
  if (await nameTaken(db, character.id, name, set.id)) throw new UserError(`${character.name} already has a gear set named ${name}.`);
  await db.update(gearSets).set({ name, updatedAt: new Date() }).where(eq(gearSets.id, set.id));
  return { ...set, name };
}

export async function deleteGearSet(db: Tx, actor: Actor, input: { characterId: number; setId: number }) {
  const character = await editableCharacter(db, actor, input.characterId);
  const set = await namedSet(db, character.id, input.setId);
  await db.delete(gearSets).where(eq(gearSets.id, set.id));
  return set;
}
