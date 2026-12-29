import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { characters, dkpLedger, hourlyRoleMobValues, hourlyRoles, members, mobs, trackingSessions, type Tx } from "@tn/db";
import type { Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { canEditDkpValues, dkpVisible } from "./dkp";
import { PermissionError, UserError } from "./errors";
import { featureEnabled } from "./guild-settings";
import { auditLedgerRows } from "./ledger";
import { formatSpan, mobTimer, type MobTimer } from "./timers";

/**
 * Hourly roles (DKP Values > Hourly Roles): jobs a member signs in to with
 * /role start and out of with /role stop, paid by the hour. Officers add the
 * roles, set each one's rate, limits and rules, and switch them on and off on
 * the fly. Nothing here knows about any one role: tracking a mob's spawn
 * window is a role made from these settings (a new guild starts with it, see
 * STARTER_HOURLY_ROLE in @tn/db), and officers can build another just like it.
 */

type GuildLike = { settings: Pick<GuildSettings, "features"> & Partial<Pick<GuildSettings, "dkp">> };

export type HourlyRole = typeof hourlyRoles.$inferSelect;
export type HourlyRoleMobValue = typeof hourlyRoleMobValues.$inferSelect;

const MAX_RATE = 100_000;
const MAX_HOURS = 168;
const MAX_COUNT = 1000;
const NAME_MAX = 40;
const INSTRUCTIONS_MAX = 1500;
/** The icon a role shows with until officers pick one. */
export const DEFAULT_ROLE_ICON = "⏱️";

export function roleIcon(role: { icon: string | null }) {
  return role.icon?.trim() || DEFAULT_ROLE_ICON;
}

/** The instructions someone sees on signing in: the mob's own where set, else the role's, with {mob} filled in. */
export function instructionsFor(role: Pick<HourlyRole, "instructions" | "mobOverride">, own: Pick<HourlyRoleMobValue, "instructions"> | null | undefined, mobName: string | null): string | null {
  const text = (role.mobOverride ? own?.instructions : null) ?? role.instructions;
  if (!text?.trim()) return null;
  return text.replace(/\{mob\}/g, mobName ?? "the mob");
}

function cleanInstructions(v: string | null | undefined, what: string): string | null {
  const text = (v ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return null;
  if (text.length > INSTRUCTIONS_MAX) throw new UserError(`${what} can be up to ${INSTRUCTIONS_MAX} characters.`);
  return text;
}

/** The role can be held on a mob: it requires one, or its values can be set per mob. */
export function roleTakesMob(role: Pick<HourlyRole, "requiresMob" | "mobOverride">) {
  return role.requiresMob || role.mobOverride;
}

/** Points for one session: per-hour value × time, rounded down (6 per hour pays 1 per full 10 minutes). */
export function hourlyPayout(perHour: number | null, ms: number): number {
  if (!perHour || ms <= 0) return 0;
  return Math.floor((perHour * Math.floor(ms / 60_000)) / 60);
}

/** Raid mobs with a spawn variance have a window worth tracking, so spawn-window roles apply to them. */
export function hasSpawnWindow(mob: Pick<typeof mobs.$inferSelect, "kind" | "varianceMinutes">) {
  return mob.kind === "raid" && mob.varianceMinutes > 0;
}

export interface HourlyRoleTerms {
  perHour: number;
  maxMinutes: number | null;
  maxCount: number | null;
}

/** The rate and limits in force: the mob's own values where the role allows them, else the role's. */
export function hourlyRoleTerms(role: Pick<HourlyRole, "perHour" | "maxMinutes" | "maxCount" | "mobOverride">, own?: Pick<HourlyRoleMobValue, "perHour" | "maxMinutes" | "maxCount"> | null): HourlyRoleTerms {
  const o = role.mobOverride ? own : null;
  return { perHour: o?.perHour ?? role.perHour ?? 0, maxMinutes: o?.maxMinutes ?? role.maxMinutes, maxCount: o?.maxCount ?? role.maxCount };
}

/** "12 hours", "90 minutes", "1.5 hours". */
export function formatLimit(minutes: number) {
  if (minutes % 60 === 0) return `${minutes / 60} ${minutes === 60 ? "hour" : "hours"}`;
  if (minutes % 30 === 0) return `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

function isOfficer(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

function requireEditor(guild: GuildLike, actor: Actor) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canEditDkpValues(guild, actor.access)) throw new PermissionError("Only officers can change hourly roles.");
}

// ---------------------------------------------------------------------------
// The roles themselves
// ---------------------------------------------------------------------------

/** Every hourly role that hasn't been removed, by name. */
export async function listHourlyRoles(db: Tx, { enabledOnly = false }: { enabledOnly?: boolean } = {}): Promise<HourlyRole[]> {
  return db
    .select()
    .from(hourlyRoles)
    .where(and(isNull(hourlyRoles.archivedAt), enabledOnly ? eq(hourlyRoles.enabled, true) : undefined))
    .orderBy(asc(sql`lower(${hourlyRoles.name})`));
}

export async function listHourlyRoleMobValues(db: Tx): Promise<HourlyRoleMobValue[]> {
  return db.select().from(hourlyRoleMobValues);
}

function cleanRate(v: number | null | undefined, what: string): number | null {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  if (!Number.isInteger(v) || v < 0 || v > MAX_RATE) throw new UserError(`${what} must be a whole number from 0 to ${MAX_RATE}.`);
  return v;
}

/** Hours (halves and quarters are fine) → whole minutes; blank = no limit. */
function cleanMaxMinutes(hours: number | null | undefined, what: string): number | null {
  if (hours === null || hours === undefined || Number.isNaN(hours)) return null;
  const minutes = Math.round(hours * 60);
  if (!(hours > 0) || minutes < 1 || hours > MAX_HOURS) throw new UserError(`${what} must be more than 0 and at most ${MAX_HOURS} hours (blank = no limit).`);
  return minutes;
}

function cleanMaxCount(v: number | null | undefined, what: string): number | null {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  if (!Number.isInteger(v) || v < 1 || v > MAX_COUNT) throw new UserError(`${what} must be a whole number from 1 to ${MAX_COUNT} (blank = no limit).`);
  return v;
}

export interface HourlyRoleInput {
  /** Omit to add a role. */
  id?: number;
  name: string;
  /** An emoji for the timers board and DMs; blank = ⏱️. Left out = unchanged. */
  icon?: string | null;
  perHour: number | null;
  /** Max time signed in, in hours; null = no limit. */
  maxHours: number | null;
  maxCount: number | null;
  mobOverride: boolean;
  requiresMob: boolean;
  windowOnly: boolean;
  /** Guide Markdown shown on sign-in ({mob} = the mob's name); blank = none. Left out = unchanged. */
  instructions?: string | null;
}

const limitText = (minutes: number | null) => (minutes === null ? "no limit" : formatLimit(minutes));
const countText = (n: number | null) => (n === null ? "no limit" : String(n));
const yesNo = (b: boolean) => (b ? "on" : "off");

/** Adds an hourly role or saves one's settings (officers). */
export async function saveHourlyRole(db: Tx, actor: Actor, guild: GuildLike, input: HourlyRoleInput) {
  requireEditor(guild, actor);
  const name = input.name.trim().replace(/\s+/g, " ");
  const perHour = cleanRate(input.perHour, "DKP per hour");
  const maxMinutes = cleanMaxMinutes(input.maxHours, "Max time");
  const maxCount = cleanMaxCount(input.maxCount, "Max in role");
  return db.transaction(async (tx) => {
    const before = input.id !== undefined ? (await tx.select().from(hourlyRoles).where(and(eq(hourlyRoles.id, input.id), isNull(hourlyRoles.archivedAt))).for("update"))[0] : undefined;
    if (input.id !== undefined && !before) throw new UserError("That hourly role no longer exists.");
    const windowOnly = input.windowOnly;
    const icon = input.icon === undefined ? (before?.icon ?? null) : (input.icon ?? "").trim() || null;
    if (icon && [...icon].length > 8) throw new UserError("The icon is one emoji.");
    const values = {
      name,
      icon,
      perHour,
      maxMinutes,
      maxCount,
      mobOverride: input.mobOverride,
      // A spawn window belongs to a mob.
      requiresMob: input.requiresMob || windowOnly,
      windowOnly,
      instructions: input.instructions === undefined ? (before?.instructions ?? null) : cleanInstructions(input.instructions, "Instructions"),
    };
    if (!values.name) throw new UserError("Give the role a name.");
    if (values.name.length > NAME_MAX) throw new UserError(`Role names can be up to ${NAME_MAX} characters.`);
    const [clash] = await tx
      .select({ id: hourlyRoles.id })
      .from(hourlyRoles)
      .where(and(isNull(hourlyRoles.archivedAt), sql`lower(${hourlyRoles.name}) = ${values.name.toLowerCase()}`));
    if (clash && clash.id !== before?.id) throw new UserError(`There's already an hourly role called ${values.name}.`);
    if (!before) {
      const [role] = await tx.insert(hourlyRoles).values(values).returning();
      await recordAudit(tx, actor, {
        type: "dkp",
        action: "hourly_role.created",
        summary: `${actor.name} added the hourly role ${role!.name}: ${role!.perHour ?? 0} DKP per hour, max time ${limitText(role!.maxMinutes)}, max in role ${countText(role!.maxCount)}`,
        entityType: "hourly_role",
        entityId: role!.id,
        after: values,
      });
      return { role: role!, changed: 1, created: true };
    }
    const changes: string[] = [];
    if (before.name !== values.name) changes.push(`name ${before.name} → ${values.name}`);
    if ((before.perHour ?? 0) !== (values.perHour ?? 0)) changes.push(`DKP per hour ${before.perHour ?? 0} → ${values.perHour ?? 0}`);
    if (before.maxMinutes !== values.maxMinutes) changes.push(`max time ${limitText(before.maxMinutes)} → ${limitText(values.maxMinutes)}`);
    if (before.maxCount !== values.maxCount) changes.push(`max in role ${countText(before.maxCount)} → ${countText(values.maxCount)}`);
    if (before.mobOverride !== values.mobOverride) changes.push(`can be overridden per mob ${yesNo(values.mobOverride)}`);
    if (before.requiresMob !== values.requiresMob) changes.push(`requires a mob ${yesNo(values.requiresMob)}`);
    if (before.windowOnly !== values.windowOnly) changes.push(`spawn window only ${yesNo(values.windowOnly)}`);
    if ((before.instructions ?? null) !== values.instructions) changes.push(values.instructions ? "instructions edited" : "instructions removed");
    if ((before.icon ?? null) !== values.icon) changes.push(`icon ${before.icon ?? DEFAULT_ROLE_ICON} → ${values.icon ?? DEFAULT_ROLE_ICON}`);
    if (!changes.length) return { role: before, changed: 0, created: false };
    const [role] = await tx.update(hourlyRoles).set({ ...values, updatedAt: new Date() }).where(eq(hourlyRoles.id, before.id)).returning();
    await recordAudit(tx, actor, {
      type: "dkp",
      action: "hourly_role.changed",
      summary: `${actor.name} changed the hourly role ${before.name}: ${changes.join(", ")}`,
      entityType: "hourly_role",
      entityId: before.id,
      before: { name: before.name, perHour: before.perHour, maxMinutes: before.maxMinutes, maxCount: before.maxCount, mobOverride: before.mobOverride, requiresMob: before.requiresMob, windowOnly: before.windowOnly, instructions: before.instructions },
      after: values,
    });
    return { role: role!, changed: changes.length, created: false };
  });
}

async function findRole(db: Tx, ref: number | string) {
  const cond = typeof ref === "number" ? eq(hourlyRoles.id, ref) : sql`lower(${hourlyRoles.name}) = ${ref.trim().toLowerCase()}`;
  const [role] = await db.select().from(hourlyRoles).where(and(isNull(hourlyRoles.archivedAt), cond)).limit(1);
  return role ?? null;
}

async function closeAllInRole(db: Tx, actor: Actor, guild: GuildLike, roleId: number, reason: HourlyCloseReason, at: Date, mobId?: number) {
  const open = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .where(and(eq(trackingSessions.roleId, roleId), mobId !== undefined ? eq(trackingSessions.mobId, mobId) : undefined, isNull(trackingSessions.signedOutAt)));
  const closed = [];
  for (const s of open) {
    const r = await closeSession(db, actor, guild, s.id, reason, at);
    if (r) closed.push(r);
  }
  return closed;
}

/**
 * The on/off switch (officers; the website or /role enable and /role disable).
 * Switching a role off signs out everyone in it, paid up to that moment.
 */
export async function setHourlyRoleEnabled(db: Tx, actor: Actor, guild: GuildLike, ref: number | string, enabled: boolean, now = new Date()) {
  requireEditor(guild, actor);
  const role = await findRole(db, ref);
  if (!role) throw new UserError("That hourly role no longer exists.");
  if (role.enabled === enabled) return { role, changed: false, closed: [] as SessionClosed[] };
  await db.update(hourlyRoles).set({ enabled, updatedAt: new Date() }).where(eq(hourlyRoles.id, role.id));
  const closed = enabled ? [] : await closeAllInRole(db, actor, guild, role.id, "role_disabled", now);
  await recordAudit(db, actor, {
    type: "dkp",
    action: enabled ? "hourly_role.enabled" : "hourly_role.disabled",
    summary: `${actor.name} switched the hourly role ${role.name} ${enabled ? "on" : "off"}${closed.length ? ` (${closed.length} signed out: ${closed.map((c) => c.memberName).join(", ")})` : ""}`,
    entityType: "hourly_role",
    entityId: role.id,
    before: { enabled: role.enabled },
    after: { enabled },
  });
  return { role: { ...role, enabled }, changed: true, closed };
}

/** Removes a role. Everyone in it is signed out and paid; past sessions keep it. */
export async function removeHourlyRole(db: Tx, actor: Actor, guild: GuildLike, roleId: number, now = new Date()) {
  requireEditor(guild, actor);
  const role = await findRole(db, roleId);
  if (!role) throw new UserError("That hourly role no longer exists.");
  await db.update(hourlyRoles).set({ enabled: false, updatedAt: new Date() }).where(eq(hourlyRoles.id, role.id));
  const closed = await closeAllInRole(db, actor, guild, role.id, "role_removed", now);
  await db.update(hourlyRoles).set({ archivedAt: now }).where(eq(hourlyRoles.id, role.id));
  await db.delete(hourlyRoleMobValues).where(eq(hourlyRoleMobValues.roleId, role.id));
  await recordAudit(db, actor, {
    type: "dkp",
    action: "hourly_role.removed",
    summary: `${actor.name} removed the hourly role ${role.name}${closed.length ? ` (${closed.length} signed out)` : ""}`,
    entityType: "hourly_role",
    entityId: role.id,
    before: { name: role.name, perHour: role.perHour },
  });
  return { role, closed };
}

export interface MobRoleValuesInput {
  roleId: number;
  perHour: number | null;
  maxHours: number | null;
  maxCount: number | null;
  /** This mob's own instructions; blank = the role's. */
  instructions: string | null;
  /** The role is switched off for this mob. */
  disabled: boolean;
}

/**
 * A raid mob's own settings for the hourly roles that can be overridden per
 * mob (DKP Values > Mob Values): rate, limits, instructions (blank = the
 * role's), and an off switch for this mob alone. Switching a role off for a
 * mob signs out everyone holding it there, paid up to that moment.
 */
export async function saveMobHourlyRoleValues(db: Tx, actor: Actor, guild: GuildLike, mobId: number, entries: MobRoleValuesInput[], now = new Date()) {
  requireEditor(guild, actor);
  const [mob] = await db.select().from(mobs).where(eq(mobs.id, mobId));
  if (!mob) throw new UserError("That mob no longer exists.");
  return db.transaction(async (tx) => {
    let changed = 0;
    for (const e of entries) {
      const role = await findRole(tx, e.roleId);
      if (!role) throw new UserError("One of those hourly roles no longer exists.");
      if (!role.mobOverride) throw new UserError(`${role.name} can't be overridden per mob.`);
      if (role.windowOnly && !hasSpawnWindow(mob)) throw new UserError(`Only raid mobs with a respawn variance have ${role.name} values.`);
      const next = {
        perHour: cleanRate(e.perHour, `${mob.name}'s ${role.name} DKP per hour`),
        maxMinutes: cleanMaxMinutes(e.maxHours, `${mob.name}'s ${role.name} max time`),
        maxCount: cleanMaxCount(e.maxCount, `${mob.name}'s ${role.name} max in role`),
        instructions: cleanInstructions(e.instructions, `${mob.name}'s ${role.name} instructions`),
        disabled: !!e.disabled,
      };
      // The same text as the role's is not an override.
      if (next.instructions === role.instructions) next.instructions = null;
      const [had] = await tx
        .select()
        .from(hourlyRoleMobValues)
        .where(and(eq(hourlyRoleMobValues.roleId, role.id), eq(hourlyRoleMobValues.mobId, mobId)));
      const prev = { perHour: had?.perHour ?? null, maxMinutes: had?.maxMinutes ?? null, maxCount: had?.maxCount ?? null, instructions: had?.instructions ?? null, disabled: had?.disabled ?? false };
      const changes: string[] = [];
      const show = (v: number | null) => (v === null ? "role default" : String(v));
      if (prev.perHour !== next.perHour) changes.push(`DKP per hour ${show(prev.perHour)} → ${show(next.perHour)}`);
      if (prev.maxMinutes !== next.maxMinutes) changes.push(`max time ${prev.maxMinutes === null ? "role default" : formatLimit(prev.maxMinutes)} → ${next.maxMinutes === null ? "role default" : formatLimit(next.maxMinutes)}`);
      if (prev.maxCount !== next.maxCount) changes.push(`max in role ${show(prev.maxCount)} → ${show(next.maxCount)}`);
      if (prev.instructions !== next.instructions) changes.push(next.instructions ? "instructions edited" : "instructions back to the role's");
      if (prev.disabled !== next.disabled) changes.push(next.disabled ? "switched off for this mob" : "switched back on for this mob");
      if (!changes.length) continue;
      if (next.perHour === null && next.maxMinutes === null && next.maxCount === null && next.instructions === null && !next.disabled) {
        await tx.delete(hourlyRoleMobValues).where(and(eq(hourlyRoleMobValues.roleId, role.id), eq(hourlyRoleMobValues.mobId, mobId)));
      } else {
        await tx
          .insert(hourlyRoleMobValues)
          .values({ roleId: role.id, mobId, ...next })
          .onConflictDoUpdate({ target: [hourlyRoleMobValues.roleId, hourlyRoleMobValues.mobId], set: { ...next, updatedAt: new Date() } });
      }
      // One audit entry per value changed.
      for (const c of changes) {
        await recordAudit(tx, actor, {
          type: "dkp",
          action: "mob_hourly_role.changed",
          summary: `${actor.name} changed ${mob.name}'s ${role.name} value: ${c}`,
          entityType: "mob",
          entityId: mobId,
          before: { roleId: role.id, ...prev },
          after: { roleId: role.id, ...next },
        });
      }
      changed += changes.length;
      if (next.disabled && !prev.disabled) await closeAllInRole(tx, actor, guild, role.id, "role_disabled", now, mobId);
    }
    return { changed };
  });
}

// ---------------------------------------------------------------------------
// Signing in and out (/role start, /role stop)
// ---------------------------------------------------------------------------

/** Someone signed in to an hourly role right now. */
export interface RoleHolder {
  sessionId: number;
  memberId: string;
  name: string;
  roleId: number;
  roleName: string;
  roleIcon: string;
  mobId: number | null;
  mobName: string | null;
  since: Date;
}

/** Everyone signed in to an hourly role right now, oldest first. */
export async function openRoleHolders(db: Tx): Promise<RoleHolder[]> {
  const rows = await db
    .select({ id: trackingSessions.id, memberId: trackingSessions.memberId, name: members.displayName, roleId: hourlyRoles.id, roleName: hourlyRoles.name, icon: hourlyRoles.icon, mobId: trackingSessions.mobId, mobName: mobs.name, since: trackingSessions.signedInAt })
    .from(trackingSessions)
    .innerJoin(hourlyRoles, eq(hourlyRoles.id, trackingSessions.roleId))
    .leftJoin(mobs, eq(mobs.id, trackingSessions.mobId))
    .leftJoin(members, eq(members.discordId, trackingSessions.memberId))
    .where(isNull(trackingSessions.signedOutAt))
    .orderBy(asc(trackingSessions.signedInAt));
  return rows.map((r) => ({ sessionId: r.id, memberId: r.memberId, name: r.name ?? r.memberId, roleId: r.roleId, roleName: r.roleName, roleIcon: roleIcon(r), mobId: r.mobId, mobName: r.mobName, since: r.since }));
}

/** "Tracking on Zladen", "Logistics". */
function holding(roleName: string, mobName: string | null) {
  return mobName ? `${roleName} on ${mobName}` : roleName;
}

function requireRoleUser(guild: GuildLike, actor: Actor, role: HourlyRole) {
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use this.");
  // Spawn-window roles are part of mob timers; the rest are part of DKP.
  if (role.windowOnly ? !featureEnabled(guild.settings, "timers", actor.access) : !dkpVisible(guild, actor.access)) {
    throw new PermissionError(role.windowOnly ? "Mob timers aren't turned on for you yet." : "Hourly roles aren't turned on for you yet.");
  }
}

/**
 * /role start: signs someone in to an hourly role that's switched on. Roles
 * that require a mob need one; spawn-window roles take only mobs
 * with a variance, not while popped and not before the window opens. One role
 * at a time, and never more people than the role's (or mob's) limit.
 */
export async function startRole(db: Tx, actor: Actor, guild: GuildLike, input: { role: string | number; mob?: string | null }, now = new Date()) {
  if (!actor.discordId) throw new UserError("Hourly roles need a Discord member.");
  const role = await findRole(db, input.role);
  if (!role) throw new UserError(`There's no hourly role called ${String(input.role).trim()}. Officers add them in Admin > DKP Values.`);
  requireRoleUser(guild, actor, role);
  if (!role.enabled) throw new UserError(`${role.name} is switched off right now.`);
  // A mob typed for a role that isn't tied to mobs is left out.
  const mobName = (roleTakesMob(role) && input.mob?.trim()) || null;
  if (role.requiresMob && !mobName) throw new UserError(`${role.name} needs a mob. Pick one in the mob box.`);
  let mob: typeof mobs.$inferSelect | null = null;
  let timer: MobTimer | null = null;
  if (mobName) {
    [mob = null] = await db
      .select()
      .from(mobs)
      .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), sql`lower(${mobs.name}) = ${mobName.toLowerCase()}`))
      .limit(1);
    if (!mob) throw new UserError(`There's no mob called ${mobName}. Officers add mobs in Admin > Taxonomy.`);
    if (role.windowOnly) {
      if (mob.respawnMinutes === null || mob.varianceMinutes <= 0) throw new UserError(`${mob.name} has no spawn window (it needs a respawn time with a variance), so ${role.name} doesn't apply to it.`);
      timer = mobTimer(mob, now);
      if (timer.status === "popped") throw new UserError(`${mob.name} is already up. ${role.name} starts again once its time of death is recorded.`);
      if (timer.status === "upcoming") throw new UserError(`${mob.name}'s window isn't open yet. It opens in ${formatSpan(timer.at!.getTime() - now.getTime())}.`);
    }
  }
  const [open] = (await openRoleHolders(db)).filter((h) => h.memberId === actor.discordId);
  if (open) {
    const same = open.roleId === role.id && open.mobId === (mob?.id ?? null);
    const what = holding(open.roleName, open.mobName);
    throw new UserError(same ? `You're already signed in as ${what}.` : `You're signed in as ${what}. Use /role stop first.`);
  }
  const [member] = await db.select({ id: members.discordId }).from(members).where(eq(members.discordId, actor.discordId));
  if (!member) throw new UserError("You aren't on the roster yet. Try again in a minute.");
  const discordId = actor.discordId;
  return db.transaction(async (tx) => {
    // The role row is locked so two people can't take the last spot at once.
    const [locked] = await tx.select().from(hourlyRoles).where(eq(hourlyRoles.id, role.id)).for("update");
    if (!locked || locked.archivedAt || !locked.enabled) throw new UserError(`${role.name} is switched off right now.`);
    const [own] = mob
      ? await tx
          .select()
          .from(hourlyRoleMobValues)
          .where(and(eq(hourlyRoleMobValues.roleId, role.id), eq(hourlyRoleMobValues.mobId, mob.id)))
      : [];
    if (mob && locked.mobOverride && own?.disabled) throw new UserError(`${role.name} is switched off for ${mob.name} right now.`);
    const terms = hourlyRoleTerms(locked, own);
    if (terms.maxCount !== null) {
      const holders = (await openRoleHolders(tx)).filter((h) => h.roleId === role.id && h.mobId === (mob?.id ?? null));
      if (holders.length >= terms.maxCount) {
        const spots = `${terms.maxCount} ${terms.maxCount === 1 ? "spot" : "spots"}`;
        throw new UserError(`${role.name}${mob ? ` on ${mob.name}` : ""} is full (${spots}): ${holders.map((h) => h.name).join(", ")}.`);
      }
    }
    const [session] = await tx
      .insert(trackingSessions)
      .values({ memberId: discordId, roleId: role.id, mobId: mob?.id ?? null, signedInAt: now })
      .onConflictDoNothing()
      .returning();
    if (!session) throw new UserError("You're already signed in to an hourly role. Use /role stop first.");
    // Audited in three entries: start (the clock starts), stop (time and payout worked out), then the payment.
    await recordAudit(tx, actor, {
      // Signing in and out is a Timers ⏰ entry; the payment and every settings change are DKP entries (Dustin, 2026-12-27).
      type: "timers",
      action: "hourly_role.start",
      summary: `${actor.name} started ${holding(role.name, mob?.name ?? null)} (clock started)`,
      entityType: "tracking_session",
      entityId: session.id,
      after: { roleId: role.id, mobId: mob?.id ?? null },
    });
    return { session, role: locked, mob, timer, terms, instructions: instructionsFor(locked, own, mob?.name ?? null) };
  });
}

/** Someone's highest-level character (ties by name), or null with none. */
async function leadCharacter(db: Tx, memberId: string) {
  const [c] = await db
    .select({ id: characters.id, name: characters.name })
    .from(characters)
    .where(eq(characters.memberId, memberId))
    .orderBy(sql`${characters.level} desc nulls last`, asc(sql`lower(${characters.name})`))
    .limit(1);
  return c ?? null;
}

export type HourlyCloseReason = "stopped" | "officer" | "popped" | "tod" | "time_limit" | "role_disabled" | "role_removed" | "raid_started";
const CLOSE_WHY: Record<HourlyCloseReason, string> = {
  stopped: "",
  officer: "stopped by an officer",
  popped: "the mob popped",
  tod: "a time of death was recorded",
  time_limit: "reached the time limit",
  role_disabled: "the role was switched off",
  role_removed: "the role was removed",
  raid_started: "the mob's raid started",
};

export interface SessionClosed {
  sessionId: number;
  memberId: string;
  memberName: string;
  roleName: string;
  mobName: string | null;
  ms: number;
  amount: number | null;
  characterName: string | null;
}

/**
 * Closes one open session at `at` and pays it (while points are on): the
 * rate in force per hour, rounded down, to their highest-level character.
 * Not tied to an event, so it counts right away.
 */
async function closeSession(db: Tx, actor: Actor, guild: GuildLike, sessionId: number, reason: HourlyCloseReason, at: Date): Promise<SessionClosed | null> {
  return db.transaction(async (tx) => {
    const [s] = await tx
      .select({ session: trackingSessions, role: hourlyRoles, mobName: mobs.name, own: hourlyRoleMobValues, memberName: members.displayName })
      .from(trackingSessions)
      .innerJoin(hourlyRoles, eq(hourlyRoles.id, trackingSessions.roleId))
      .leftJoin(mobs, eq(mobs.id, trackingSessions.mobId))
      .leftJoin(hourlyRoleMobValues, and(eq(hourlyRoleMobValues.roleId, trackingSessions.roleId), eq(hourlyRoleMobValues.mobId, trackingSessions.mobId)))
      .leftJoin(members, eq(members.discordId, trackingSessions.memberId))
      .where(and(eq(trackingSessions.id, sessionId), isNull(trackingSessions.signedOutAt)))
      .for("update", { of: trackingSessions });
    if (!s) return null;
    const ms = at.getTime() - s.session.signedInAt.getTime();
    const pointsOn = (guild.settings.features.dkp ?? "off") !== "off";
    const perHour = hourlyRoleTerms(s.role, s.own).perHour;
    // Time before DKP started earns nothing: a session that was open then is paid from that moment.
    const dkpStart = guild.settings.dkp?.startAt ? new Date(guild.settings.dkp.startAt).getTime() : null;
    const paidMs = dkpStart === null ? ms : Math.max(0, at.getTime() - Math.max(s.session.signedInAt.getTime(), dkpStart));
    const amount = pointsOn ? hourlyPayout(perHour, paidMs) : null;
    const lead = await leadCharacter(tx, s.session.memberId);
    await tx
      .update(trackingSessions)
      .set({ signedOutAt: at, closedReason: reason, stoppedBy: reason === "stopped" || reason === "officer" ? actor.discordId : null, characterId: lead?.id ?? null, dkpPaid: amount })
      .where(eq(trackingSessions.id, sessionId));
    const who = s.memberName ?? s.session.memberId;
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    const why = reason === "officer" ? `stopped by ${actor.name}` : CLOSE_WHY[reason];
    const payoutText = amount === null ? "" : `: ${formatSpan(paidMs)} × ${perHour}/hour = ${amount} DKP`;
    await recordAudit(tx, actor, {
      type: "timers",
      action: "hourly_role.stop",
      summary: `${who} stopped ${holding(s.role.name, s.mobName)} after ${formatSpan(ms)}${why ? ` (${why})` : ""}${payoutText}`,
      entityType: "tracking_session",
      entityId: sessionId,
      after: { roleId: s.role.id, mobId: s.session.mobId, minutes, reason, perHour, payout: amount },
    });
    if (amount) {
      const label = `${s.role.name}${s.mobName ? `: ${s.mobName}` : ""}`;
      const rows = await tx
        .insert(dkpLedger)
        .values({ memberId: s.session.memberId, characterId: lead?.id ?? null, amount, reason: "tracking", trackingSessionId: sessionId, label, note: formatSpan(ms), createdBy: actor.discordId })
        .returning();
      await auditLedgerRows(tx, actor, rows, { action: "dkp.hourly_role_paid", context: `${label} paid` });
    }
    return { sessionId, memberId: s.session.memberId, memberName: who, roleName: s.role.name, mobName: s.mobName, ms, amount, characterName: lead?.name ?? null };
  });
}

/**
 * /role stop: signs you out of your hourly role, or (officers) someone else
 * out of theirs. Pass the Discord id of whoever to stop, or null for yourself.
 */
export async function stopRole(db: Tx, actor: Actor, guild: GuildLike, targetId: string | null, now = new Date()) {
  if (!actor.access?.isGuildMember && !isOfficer(actor.access)) throw new PermissionError("Only guild applicants and members can use this.");
  const target = targetId?.trim() || actor.discordId;
  if (!target) throw new UserError("Hourly roles need a Discord member.");
  const other = target !== actor.discordId;
  if (other && !isOfficer(actor.access)) throw new PermissionError("Only officers can sign someone else out.");
  const [open] = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .where(and(eq(trackingSessions.memberId, target), isNull(trackingSessions.signedOutAt)));
  if (!open) throw new UserError(other ? "They aren't signed in to an hourly role." : "You aren't signed in to an hourly role.");
  const r = await closeSession(db, actor, guild, open.id, other ? "officer" : "stopped", now);
  if (!r) throw new UserError("That session just ended.");
  return r;
}

/** A mob popped or died: everyone holding a spawn-window role on it is signed out. */
export async function closeWindowRolesForMob(db: Tx, actor: Actor, guild: GuildLike, mobId: number, reason: "popped" | "tod", at = new Date()) {
  const open = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .innerJoin(hourlyRoles, eq(hourlyRoles.id, trackingSessions.roleId))
    .where(and(eq(trackingSessions.mobId, mobId), eq(hourlyRoles.windowOnly, true), isNull(trackingSessions.signedOutAt)));
  const closed = [];
  for (const s of open) {
    const r = await closeSession(db, actor, guild, s.id, reason, at);
    if (r) closed.push(r);
  }
  return closed;
}

/**
 * A raid for a mob started: everyone holding any hourly role on that mob is
 * signed out (the job there is over). Roles on other mobs, and roles not tied
 * to a mob, carry on through the raid (Dustin, 2026-12-27).
 */
export async function closeRolesForRaid(db: Tx, guild: GuildLike, mobId: number, at = new Date()) {
  const open = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .where(and(eq(trackingSessions.mobId, mobId), isNull(trackingSessions.signedOutAt)));
  const closed = [];
  for (const s of open) {
    const r = await closeSession(db, SYSTEM_ACTOR, guild, s.id, "raid_started", at);
    if (r) closed.push(r);
  }
  return closed;
}

/** Sessions left running past their role's (or mob's) max time are closed at the limit (paid up to there). Run by the bot every minute. */
export async function closeOverdueRoles(db: Tx, guild: GuildLike, now = new Date()) {
  const open = await db
    .select({ id: trackingSessions.id, since: trackingSessions.signedInAt, role: hourlyRoles, own: hourlyRoleMobValues })
    .from(trackingSessions)
    .innerJoin(hourlyRoles, eq(hourlyRoles.id, trackingSessions.roleId))
    .leftJoin(hourlyRoleMobValues, and(eq(hourlyRoleMobValues.roleId, trackingSessions.roleId), eq(hourlyRoleMobValues.mobId, trackingSessions.mobId)))
    .where(isNull(trackingSessions.signedOutAt));
  const closed = [];
  for (const s of open) {
    const { maxMinutes } = hourlyRoleTerms(s.role, s.own);
    if (maxMinutes === null) continue;
    const limit = new Date(s.since.getTime() + maxMinutes * 60_000);
    if (limit > now) continue;
    const r = await closeSession(db, SYSTEM_ACTOR, guild, s.id, "time_limit", limit);
    if (r) closed.push(r);
  }
  return closed;
}

// ---------------------------------------------------------------------------
// Pickers for the Discord commands
// ---------------------------------------------------------------------------

/** Hourly roles someone can sign in to now (switched on), for /role start. `all` lists switched-off ones too (officers' enable and disable). */
export async function suggestHourlyRoles(db: Tx, text: string, { all = false, limit = 25 }: { all?: boolean; limit?: number } = {}) {
  const q = text.trim().toLowerCase();
  const roles = await listHourlyRoles(db, { enabledOnly: !all });
  return roles.filter((r) => !q || r.name.toLowerCase().includes(q)).slice(0, limit);
}

/**
 * The mobs /role start offers for the role typed so far. `none` = the role
 * isn't tied to mobs. Roles switched off for a mob leave it out, and
 * spawn-window roles list only mobs that can be tracked right now (window
 * open or no time of death known, and not popped).
 */
export async function suggestRoleMobs(db: Tx, roleName: string | null, text: string, { limit = 25, now = new Date() }: { limit?: number; now?: Date } = {}) {
  const role = roleName?.trim() ? await findRole(db, roleName) : null;
  if (role && !roleTakesMob(role)) return { role, none: true, mobs: [] as { id: number; name: string }[] };
  const q = text.trim().replace(/[%_\\]/g, "");
  const windowOnly = role?.windowOnly ?? false;
  const rows = await db
    .select()
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), windowOnly ? isNotNull(mobs.respawnMinutes) : undefined, windowOnly ? sql`${mobs.varianceMinutes} > 0` : undefined, q ? ilike(mobs.name, `%${q}%`) : undefined))
    .orderBy(sql`case when lower(${mobs.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, mobs.name);
  const off = role?.mobOverride
    ? new Set((await db.select({ mobId: hourlyRoleMobValues.mobId }).from(hourlyRoleMobValues).where(and(eq(hourlyRoleMobValues.roleId, role.id), eq(hourlyRoleMobValues.disabled, true)))).map((r) => r.mobId))
    : new Set<number>();
  const ok = rows.filter((m) => {
    if (off.has(m.id)) return false;
    if (!windowOnly) return true;
    const status = mobTimer(m, now).status;
    return status !== "popped" && status !== "upcoming";
  });
  return { role, none: false, mobs: ok.slice(0, limit).map((m) => ({ id: m.id, name: m.name })) };
}

/** People signed in to an hourly role now, for /role stop's user picker. */
export async function suggestRoleHolders(db: Tx, text: string, limit = 25) {
  const q = text.trim().toLowerCase();
  const all = await openRoleHolders(db);
  return all.filter((t) => !q || t.name.toLowerCase().includes(q) || t.roleName.toLowerCase().includes(q) || (t.mobName ?? "").toLowerCase().includes(q)).slice(0, limit);
}

/** Someone's recent sessions, newest first (for tests and history). */
export async function roleSessionHistory(db: Tx, memberId: string, limit = 20) {
  return db.select().from(trackingSessions).where(eq(trackingSessions.memberId, memberId)).orderBy(desc(trackingSessions.signedInAt)).limit(limit);
}

// ---------------------------------------------------------------------------
// "Your role ended" DMs (sent by the bot for every closed session)
// ---------------------------------------------------------------------------

/** Closed sessions older than this are no longer worth a DM (e.g. after a long outage). */
export const ROLE_NOTICE_MAX_AGE_MS = 6 * 3_600_000;

export interface RoleNotice {
  id: number;
  memberId: string;
  roleName: string;
  roleIcon: string;
  mobName: string | null;
  reason: HourlyCloseReason;
  ms: number;
  amount: number | null;
  characterName: string | null;
}

/** Closed sessions whose DM hasn't gone out yet. */
export async function pendingRoleNotices(db: Tx, now = new Date()): Promise<RoleNotice[]> {
  const rows = await db
    .select({ s: trackingSessions, roleName: hourlyRoles.name, icon: hourlyRoles.icon, mobName: mobs.name, characterName: characters.name })
    .from(trackingSessions)
    .innerJoin(hourlyRoles, eq(hourlyRoles.id, trackingSessions.roleId))
    .leftJoin(mobs, eq(mobs.id, trackingSessions.mobId))
    .leftJoin(characters, eq(characters.id, trackingSessions.characterId))
    .where(and(isNotNull(trackingSessions.signedOutAt), isNull(trackingSessions.notifiedAt), gte(trackingSessions.signedOutAt, new Date(now.getTime() - ROLE_NOTICE_MAX_AGE_MS))))
    .orderBy(asc(trackingSessions.signedOutAt));
  return rows.map((r) => ({
    id: r.s.id,
    memberId: r.s.memberId,
    roleName: r.roleName,
    roleIcon: roleIcon(r),
    mobName: r.mobName,
    reason: (r.s.closedReason ?? "stopped") as HourlyCloseReason,
    ms: r.s.signedOutAt!.getTime() - r.s.signedInAt.getTime(),
    amount: r.s.dkpPaid,
    characterName: r.characterName,
  }));
}

/** Marks a session's DM as sent (before sending, so a restart can't send it twice). False if already taken. */
export async function claimRoleNotice(db: Tx, id: number): Promise<boolean> {
  const r = await db
    .update(trackingSessions)
    .set({ notifiedAt: new Date() })
    .where(and(eq(trackingSessions.id, id), isNull(trackingSessions.notifiedAt)))
    .returning({ id: trackingSessions.id });
  return r.length > 0;
}

const NOTICE_REASON: Record<HourlyCloseReason, string> = {
  stopped: "you stopped it",
  officer: "an officer stopped it",
  popped: "the mob popped",
  tod: "a time of death was recorded",
  time_limit: "it reached its time limit",
  role_disabled: "officers switched the role off",
  role_removed: "officers removed the role",
  raid_started: "the mob's raid started",
};

/** The DM text. Points are mentioned only when the member can see them. */
export function roleNoticeText(n: RoleNotice, showPoints: boolean) {
  const points = showPoints && n.amount !== null ? ` You earned **${n.amount}** DKP${n.characterName ? ` on ${n.characterName}` : ""}.` : "";
  return `${n.roleIcon} Your **${n.roleName}** role${n.mobName ? ` on **${n.mobName}**` : ""} has ended: ${NOTICE_REASON[n.reason]}. You were signed in for ${formatSpan(n.ms)}.${points}`;
}
