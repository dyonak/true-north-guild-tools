import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { classes, classGroups, eventTemplates, type Tx } from "@tn/db";
import { CREATE_LEVELS, levelAtLeast, type Access, type CreateLevel } from "./access";
import { recordAudit, type Actor } from "./audit";
import { isUniqueViolation, PermissionError, UserError } from "./errors";

/** A role an event wants filled: required = how many it needs, allowed = most it takes (null = no limit). */
export interface RoleSlot {
  groupId: number;
  required: number;
  allowed: number | null;
}

export type ClassGroup = typeof classGroups.$inferSelect;

function requireOfficer(actor: Actor) {
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can change this.");
}

function cleanName(raw: string, what: string) {
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 40) throw new UserError(`${what} names are 2 to 40 characters.`);
  return name;
}

// ---------------------------------------------------------------------------
// Class groups (event roles)
// ---------------------------------------------------------------------------

/**
 * The guild's roles (Taxonomy). With eventId, that event's own custom roles
 * are added after them; with allEvents, every event's custom roles are.
 */
export async function listClassGroups(db: Tx, { includeInactive = false, eventId, allEvents = false }: { includeInactive?: boolean; eventId?: number; allEvents?: boolean } = {}) {
  const scope = allEvents ? undefined : eventId !== undefined ? or(isNull(classGroups.eventId), eq(classGroups.eventId, eventId)) : isNull(classGroups.eventId);
  return db
    .select()
    .from(classGroups)
    .where(and(scope, includeInactive ? undefined : eq(classGroups.active, true)))
    .orderBy(asc(classGroups.sortOrder), asc(classGroups.id));
}

/** Class id → group id, with ungrouped classes (or classes in a retired group) in the default group. */
export async function classGroupMap(db: Tx): Promise<Map<number, number>> {
  const [groups, cls] = await Promise.all([listClassGroups(db), db.select({ id: classes.id, groupId: classes.groupId }).from(classes)]);
  const active = new Set(groups.map((g) => g.id));
  const fallback = groups.find((g) => g.isDefault)?.id;
  const map = new Map<number, number>();
  for (const c of cls) {
    const g = c.groupId && active.has(c.groupId) ? c.groupId : fallback;
    if (g) map.set(c.id, g);
  }
  return map;
}

export async function addClassGroup(db: Tx, actor: Actor, rawName: string) {
  requireOfficer(actor);
  const name = cleanName(rawName, "Role");
  const [{ max } = { max: 0 }] = await db.select({ max: sql<number>`coalesce(max(${classGroups.sortOrder}), 0)` }).from(classGroups).where(isNull(classGroups.eventId));
  try {
    const [row] = await db.insert(classGroups).values({ name, sortOrder: Number(max) + 1 }).returning();
    await recordAudit(db, actor, { type: "event", action: "class_group.added", summary: `${actor.name} added the event role ${name}`, entityType: "class_group", entityId: row!.id });
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a role called ${name}.`);
    throw err;
  }
}

export async function updateClassGroup(db: Tx, actor: Actor, id: number, patch: { name?: string; active?: boolean; isDefault?: boolean }) {
  requireOfficer(actor);
  const [g] = await db.select().from(classGroups).where(and(eq(classGroups.id, id), isNull(classGroups.eventId)));
  if (!g) throw new UserError("Role not found.");
  const set: Partial<typeof classGroups.$inferInsert> = {};
  if (patch.name !== undefined) set.name = cleanName(patch.name, "Role");
  if (patch.active !== undefined) {
    if (!patch.active && g.isDefault) throw new UserError(`${g.name} is the default role. Make another role the default first.`);
    set.active = patch.active;
  }
  if (patch.isDefault) {
    await db.update(classGroups).set({ isDefault: false }).where(and(eq(classGroups.isDefault, true), isNull(classGroups.eventId)));
    set.isDefault = true;
    set.active = true;
  }
  try {
    await db.update(classGroups).set(set).where(eq(classGroups.id, id));
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a role called ${set.name}.`);
    throw err;
  }
  const what =
    patch.active === false ? `retired the event role ${g.name}` : patch.active ? `restored the event role ${g.name}` : patch.isDefault ? `made ${g.name} the default event role` : `renamed the event role ${g.name} to ${set.name}`;
  await recordAudit(db, actor, { type: "event", action: "class_group.updated", summary: `${actor.name} ${what}`, entityType: "class_group", entityId: id, before: { name: g.name, active: g.active, isDefault: g.isDefault }, after: set });
}

/** Moves a class to a role. null = the default role. */
export async function setClassGroup(db: Tx, actor: Actor, classId: number, groupId: number | null) {
  requireOfficer(actor);
  const [c] = await db.select().from(classes).where(eq(classes.id, classId));
  if (!c) throw new UserError("Class not found.");
  let groupName = "the default role";
  if (groupId !== null) {
    const [g] = await db.select().from(classGroups).where(and(eq(classGroups.id, groupId), eq(classGroups.active, true), isNull(classGroups.eventId)));
    if (!g) throw new UserError("Role not found.");
    groupName = g.name;
    if (g.isDefault) groupId = null;
  }
  await db.update(classes).set({ groupId }).where(eq(classes.id, classId));
  await recordAudit(db, actor, { type: "event", action: "class.group_changed", summary: `${actor.name} moved ${c.name} to ${groupName}`, entityType: "class", entityId: classId, before: { groupId: c.groupId }, after: { groupId } });
}

// ---------------------------------------------------------------------------
// Event types (stored in event_templates)
// ---------------------------------------------------------------------------

export type EventType = typeof eventTemplates.$inferSelect & { roleSlots: RoleSlot[] };

/**
 * "Link to Mob" on an event type (Dustin, 2026-12-21), stored in the two flags:
 * none = events can't have a mob; optional = a mob may be set, and if it is,
 * the event pays that mob's DKP values (else the type's); required = a mob
 * must be set and the event pays that mob's values.
 */
export const MOB_LINKS = ["none", "optional", "required"] as const;
export type MobLink = (typeof MOB_LINKS)[number];
export const MOB_LINK_LABEL: Record<MobLink, string> = {
  none: "None (no mob)",
  optional: "Optional (a mob may be set; if so, its DKP values apply)",
  required: "Required (a mob must be set; its DKP values apply)",
};
/** The same choices for an event type that doesn't award DKP: the mob is only a label, so nothing is said about values. */
export const MOB_LINK_LABEL_NO_DKP: Record<MobLink, string> = {
  none: "None (no mob)",
  optional: "Optional (a mob can be picked)",
  required: "Required (a mob must be picked)",
};
export function mobLinkOf(t: { requiresMob: boolean; mobSpecific: boolean }): MobLink {
  return t.requiresMob ? "required" : t.mobSpecific ? "optional" : "none";
}
export function mobLinkFlags(link: MobLink) {
  return { requiresMob: link === "required", mobSpecific: link !== "none" };
}

/** Whether this person's role is high enough to create events of this type. */
export function canCreateEventType(access: Access | null | undefined, type: Pick<EventType, "createLevel">): boolean {
  return levelAtLeast(access, type.createLevel);
}

/** The event types this person may create events of, so the form never offers one they'd be refused. */
export function creatableEventTypes<T extends Pick<EventType, "createLevel" | "active">>(access: Access | null | undefined, types: T[]): T[] {
  return types.filter((t) => t.active && canCreateEventType(access, t));
}

export async function listEventTypes(db: Tx, { includeInactive = false } = {}): Promise<EventType[]> {
  const rows = await db
    .select()
    .from(eventTemplates)
    .where(includeInactive ? undefined : eq(eventTemplates.active, true))
    .orderBy(asc(eventTemplates.name));
  return rows.map((r) => ({ ...r, roleSlots: (r.roleSlots as RoleSlot[]) ?? [] }));
}

export async function getEventType(db: Tx, id: number): Promise<EventType | undefined> {
  const [r] = await db.select().from(eventTemplates).where(eq(eventTemplates.id, id));
  return r ? { ...r, roleSlots: (r.roleSlots as RoleSlot[]) ?? [] } : undefined;
}

/** Validates role slots against the guild's active roles: drops empty rows, checks numbers. */
export async function cleanRoleSlots(db: Tx, slots: RoleSlot[]): Promise<RoleSlot[]> {
  const groups = await listClassGroups(db);
  const ids = new Set(groups.map((g) => g.id));
  const out: RoleSlot[] = [];
  for (const s of slots) {
    if (!ids.has(s.groupId)) continue;
    const required = Math.max(0, Math.floor(s.required || 0));
    const allowed = s.allowed === null || s.allowed === undefined || Number.isNaN(s.allowed) ? null : Math.floor(s.allowed);
    if (required > 100 || (allowed !== null && (allowed < 0 || allowed > 100))) throw new UserError("Role counts must be between 0 and 100.");
    if (allowed !== null && allowed < required) {
      const name = groups.find((g) => g.id === s.groupId)!.name;
      throw new UserError(`${name}: the number allowed can't be less than the number required.`);
    }
    if (required === 0 && allowed === null) continue;
    out.push({ groupId: s.groupId, required, allowed });
  }
  return out;
}

export function cleanCap(cap: number | null | undefined): number | null {
  if (cap === null || cap === undefined || Number.isNaN(cap)) return null;
  if (!Number.isInteger(cap) || cap < 1 || cap > 500) throw new UserError("The signup cap must be between 1 and 500.");
  return cap;
}

/**
 * An event type is a kind of event (World Mob Raid, Guild Meeting, ...): a name
 * and description only. The mob, roles and cap are set on each event.
 */
export interface EventTypeInput {
  name: string;
  description?: string | null;
  /** Link to Mob; sets requiresMob and mobSpecific (wins over them). */
  mobLink?: MobLink;
  /** Events of this type must name a mob. */
  requiresMob?: boolean;
  /** Can be associated with a specific mob (gets its own values under each raid mob). */
  mobSpecific?: boolean;
  /** Events of this type take attendance and pay DKP. Off = plain signup events for small group content. */
  awardsDkp?: boolean;
  /** A single award raid: one rolling attendance, and one Kill or No Kill award for everyone on it. Needs Awards DKP. */
  singleAward?: boolean;
  /** Lowest role that may create events of this type. */
  createLevel?: CreateLevel;
  active?: boolean;
}

export async function saveEventType(db: Tx, actor: Actor, id: number | null, input: EventTypeInput) {
  requireOfficer(actor);
  const values = {
    name: cleanName(input.name, "Event type"),
    description: input.description?.trim().slice(0, 1000) || null,
    ...(input.requiresMob !== undefined ? { requiresMob: input.requiresMob } : {}),
    ...(input.mobSpecific !== undefined ? { mobSpecific: input.mobSpecific } : {}),
    // A required mob always uses that mob's values.
    ...(input.requiresMob ? { mobSpecific: true } : {}),
    ...(input.mobLink !== undefined ? mobLinkFlags((MOB_LINKS as readonly string[]).includes(input.mobLink) ? input.mobLink : "none") : {}),
    ...(input.awardsDkp !== undefined ? { awardsDkp: input.awardsDkp } : {}),
    ...(input.singleAward !== undefined ? { singleAward: input.singleAward && input.awardsDkp !== false } : {}),
    // A type that stops awarding DKP can't stay a single award raid.
    ...(input.awardsDkp === false ? { singleAward: false } : {}),
    ...(input.createLevel !== undefined ? { createLevel: (CREATE_LEVELS as readonly string[]).includes(input.createLevel) ? input.createLevel : ("officer" as const) } : {}),
    // Older types carried these; they now live on each event.
    mobId: null,
    roleSlots: [] as RoleSlot[],
    signupCap: null,
    ...(input.active !== undefined ? { active: input.active } : {}),
    updatedAt: new Date(),
  };
  try {
    if (id === null) {
      const [row] = await db.insert(eventTemplates).values(values).returning();
      await recordAudit(db, actor, { type: "event", action: "event_type.added", summary: `${actor.name} added the event type ${values.name}`, entityType: "event_type", entityId: row!.id, after: { name: values.name, description: values.description, requiresMob: !!values.requiresMob, mobSpecific: !!values.mobSpecific, awardsDkp: row!.awardsDkp, singleAward: row!.singleAward, createLevel: row!.createLevel } });
      return row!;
    }
    const [before] = await db.select().from(eventTemplates).where(eq(eventTemplates.id, id));
    if (!before) throw new UserError("Event type not found.");
    const [row] = await db.update(eventTemplates).set(values).where(eq(eventTemplates.id, id)).returning();
    const verb = input.active === false ? "retired" : input.active === true && !before.active ? "restored" : "changed";
    await recordAudit(db, actor, {
      type: "event",
      action: "event_type.updated",
      summary: `${actor.name} ${verb} the event type ${values.name}`,
      entityType: "event_type",
      entityId: id,
      before: { name: before.name, description: before.description, requiresMob: before.requiresMob, mobSpecific: before.mobSpecific, awardsDkp: before.awardsDkp, singleAward: before.singleAward, createLevel: before.createLevel, active: before.active },
      after: { name: values.name, description: values.description, requiresMob: values.requiresMob ?? before.requiresMob, mobSpecific: values.mobSpecific ?? before.mobSpecific, awardsDkp: row!.awardsDkp, singleAward: row!.singleAward, createLevel: row!.createLevel, ...(input.active !== undefined ? { active: input.active } : {}) },
    });
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already an event type called ${values.name}.`);
    throw err;
  }
}

export async function setEventTypeActive(db: Tx, actor: Actor, id: number, active: boolean) {
  requireOfficer(actor);
  const [row] = await db.update(eventTemplates).set({ active, updatedAt: new Date() }).where(eq(eventTemplates.id, id)).returning();
  if (!row) throw new UserError("Event type not found.");
  await recordAudit(db, actor, { type: "event", action: "event_type.updated", summary: `${actor.name} ${active ? "restored" : "retired"} the event type ${row.name}`, entityType: "event_type", entityId: id, after: { active } });
}
