import { and, asc, eq, gte, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { attendance, characters, classes, classGroups, dkpLedger, eventImages, mobs, eventLoot, eventSeries, eventInterestNudges, eventSignups, events, eventTicks, itemAwards, members, tickAttendance, type Tx } from "@tn/db";
import type { Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { canCreateEventType, classGroupMap, cleanCap, cleanRoleSlots, getEventType, listClassGroups, mobLinkOf, type ClassGroup, type EventType, type RoleSlot } from "./event-taxonomy";
import { isUniqueViolation, PermissionError, UserError } from "./errors";
import { featureEnabled, featureInTesting } from "./guild-settings";
import { formatDateTime } from "./format";
import { addZonedDays, toZonedInputs, zonedParts, zonedTimeToUtc } from "./zoned-time";
import { getMob } from "./mobs";
import { closeRolesForRaid } from "./hourly-roles";
import { MAX_LEVEL } from "./roster";
import { currentValues } from "./dkp";
import { reverseEventLedger } from "./ledger";
import { quakeActive } from "./timers";

/** Hourly attendance checkpoints stop after this many hours. */
export const MAX_TICKS = 12;
export const TICK_MINUTES = 60;
/** Ending a raid more than this long after its last On time or hourly check takes one final hourly check (Dustin, 2026-12-23). */
export const FINAL_CHECK_MINUTES = 30;
/** An active event closes on its own this long after it starts. */
export const AUTO_CLOSE_HOURS = 24;
/** Officers and the creator are told this long before the automatic close. */
export const CLOSE_WARNING_HOURS = 3;
/** Signups missing from attendance are pinged this long before the archive. */
export const NO_SHOW_PING_HOURS = 24;
/** Longest custom reminder: one week. */
export const MAX_REMINDER_MINUTES = 7 * 24 * 60;
export const MAX_CUSTOM_ROLES = 6;

export type EventRow = typeof events.$inferSelect;
export type SignupStatus = "going" | "tentative" | "declined";

/** Kill checkpoints are numbered from here (100 = Kill 1), after the 13 timed ones. */
export const KILL_IDX_BASE = 100;
/** The time of death checkpoint (one per event, mobs with a spawn variance). */
export const TOD_IDX = 99;

/** No Kill checkpoints (failed attempts at an hourly raid) are numbered from here (200 = No Kill 1). */
export const NOKILL_IDX_BASE = 200;

export function tickLabel(idx: number) {
  if (idx === TOD_IDX) return "Time of death";
  if (idx >= NOKILL_IDX_BASE) return `No Kill ${idx - NOKILL_IDX_BASE + 1}`;
  if (idx >= KILL_IDX_BASE) return `Kill ${idx - KILL_IDX_BASE + 1}`;
  return idx === 0 ? "On time" : `Hour ${idx}`;
}

/** "Kill 2: Zladen" for a kill with a known mob, else the plain label. */
export function checkpointLabel(t: { idx: number; missed?: boolean }, mobName?: string | null) {
  const base = t.idx >= KILL_IDX_BASE && t.idx < NOKILL_IDX_BASE && mobName ? `${tickLabel(t.idx)}: ${mobName}` : tickLabel(t.idx);
  return t.missed ? `${base} (missed)` : base;
}

export type ChannelSlot = { id: string; position: number; startAt: Date; eventId: number };

/**
 * Keeps one category's event channels in date order, soonest at the top.
 * Given where each event channel sits now, returns the channels to move and
 * their new positions, or nothing when they're already in order. The event
 * channels trade places among the positions they already hold, so any other
 * channel in the category stays where it is. Pure.
 */
export function channelOrderMoves(channels: ChannelSlot[]): { id: string; position: number }[] {
  // Discord shows channels by position, then by id (older first).
  const byId = (a: string, b: string) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0);
  const current = [...channels].sort((a, b) => a.position - b.position || byId(a.id, b.id));
  const wanted = [...channels].sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.eventId - b.eventId);
  if (wanted.every((c, i) => c.id === current[i]!.id)) return [];
  let slots = current.map((c) => c.position);
  // Shared positions can't express an order: spread them out from the first.
  if (slots.some((p, i) => i > 0 && p === slots[i - 1])) slots = slots.map((_, i) => slots[0]! + i);
  return wanted.map((c, i) => ({ id: c.id, position: slots[i]! })).filter((m) => channels.find((c) => c.id === m.id)!.position !== m.position);
}

const CHANNEL_MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The event's Discord channel name: dec-20-sunday-raid, or dec-20-nodkp-crypt-group for an event that awards no DKP. */
export function channelName(ev: Pick<EventRow, "title" | "startAt"> & { awardsDkp?: boolean }, timezone: string) {
  const p = zonedParts(ev.startAt, timezone);
  const slug = ev.title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 70);
  return `${CHANNEL_MONTHS[p.month - 1]}-${p.day}-${ev.awardsDkp === false ? "nodkp-" : ""}${slug || "event"}`;
}

/**
 * The mark in front of a raid's channel name while it runs: 🟢 active, 🟡 paused.
 * Nothing before it starts or once it's stopped, closed or archived, and nothing
 * on an event that awards no DKP (those aren't raids and have no pause or stop).
 */
export function channelStatusMark(ev: Pick<EventRow, "status" | "endedAt" | "checksPausedAt"> & { awardsDkp?: boolean }) {
  if (ev.awardsDkp === false || ev.status !== "live" || ev.endedAt) return "";
  return ev.checksPausedAt ? "🟡" : "🟢";
}

/** The channel name as Discord should show it now: the status mark, then channelName. */
export function liveChannelName(ev: Parameters<typeof channelName>[0] & Parameters<typeof channelStatusMark>[0], timezone: string) {
  return `${channelStatusMark(ev)}${channelName(ev, timezone)}`;
}

export const STATUS_LABEL: Record<EventRow["status"], string> = {
  scheduled: "Scheduled",
  live: "Active",
  closed: "Closed",
  archived: "Archived",
  cancelled: "Cancelled",
  awaiting_payout: "Closed",
  paid: "Closed",
};

/** Officers create events of every type, and events with no type. */
export function canCreateEvents(access: Access | null | undefined) {
  return !!access && access.isOfficer;
}

/**
 * Whether someone may create an event of this type (null = no type). Each
 * event type names the lowest role that may create its events (Dustin,
 * 2026-12-23); an event with no type is for officers.
 */
export function canCreateEventOf(access: Access | null | undefined, type: Pick<EventType, "createLevel"> | null | undefined) {
  return type ? canCreateEventType(access, type) : canCreateEvents(access);
}

/** Whether someone can create any event at all: the New event button and page. */
export function canCreateAnyEvent(access: Access | null | undefined, types: Pick<EventType, "createLevel" | "active">[]) {
  return canCreateEvents(access) || types.some((t) => t.active && canCreateEventType(access, t));
}

type GuildLike = { settings: Pick<GuildSettings, "features">; timezone: string };

function requireFeature(guild: GuildLike, access: Access | null | undefined) {
  if (!featureEnabled(guild.settings, "events", access)) throw new PermissionError("Events aren't turned on for you yet.");
}

/** Who may edit, cancel, or stop repeating an event: officers (and Guild Leaders/Admins), or whoever created it. */
export function canEditEvent(access: Access | null | undefined, actorId: string | null | undefined, ev: Pick<EventRow, "createdBy">) {
  if (!access) return false;
  if (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin) return true;
  // Whoever created it could create its type; they keep their own event while they're in the guild.
  return !!actorId && ev.createdBy === actorId && access.isGuildMember;
}

function requireEditor(guild: GuildLike, actor: Actor, ev: Pick<EventRow, "createdBy">) {
  requireFeature(guild, actor.access);
  if (!canEditEvent(actor.access, actor.discordId, ev)) throw new PermissionError("Only officers or the event's creator can change it.");
}

function requireCreator(guild: GuildLike, actor: Actor, type: EventType | null) {
  requireFeature(guild, actor.access);
  if (canCreateEventOf(actor.access, type)) return;
  throw new PermissionError(type ? `Your role can't create ${type.name} events. Pick another event type.` : "Only officers can create an event with no event type. Pick an event type.");
}

// ---------------------------------------------------------------------------
// No-DKP events and DKP raids (Dustin, 2026-12-23)
// ---------------------------------------------------------------------------

/** Refuses attendance, items, kills, bonuses and raid controls on an event that doesn't award DKP. */
export function requireDkpEvent(ev: Pick<EventRow, "awardsDkp">, what: string) {
  if (!ev.awardsDkp) throw new UserError(`This event doesn't award DKP, so it has no ${what}.`);
}

/** A no-DKP event can't start from this long before a DKP raid starts... */
export const RAID_CONFLICT_BEFORE_MINUTES = 30;
/** ...until this long after it starts (events have no end time). */
export const RAID_CONFLICT_AFTER_MINUTES = 240;

/** A DKP raid and the time around it that no-DKP events must keep clear of. */
export interface RaidWindow {
  title: string;
  startAt: Date;
  from: Date;
  to: Date;
}

export function raidWindow(ev: Pick<EventRow, "title" | "startAt">, now = new Date(), running = false): RaidWindow {
  const to = ev.startAt.getTime() + RAID_CONFLICT_AFTER_MINUTES * 60_000;
  return {
    title: ev.title,
    startAt: ev.startAt,
    from: new Date(ev.startAt.getTime() - RAID_CONFLICT_BEFORE_MINUTES * 60_000),
    // A raid still running past its usual length blocks until it's ended.
    to: new Date(running ? Math.max(to, now.getTime()) : to),
  };
}

/** The first of the windows a start time falls in. Pure. */
export function conflictingRaid<T extends { from: Date; to: Date }>(startAt: Date, windows: T[]): T | undefined {
  const t = startAt.getTime();
  return windows.find((w) => t >= w.from.getTime() && t <= w.to.getTime());
}

/**
 * The DKP raids whose windows touch [from, to): scheduled and running events
 * that award DKP, and the coming weeks of weekly ones (which aren't stored
 * until the week before starts). Test events only count for other test events.
 */
export async function dkpRaidWindows(db: Tx, timezone: string, from: Date, to: Date, { testMode = false, exceptEventId, now = new Date() }: { testMode?: boolean; exceptEventId?: number; now?: Date } = {}): Promise<RaidWindow[]> {
  const lo = new Date(from.getTime() - RAID_CONFLICT_AFTER_MINUTES * 60_000 - AUTO_CLOSE_HOURS * 3_600_000);
  const hi = new Date(to.getTime() + RAID_CONFLICT_BEFORE_MINUTES * 60_000);
  const [stored, coming] = await Promise.all([
    db
      .select()
      .from(events)
      .where(and(eq(events.awardsDkp, true), eq(events.testMode, testMode), inArray(events.status, ["scheduled", "live"]), gte(events.startAt, lo), lt(events.startAt, hi))),
    projectedOccurrences(db, lo, hi, timezone, now),
  ]);
  return [
    ...stored.filter((e) => e.id !== exceptEventId).map((e) => raidWindow(e, now, e.status === "live" && !e.endedAt)),
    ...coming.filter((u) => u.awardsDkp && u.testMode === testMode).map((u) => raidWindow(u, now)),
  ]
    .filter((w) => w.to >= from && w.from < to)
    .sort((a, b) => a.startAt.getTime() - b.startAt.getTime());
}

/** No-DKP events (scheduled, and coming weeks of weekly ones) starting in [from, to): an officer scheduling a DKP raid is warned about them. */
export async function noDkpEventStarts(db: Tx, timezone: string, from: Date, to: Date, { testMode = false, exceptEventId, now = new Date() }: { testMode?: boolean; exceptEventId?: number; now?: Date } = {}) {
  const [stored, coming] = await Promise.all([
    db
      .select({ id: events.id, title: events.title, startAt: events.startAt })
      .from(events)
      .where(and(eq(events.awardsDkp, false), eq(events.testMode, testMode), eq(events.status, "scheduled"), gte(events.startAt, from), lt(events.startAt, to))),
    projectedOccurrences(db, from, to, timezone, now),
  ]);
  return [...stored.filter((e) => e.id !== exceptEventId).map((e) => ({ title: e.title, startAt: e.startAt })), ...coming.filter((u) => !u.awardsDkp && u.testMode === testMode).map((u) => ({ title: u.title, startAt: u.startAt }))].sort(
    (a, b) => a.startAt.getTime() - b.startAt.getTime(),
  );
}

/**
 * A DKP raid was scheduled (or moved) here: the scheduled no-DKP events it now
 * clashes with are marked, so the bot tells each one's creator in its channel.
 * A weekly raid's coming weeks count too. Returns the events marked.
 */
async function flagOverlappedEvents(tx: Tx, guild: GuildLike, raid: { id: number; title: string; startAt: Date; testMode: boolean }, weekly: boolean) {
  const starts = [raid.startAt];
  if (weekly) for (let i = 1; i < SERIES_PREVIEW_WEEKS; i++) starts.push(addZonedDays(raid.startAt, 7 * i, guild.timezone));
  const hit: { id: number; title: string; startAt: Date }[] = [];
  for (const s of starts) {
    const w = raidWindow({ title: raid.title, startAt: s });
    const rows = await tx
      .select({ id: events.id, title: events.title, startAt: events.startAt })
      .from(events)
      .where(and(eq(events.awardsDkp, false), eq(events.testMode, raid.testMode), eq(events.status, "scheduled"), gte(events.startAt, w.from), lte(events.startAt, w.to)));
    for (const r of rows) {
      await tx.update(events).set({ raidConflict: { title: raid.title, startAt: s.toISOString() } }).where(eq(events.id, r.id));
      hit.push(r);
    }
  }
  return hit;
}

/** The bot told the creator of a no-DKP event about the DKP raid scheduled over it. */
export async function clearRaidConflict(db: Tx, eventId: number) {
  await db.update(events).set({ raidConflict: null }).where(eq(events.id, eventId));
}

export function raidConflictMessage(w: RaidWindow, timezone: string, weekly = false) {
  const hours = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);
  return `${weekly ? "One of its weeks" : "That time"} conflicts with the DKP raid ${w.title} (${formatDateTime(w.startAt, timezone)}). Events that don't award DKP can't start from ${hours(RAID_CONFLICT_BEFORE_MINUTES)} before a DKP raid until ${hours(RAID_CONFLICT_AFTER_MINUTES)} after it starts. Pick another time.`;
}

/** Refuses a no-DKP event (and, when weekly, its coming weeks) that would start around a DKP raid. */
async function requireNoRaidConflict(db: Tx, guild: GuildLike, startAt: Date, opts: { testMode: boolean; exceptEventId?: number; weekly?: boolean }) {
  const starts = [startAt];
  if (opts.weekly) for (let i = 1; i < SERIES_PREVIEW_WEEKS; i++) starts.push(addZonedDays(startAt, 7 * i, guild.timezone));
  const windows = await dkpRaidWindows(db, guild.timezone, startAt, new Date(starts[starts.length - 1]!.getTime() + 1), opts);
  for (const [i, s] of starts.entries()) {
    const hit = conflictingRaid(s, windows);
    if (hit) throw new UserError(raidConflictMessage(hit, guild.timezone, i > 0));
  }
}

// ---------------------------------------------------------------------------
// Creating and changing events
// ---------------------------------------------------------------------------

export interface EventConfig {
  typeId: number | null;
  /** Optional mob the event is for. */
  mobId?: number | null;
  title: string;
  description: string | null;
  voiceChannelId: string | null;
  roleSlots: RoleSlot[];
  signupCap: number | null;
  /** Optional minimum character level: 40 to 60 on DKP events; the floor of the level range (1 to 60) on no-DKP events. */
  minLevel?: number | null;
  /** No-DKP events only: the ceiling of the level range (1 to 60). */
  maxLevel?: number | null;
  /** class id → class group id, for this event only. */
  groupOverrides: Record<string, number>;
  /** Cover image for the Discord event. Undefined when changing an event = keep the current one. */
  imageId?: number | null;
  /** Minutes before start to ping signups: null = the server's setting, 0 = none. */
  reminderMinutes?: number | null;
  /** Roles made for this event only. Undefined when changing an event = keep the current ones. */
  customRoles?: CustomRole[];
}

/** A role for one event only: its name, which classes fill it, and how many it needs and takes. */
export interface CustomRole {
  /** The role's id once it exists (editing). */
  id?: number | null;
  name: string;
  classIds: number[];
  required: number;
  allowed: number | null;
}

export interface EventInput extends EventConfig {
  startAt: Date;
  repeatWeekly?: boolean;
}

export const MIN_LEVEL_CHOICES = Array.from({ length: 21 }, (_, i) => 40 + i);

function cleanMinLevel(v: number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (!MIN_LEVEL_CHOICES.includes(v)) throw new UserError("The minimum level must be between 40 and 60.");
  return v;
}

/**
 * The level range of an event that awards no DKP: a floor and a ceiling, each
 * 1 to MAX_LEVEL. Both blank = no range; one blank = open on that side (the
 * floor becomes 1, the ceiling MAX_LEVEL).
 */
function cleanLevelRange(min: number | null | undefined, max: number | null | undefined): { minLevel: number | null; maxLevel: number | null } {
  const lo = min ?? null;
  const hi = max ?? null;
  if (lo === null && hi === null) return { minLevel: null, maxLevel: null };
  const ok = (v: number | null) => v === null || (Number.isInteger(v) && v >= 1 && v <= MAX_LEVEL);
  if (!ok(lo) || !ok(hi)) throw new UserError(`The level range must be whole levels from 1 to ${MAX_LEVEL}.`);
  const range = { minLevel: lo ?? 1, maxLevel: hi ?? MAX_LEVEL };
  if (range.minLevel > range.maxLevel) throw new UserError("The level range must go from the lower level to the higher one.");
  return range;
}

type LevelLimits = { minLevel: number | null; maxLevel?: number | null };

/** An event's level limit in a few words ("50+", "20 to 30"), or null when it has none. */
export function levelRangeLabel(ev: LevelLimits): string | null {
  const max = ev.maxLevel ?? null;
  if (max !== null) return `${ev.minLevel ?? 1} to ${max}`;
  return ev.minLevel !== null ? `${ev.minLevel}+` : null;
}

/** The same inside a sentence: "level 50+", "levels 20 to 30". */
export function levelRangeText(ev: LevelLimits): string | null {
  const label = levelRangeLabel(ev);
  if (!label) return null;
  return (ev.maxLevel ?? null) !== null ? `levels ${label}` : `level ${label}`;
}

/**
 * Whether a signup's character looks outside the event's levels: "low" when
 * its roster level is under the minimum, "high" when it's over a no-DKP
 * event's ceiling, "missing" when the roster has no level. The signup still
 * counts; the member is only told to check their roster.
 */
export function levelWarning(ev: LevelLimits, level: number | null | undefined): "low" | "high" | "missing" | null {
  const max = ev.maxLevel ?? null;
  if (ev.minLevel === null && max === null) return null;
  if (level === null || level === undefined) return "missing";
  if (ev.minLevel !== null && level < ev.minLevel) return "low";
  return max !== null && level > max ? "high" : null;
}

function cleanReminder(v: number | null | undefined): number | null {
  if (v === null || v === undefined) return null;
  if (!Number.isInteger(v) || v < 0 || v > MAX_REMINDER_MINUTES) throw new UserError(`The reminder must be 0 to ${MAX_REMINDER_MINUTES} minutes before the start (0 = no reminder).`);
  return v;
}

function cleanCount(v: number | null | undefined) {
  return v === null || v === undefined || Number.isNaN(v) ? null : Math.floor(v);
}

async function cleanCustomRoles(db: Tx, roles: CustomRole[] | undefined, globalNames: string[], classIds: Set<number>): Promise<CustomRole[] | undefined> {
  if (roles === undefined) return undefined;
  const out: CustomRole[] = [];
  const seen = new Set(globalNames.map((n) => n.toLowerCase()));
  for (const r of roles) {
    const name = r.name.trim().replace(/\s+/g, " ");
    if (!name) continue;
    if (name.length > 40) throw new UserError("Custom role names can be up to 40 characters.");
    if (seen.has(name.toLowerCase())) throw new UserError(`There is already a role called ${name}. Pick another name for the custom role.`);
    seen.add(name.toLowerCase());
    const cls = [...new Set(r.classIds)].filter((c) => classIds.has(c));
    if (!cls.length) throw new UserError(`Pick at least one class for the custom role ${name}.`);
    const required = Math.max(0, cleanCount(r.required) ?? 0);
    const allowed = cleanCount(r.allowed);
    if (required > 100 || (allowed !== null && (allowed < 0 || allowed > 100))) throw new UserError("Role counts must be between 0 and 100.");
    out.push({ id: r.id ?? null, name, classIds: cls, required, allowed });
  }
  if (out.length > MAX_CUSTOM_ROLES) throw new UserError(`An event can have up to ${MAX_CUSTOM_ROLES} custom roles.`);
  return out;
}

async function cleanConfig(db: Tx, input: EventConfig): Promise<EventConfig & { type: EventType | null }> {
  const type = (input.typeId !== null ? await getEventType(db, input.typeId) : null) ?? null;
  if (input.typeId !== null && !type) throw new UserError("Event type not found.");
  // A blank title takes the event type's name.
  const title = (input.title.trim() || type?.name || "").replace(/\s+/g, " ");
  if (title.length < 2 || title.length > 80) throw new UserError("Give the event a title (2 to 80 characters) or pick an event type.");
  const mobId = input.mobId ?? null;
  if (mobId !== null) {
    const mob = await getMob(db, mobId);
    if (!mob) throw new UserError("Mob not found.");
    if (mob.kind !== "raid") throw new UserError(`${mob.name} is a general mob. Upgrade it to a raid mob in Admin > Taxonomy to tie events to it.`);
  }
  if (type?.requiresMob && mobId === null) throw new UserError(`${type.name} events need a mob. Pick one.`);
  if (type && mobLinkOf(type) === "none" && mobId !== null) throw new UserError(`${type.name} events don't have a mob. Set the mob to (none), or change the event type's Link to Mob in Admin > Taxonomy.`);
  if (typeof input.imageId === "number" && !(await db.select({ id: eventImages.id }).from(eventImages).where(eq(eventImages.id, input.imageId))).length) throw new UserError("Image not found.");
  if (input.voiceChannelId && !/^\d{17,20}$/.test(input.voiceChannelId)) throw new UserError("Pick a voice channel from the list.");
  // Advanced overrides pick from the Taxonomy roles; custom roles carry their own classes.
  const globalGroups = await listClassGroups(db);
  const groups = new Set(globalGroups.map((g) => g.id));
  const classIds = new Set((await db.select({ id: classes.id }).from(classes)).map((c) => c.id));
  const overrides: Record<string, number> = {};
  for (const [cls, grp] of Object.entries(input.groupOverrides ?? {})) {
    if (classIds.has(Number(cls)) && groups.has(grp)) overrides[cls] = grp;
  }
  return {
    type,
    typeId: input.typeId,
    mobId,
    title,
    description: input.description?.trim().slice(0, 1500) || null,
    // Groups for no-DKP events sort out their own voice channel.
    voiceChannelId: type && !type.awardsDkp ? null : input.voiceChannelId || null,
    roleSlots: await cleanRoleSlots(db, input.roleSlots),
    signupCap: cleanCap(input.signupCap),
    // DKP raids keep a single minimum level; events that award no DKP take a range.
    ...(type && !type.awardsDkp ? cleanLevelRange(input.minLevel, input.maxLevel) : { minLevel: cleanMinLevel(input.minLevel), maxLevel: null }),
    groupOverrides: overrides,
    imageId: input.imageId,
    reminderMinutes: cleanReminder(input.reminderMinutes),
    customRoles: await cleanCustomRoles(db, input.customRoles, globalGroups.map((g) => g.name), classIds),
  };
}

function configColumns(c: EventConfig) {
  return {
    templateId: c.typeId,
    mobId: c.mobId ?? null,
    title: c.title,
    description: c.description,
    voiceChannelId: c.voiceChannelId,
    roleSlots: c.roleSlots,
    signupCap: c.signupCap,
    minLevel: c.minLevel ?? null,
    maxLevel: c.maxLevel ?? null,
    reminderMinutes: c.reminderMinutes ?? null,
    groupOverrides: c.groupOverrides,
    ...(c.imageId !== undefined ? { imageId: c.imageId } : {}),
  };
}

/** An event's custom roles as the form shows them: name, classes (from its overrides), and counts (from its slots). */
export function customRolesOf(ev: Pick<EventRow, "id" | "roleSlots" | "groupOverrides">, groups: Pick<ClassGroup, "id" | "name" | "eventId">[]): CustomRole[] {
  const slots = (ev.roleSlots as RoleSlot[]) ?? [];
  const overrides = (ev.groupOverrides as Record<string, number>) ?? {};
  return groups
    .filter((g) => g.eventId === ev.id)
    .map((g) => {
      const slot = slots.find((s) => s.groupId === g.id);
      return {
        id: g.id,
        name: g.name,
        classIds: Object.entries(overrides)
          .filter(([, grp]) => grp === g.id)
          .map(([cls]) => Number(cls)),
        required: slot?.required ?? 0,
        allowed: slot?.allowed ?? null,
      };
    });
}

/** Custom roles as kept for a weekly event's next weeks (each week gets its own copies). */
function seriesConfig(config: EventConfig, customRoles: CustomRole[]): EventConfig {
  return { ...config, customRoles: customRoles.map(({ id: _id, ...r }) => r) };
}

/**
 * Makes the event's custom roles match the list: renames, adds and removes
 * them, then rebuilds the event's role slots and class overrides. Signups that
 * were in a role because of their class follow their class to its new role;
 * signups an officer moved by hand stay put.
 */
async function syncCustomRoles(tx: Tx, eventId: number, roles: CustomRole[], base: { roleSlots: RoleSlot[]; groupOverrides: Record<string, number> }, oldOverrides: Record<string, number>) {
  const existing = await tx.select().from(classGroups).where(eq(classGroups.eventId, eventId));
  const ids: number[] = [];
  try {
    const claimed = new Set(roles.map((r) => r.id).filter((x): x is number => !!x && existing.some((g) => g.id === x)));
    for (const [i, r] of roles.entries()) {
      // Known by id, or a role of the same name the form didn't know the id of yet.
      let id = r.id && claimed.has(r.id) ? r.id : undefined;
      if (!id) {
        id = existing.find((g) => !claimed.has(g.id) && g.name.toLowerCase() === r.name.toLowerCase())?.id;
        if (id) claimed.add(id);
      }
      if (id) {
        await tx.update(classGroups).set({ name: r.name, sortOrder: 1000 + i }).where(eq(classGroups.id, id));
        ids.push(id);
      } else {
        // A removed role's name may be reused by a new one: free it first.
        const clash = existing.find((g) => g.name.toLowerCase() === r.name.toLowerCase() && !claimed.has(g.id));
        if (clash) await tx.update(classGroups).set({ name: `${clash.name} (removed ${clash.id})` }).where(eq(classGroups.id, clash.id));
        const [row] = await tx.insert(classGroups).values({ name: r.name, eventId, sortOrder: 1000 + i }).returning({ id: classGroups.id });
        ids.push(row!.id);
      }
    }
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("Two custom roles can't share a name.");
    throw err;
  }
  const keep = new Set(ids);
  const removed = new Set(existing.filter((g) => !keep.has(g.id)).map((g) => g.id));
  const roleSlots: RoleSlot[] = [
    ...base.roleSlots.filter((s) => !removed.has(s.groupId) && !keep.has(s.groupId)),
    ...roles.map((r, i) => ({ groupId: ids[i]!, required: r.required, allowed: r.allowed })),
  ];
  const groupOverrides: Record<string, number> = {};
  for (const [cls, grp] of Object.entries(base.groupOverrides)) if (!removed.has(grp) && !keep.has(grp)) groupOverrides[cls] = grp;
  roles.forEach((r, i) => r.classIds.forEach((c) => (groupOverrides[String(c)] = ids[i]!)));
  await tx.update(events).set({ roleSlots, groupOverrides }).where(eq(events.id, eventId));

  const map = await classGroupMap(tx);
  const signups = await tx
    .select({ id: eventSignups.id, groupId: eventSignups.groupId, classId: characters.classId })
    .from(eventSignups)
    .leftJoin(characters, eq(characters.id, eventSignups.characterId))
    .where(eq(eventSignups.eventId, eventId));
  for (const su of signups) {
    const was = groupForClass(su.classId, oldOverrides, map);
    const now = groupForClass(su.classId, groupOverrides, map);
    const followsClass = su.groupId === was || su.groupId === null || (su.groupId !== null && removed.has(su.groupId));
    if (followsClass && now !== su.groupId) await tx.update(eventSignups).set({ groupId: now }).where(eq(eventSignups.id, su.id));
  }
  if (removed.size) await tx.delete(classGroups).where(inArray(classGroups.id, [...removed]));
}

export async function createEvent(db: Tx, actor: Actor, guild: GuildLike, input: EventInput) {
  requireFeature(guild, actor.access);
  const { type, ...config } = await cleanConfig(db, input);
  requireCreator(guild, actor, type);
  if (type && !type.active) throw new UserError(`${type.name} is retired. Pick another event type.`);
  if (Number.isNaN(input.startAt.getTime())) throw new UserError("Pick a start date and time.");
  if (input.startAt.getTime() < Date.now() - 5 * 60_000) throw new UserError("The start time is in the past.");
  const awardsDkp = type?.awardsDkp ?? true;
  const testMode = featureInTesting(guild.settings, "events");
  if (!awardsDkp) await requireNoRaidConflict(db, guild, input.startAt, { testMode, weekly: !!input.repeatWeekly });
  return db.transaction(async (tx) => {
    let seriesId: number | null = null;
    if (input.repeatWeekly) {
      const local = zonedParts(input.startAt, guild.timezone);
      const [series] = await tx
        .insert(eventSeries)
        .values({
          templateId: config.typeId,
          title: config.title,
          config: seriesConfig(config, config.customRoles ?? []),
          weekday: local.weekday,
          startTime: toZonedInputs(input.startAt, guild.timezone).time,
          voiceChannelId: config.voiceChannelId,
          createdBy: actor.discordId,
        })
        .returning();
      seriesId = series!.id;
    }
    const [row] = await tx
      .insert(events)
      .values({
        ...configColumns(config),
        awardsDkp,
        singleAward: awardsDkp && !!type?.singleAward,
        seriesId,
        startAt: input.startAt,
        testMode,
        createdBy: actor.discordId,
      })
      .returning();
    if (config.customRoles?.length) await syncCustomRoles(tx, row!.id, config.customRoles, { roleSlots: config.roleSlots, groupOverrides: config.groupOverrides }, {});
    // A DKP raid may be scheduled over no-DKP events; their creators are told.
    const overlapped = awardsDkp ? await flagOverlappedEvents(tx, guild, { id: row!.id, title: config.title, startAt: input.startAt, testMode }, !!input.repeatWeekly) : [];
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.created",
      summary: `${actor.name} created the event ${config.title}${input.repeatWeekly ? " (weekly)" : ""}${overlapped.length ? `, over ${overlapped.length === 1 ? `the no-DKP event ${overlapped[0]!.title}` : `${overlapped.length} no-DKP events`}` : ""}`,
      entityType: "event",
      entityId: row!.id,
      after: { ...config, awardsDkp, startAt: input.startAt.toISOString(), repeatWeekly: !!input.repeatWeekly, ...(overlapped.length ? { overlapped: overlapped.map((o) => o.id) } : {}) },
    });
    return { ...(await getEvent(tx, row!.id))!, overlapped };
  });
}

export async function getEvent(db: Tx, id: number): Promise<EventRow | undefined> {
  const [row] = await db.select().from(events).where(eq(events.id, id));
  return row;
}

async function requireOpenEvent(db: Tx, id: number) {
  const ev = await getEvent(db, id);
  if (!ev) throw new UserError("Event not found.");
  if (ev.status === "archived" || ev.status === "cancelled") throw new UserError("That event is over.");
  return ev;
}

/**
 * Changes an event. The start time can only change before it starts. With
 * applyToSeries, future weeks of a weekly event get the same settings.
 */
export async function updateEvent(db: Tx, actor: Actor, guild: GuildLike, id: number, input: EventInput, applyToSeries = false) {
  const before = await requireOpenEvent(db, id);
  requireEditor(guild, actor, before);
  const { type, ...config } = await cleanConfig(db, input);
  if (!before.awardsDkp) config.voiceChannelId = null;
  else config.voiceChannelId = input.voiceChannelId || null;
  // Whether an event awards DKP is fixed when it's made: its channel, voice attendance and Discord event all hang on it.
  if (config.typeId !== before.templateId && (type?.awardsDkp ?? true) !== before.awardsDkp) {
    throw new UserError(before.awardsDkp ? "This event awards DKP, so it can't change to an event type that doesn't. Delete it and create a new event instead." : "This event doesn't award DKP, so it can't change to an event type that does. Delete it and create a new event instead.");
  }
  if (config.typeId !== before.templateId && !canCreateEventOf(actor.access, type)) throw new PermissionError(type ? `Your role can't create ${type.name} events. Pick another event type.` : "Only officers can have an event with no event type.");
  // Not given: keep the event's current custom roles.
  const customRoles = config.customRoles ?? customRolesOf(before, await listClassGroups(db, { eventId: id, includeInactive: true }));
  const startChanged = input.startAt.getTime() !== before.startAt.getTime();
  const reminderChanged = (config.reminderMinutes ?? null) !== (before.reminderMinutes ?? null);
  if (startChanged && before.status !== "scheduled") throw new UserError("The start time can't change after the event has started.");
  if (startChanged && input.startAt.getTime() < Date.now() - 5 * 60_000) throw new UserError("The start time is in the past.");
  // Moving a no-DKP event: its new time must be clear of DKP raids, and so must later weeks when they move with it.
  if (!before.awardsDkp && startChanged) await requireNoRaidConflict(db, guild, input.startAt, { testMode: before.testMode, exceptEventId: id, weekly: applyToSeries && !!before.seriesId });
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(events)
      .set({
        ...configColumns(config),
        // A single award raid follows its type.
        ...(config.typeId !== before.templateId ? { singleAward: before.awardsDkp && !!type?.singleAward } : {}),
        startAt: input.startAt,
        // A new start time or reminder time means a new reminder.
        ...(startChanged || reminderChanged ? { reminderSentAt: null } : {}),
        // The Discord event is brought up to date on the bot's next pass.
        discordEventSyncedAt: null,
        panelDirtyAt: new Date(),
        // A started event that changes type or mob takes that type's and mob's payout values as they are now.
        ...(before.status !== "scheduled" && (config.typeId !== before.templateId || (config.mobId ?? null) !== before.mobId) ? { payoutRule: before.awardsDkp ? await currentValues(tx, config.typeId) : {}, payoutDirtyAt: new Date() } : {}),
        updatedAt: new Date(),
      })
      .where(eq(events.id, id))
      .returning();
    await syncCustomRoles(tx, id, customRoles, { roleSlots: config.roleSlots, groupOverrides: config.groupOverrides }, (before.groupOverrides as Record<string, number>) ?? {});
    if (applyToSeries && before.seriesId) {
      await tx
        .update(eventSeries)
        .set({
          templateId: config.typeId,
          title: config.title,
          config: seriesConfig({ ...config, imageId: config.imageId === undefined ? before.imageId : config.imageId }, customRoles),
          weekday: zonedParts(input.startAt, guild.timezone).weekday,
          startTime: toZonedInputs(input.startAt, guild.timezone).time,
          voiceChannelId: config.voiceChannelId,
        })
        .where(eq(eventSeries.id, before.seriesId));
    }
    const changes = await rebalance(tx, id);
    const overlapped = before.awardsDkp && startChanged ? await flagOverlappedEvents(tx, guild, { id, title: config.title, startAt: input.startAt, testMode: before.testMode }, applyToSeries && !!before.seriesId) : [];
    // Moved clear of the raid: nothing left to tell its creator.
    if (!before.awardsDkp && startChanged) await tx.update(events).set({ raidConflict: null }).where(eq(events.id, id));
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.updated",
      summary: `${actor.name} changed the event ${config.title}${applyToSeries && before.seriesId ? " and its future weeks" : ""}`,
      entityType: "event",
      entityId: id,
      before: configColumns({ ...(before as unknown as EventConfig), typeId: before.templateId, roleSlots: before.roleSlots as RoleSlot[], groupOverrides: before.groupOverrides as Record<string, number> }),
      after: { ...configColumns(config), customRoles: customRoles.map((r) => ({ name: r.name, classIds: r.classIds, required: r.required, allowed: r.allowed })), startAt: input.startAt.toISOString() },
    });
    return { event: (await getEvent(tx, id)) ?? row!, ...changes, overlapped };
  });
}

/** Removes an event's signups, attendance and items, and marks it for the bot to clear from Discord and then purge. */
async function wipeEvent(tx: Tx, id: number, actor: Actor) {
  // Points the event awarded or charged are taken back (the ledger only grows, so this adds reversing rows).
  const [ev] = await tx.select({ title: events.title }).from(events).where(eq(events.id, id));
  const reversed = await reverseEventLedger(tx, id, ev?.title ?? `Event ${id}`, actor);
  const signups = await tx.delete(eventSignups).where(eq(eventSignups.eventId, id)).returning({ id: eventSignups.id });
  const ticks = await tx.delete(eventTicks).where(eq(eventTicks.eventId, id)).returning({ id: eventTicks.id });
  await tx.delete(attendance).where(eq(attendance.eventId, id));
  await tx.delete(eventInterestNudges).where(eq(eventInterestNudges.eventId, id));
  const loot = await tx.delete(eventLoot).where(eq(eventLoot.eventId, id)).returning({ name: eventLoot.name });
  await tx.update(events).set({ status: "cancelled", cancelledAt: new Date(), panelDirtyAt: null, updatedAt: new Date() }).where(eq(events.id, id));
  return { signups: signups.length, checkpoints: ticks.length, items: loot.map((l) => l.name), ...(reversed ? { pointsReversed: reversed } : {}) };
}

/**
 * Deletes one occurrence, before or after it starts (not once archived).
 * Signups, attendance and recorded items go at once; the event is marked
 * cancelled so the bot can delete its Discord channel (with the discussion
 * thread) and its Discord event, and then removes the row (purgeDeletedEvent).
 * For a weekly event this cancels just this week: if next week wasn't made
 * yet, it's made now so the series carries on.
 * The audit entry keeps the counts of what was removed.
 */
export async function deleteEvent(db: Tx, actor: Actor, guild: GuildLike, id: number) {
  const ev = await requireOpenEvent(db, id);
  requireEditor(guild, actor, ev);
  const { removed, next } = await db.transaction(async (tx) => ({ removed: await wipeEvent(tx, id, actor), next: await createNextOccurrence(tx, ev, guild.timezone) }));
  await recordAudit(db, actor, {
    type: "event",
    action: ev.seriesId ? "event.occurrence_cancelled" : "event.deleted",
    summary: `${actor.name} ${ev.seriesId ? "cancelled this week's" : "deleted the event"} ${ev.title}${ev.status === "scheduled" ? "" : ` (it was ${ev.status})`}: ${removed.signups} signups, ${removed.checkpoints} attendance checkpoints and ${removed.items.length} items removed`,
    entityType: "event",
    entityId: id,
    before: { title: ev.title, startAt: ev.startAt.toISOString(), status: ev.status, ...removed },
    after: next ? { nextEventId: next.id } : undefined,
  });
  return { next };
}

/**
 * Deletes a weekly event's series: it stops repeating, and this occurrence and
 * every later one already made are deleted like deleteEvent. Earlier weeks stay.
 */
export async function deleteSeries(db: Tx, actor: Actor, guild: GuildLike, id: number) {
  const ev = await requireOpenEvent(db, id);
  if (!ev.seriesId) throw new UserError("That event doesn't repeat.");
  requireEditor(guild, actor, ev);
  const seriesId = ev.seriesId;
  const removed = await db.transaction(async (tx) => {
    await tx.update(eventSeries).set({ active: false }).where(eq(eventSeries.id, seriesId));
    const later = await tx
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.seriesId, seriesId), eq(events.status, "scheduled"), gte(events.startAt, ev.startAt), ne(events.id, id)));
    const ids = [id, ...later.map((r) => r.id)];
    const counts = { events: ids.length, signups: 0, checkpoints: 0, items: [] as string[] };
    for (const eventId of ids) {
      const r = await wipeEvent(tx, eventId, actor);
      counts.signups += r.signups;
      counts.checkpoints += r.checkpoints;
      counts.items.push(...r.items);
    }
    return counts;
  });
  await recordAudit(db, actor, {
    type: "event",
    action: "event.series_deleted",
    summary: `${actor.name} deleted the weekly ${ev.title}: ${removed.events} ${removed.events === 1 ? "event" : "events"}, ${removed.signups} signups, ${removed.checkpoints} attendance checkpoints and ${removed.items.length} items removed`,
    entityType: "event",
    entityId: id,
    before: { title: ev.title, startAt: ev.startAt.toISOString(), seriesId, ...removed },
  });
  return removed;
}

/** After the bot has deleted a deleted event's Discord channel and Discord event: the row itself goes. */
export async function purgeDeletedEvent(db: Tx, eventId: number) {
  await db.update(itemAwards).set({ eventId: null }).where(eq(itemAwards.eventId, eventId));
  await db.update(dkpLedger).set({ eventId: null }).where(eq(dkpLedger.eventId, eventId));
  await db.delete(events).where(and(eq(events.id, eventId), eq(events.status, "cancelled")));
}

/** Stops a weekly event from making more weeks. Events already created stay. */
export async function stopRepeat(db: Tx, actor: Actor, guild: GuildLike, id: number) {
  const ev = await getEvent(db, id);
  if (!ev?.seriesId) throw new UserError("That event doesn't repeat.");
  requireEditor(guild, actor, ev);
  await db.update(eventSeries).set({ active: false }).where(eq(eventSeries.id, ev.seriesId));
  await db.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, id));
  await recordAudit(db, actor, { type: "event", action: "event.repeat_stopped", summary: `${actor.name} stopped ${ev.title} from repeating weekly`, entityType: "event", entityId: id });
}

/** The bot closes an event 24 hours after it starts. Loot locks; attendance stays editable until the archive. */
export async function autoCloseEvent(db: Tx, id: number) {
  const [ev] = await db
    .update(events)
    .set({ status: "closed", closedAt: new Date(), closedBy: null, panelDirtyAt: new Date(), payoutDirtyAt: new Date(), updatedAt: new Date() })
    .where(and(eq(events.id, id), eq(events.status, "live")))
    .returning();
  if (ev) await recordAudit(db, SYSTEM_ACTOR, { type: "event", action: "event.closed", summary: `${ev.title} closed on its own ${AUTO_CLOSE_HOURS} hours after it started`, entityType: "event", entityId: id });
  return ev;
}

export async function markEventNotice(db: Tx, id: number, notice: "closeWarned" | "closeNotice" | "noShowPinged" | "todNote" | "beganNote") {
  const now = new Date();
  const col =
    notice === "closeWarned"
      ? { closeWarnedAt: now }
      : notice === "closeNotice"
        ? { closeNoticeAt: now }
        : notice === "todNote"
          ? { todNoteAt: now }
          : notice === "beganNote"
            ? { beganNoteAt: now }
            : { noShowPingedAt: now };
  await db.update(events).set(col).where(eq(events.id, id));
}

/**
 * When the event will be archived (its channel removed). A no-DKP event has no
 * attendance or items to fix afterwards, so it goes when a DKP event would close.
 */
export function archiveTime(ev: Pick<EventRow, "startAt"> & { awardsDkp?: boolean }, settings: Pick<GuildSettings, "events">) {
  if (ev.awardsDkp === false) return new Date(ev.startAt.getTime() + AUTO_CLOSE_HOURS * 3_600_000);
  return new Date(ev.startAt.getTime() + settings.events.archiveDays * 86_400_000);
}

/** Members marked Going (with a spot) who aren't on any attendance checkpoint. */
export async function noShowMemberIds(db: Tx, eventId: number): Promise<string[]> {
  const rows = await db
    .select({ id: eventSignups.memberId })
    .from(eventSignups)
    .where(
      and(
        eq(eventSignups.eventId, eventId),
        eq(eventSignups.status, "going"),
        eq(eventSignups.waitlisted, false),
        sql`not exists (select 1 from ${tickAttendance} ta join ${eventTicks} t on t.id = ta.tick_id where t.event_id = ${eventId} and ta.member_id = ${eventSignups.memberId})`,
      ),
    );
  return rows.map((r) => r.id);
}

// ---------------------------------------------------------------------------
// Signups
// ---------------------------------------------------------------------------

/** Role a character fills at an event: its class's group, unless the event overrides that class. */
export function groupForClass(classId: number | null, overrides: Record<string, number>, map: Map<number, number>): number | null {
  if (classId === null) return null;
  return overrides[String(classId)] ?? map.get(classId) ?? null;
}

/**
 * Decides who holds a slot and who waits, first come, first served. Officer-
 * placed signups keep their slots; then Going signups in the order they
 * joined, while their role has room and the cap isn't reached.
 * Returns members who moved off the waitlist (to ping) or onto it.
 */
export async function rebalance(tx: Tx, eventId: number): Promise<{ promoted: string[]; waitlisted: string[] }> {
  const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
  if (!ev) return { promoted: [], waitlisted: [] };
  const slots = (ev.roleSlots as RoleSlot[]) ?? [];
  const rows = await tx
    .select()
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.status, "going")))
    .orderBy(asc(eventSignups.queuedAt), asc(eventSignups.id));
  const ordered = [...rows.filter((r) => r.forced), ...rows.filter((r) => !r.forced)];
  const perGroup = new Map<number, number>();
  let total = 0;
  const promoted: string[] = [];
  const waitlisted: string[] = [];
  for (const r of ordered) {
    const slot = r.groupId === null ? undefined : slots.find((s) => s.groupId === r.groupId);
    const used = r.groupId === null ? 0 : (perGroup.get(r.groupId) ?? 0);
    const fits = r.forced || ((ev.signupCap === null || total < ev.signupCap) && (!slot || slot.allowed === null || used < slot.allowed));
    if (fits) {
      total++;
      if (r.groupId !== null) perGroup.set(r.groupId, used + 1);
    }
    if (fits === r.waitlisted) {
      await tx.update(eventSignups).set({ waitlisted: !fits, updatedAt: new Date() }).where(eq(eventSignups.id, r.id));
      (fits ? promoted : waitlisted).push(r.memberId);
    }
  }
  if (promoted.length || waitlisted.length) await tx.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, eventId));
  return { promoted, waitlisted };
}

/** The characters someone can sign up with. */
export async function signupCharacters(db: Tx, memberId: string) {
  return db
    .select({ id: characters.id, name: characters.name, level: characters.level, className: classes.name, classId: characters.classId })
    .from(characters)
    .leftJoin(classes, eq(classes.id, characters.classId))
    .where(eq(characters.memberId, memberId))
    .orderBy(asc(characters.name));
}

export interface SignupResult {
  status: SignupStatus;
  waitlisted: boolean;
  characterName: string | null;
  groupName: string | null;
  promoted: string[];
  /** The character looks outside the event's levels (the signup still counts). */
  levelWarning: "low" | "high" | "missing" | null;
  minLevel: number | null;
  maxLevel: number | null;
  characterLevel: number | null;
}

/** A member's current answer for an event, if any. */
export async function memberSignupStatus(db: Tx, eventId: number, memberId: string): Promise<SignupStatus | null> {
  const [row] = await db
    .select({ status: eventSignups.status })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.memberId, memberId)));
  return row?.status ?? null;
}

/** Signups are taken until the event's start time, even if the bot hasn't marked it live yet. */
export function signupsOpen(ev: Pick<EventRow, "status" | "startAt">, now = new Date()) {
  return ev.status === "scheduled" && now.getTime() < ev.startAt.getTime();
}

/** Going, Tentative, or Can't make it for yourself. Going and Tentative need one of your characters. */
export async function setSignup(db: Tx, actor: Actor, guild: GuildLike, eventId: number, status: SignupStatus, characterId: number | null): Promise<SignupResult> {
  requireFeature(guild, actor.access);
  if (!actor.access?.isGuildMember || !actor.discordId) throw new PermissionError("Only guild members can sign up.");
  const memberId = actor.discordId;
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev) throw new UserError("Event not found.");
    if (!signupsOpen(ev)) throw new UserError("Signups are closed: this event has already started.");

    let character: { id: number; name: string; classId: number | null; level: number | null } | undefined;
    if (status !== "declined") {
      if (characterId === null) throw new UserError("Pick a character.");
      [character] = await tx
        .select({ id: characters.id, name: characters.name, classId: characters.classId, level: characters.level })
        .from(characters)
        .where(and(eq(characters.id, characterId), eq(characters.memberId, memberId)));
      if (!character) throw new UserError("That isn't one of your characters.");
    }
    const groupId = character ? groupForClass(character.classId, ev.groupOverrides as Record<string, number>, await classGroupMap(tx)) : null;

    const [existing] = await tx.select().from(eventSignups).where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.memberId, memberId)));
    // Your place in line is kept while you stay Going, even if you switch characters.
    const keepPlace = existing?.status === "going" && status === "going";
    const values = {
      status,
      characterId: character?.id ?? null,
      groupId,
      waitlisted: false,
      forced: keepPlace && existing.groupId === groupId ? existing.forced : false,
      queuedAt: keepPlace ? existing.queuedAt : new Date(),
      updatedAt: new Date(),
    };
    if (existing) await tx.update(eventSignups).set(values).where(eq(eventSignups.id, existing.id));
    else await tx.insert(eventSignups).values({ eventId, memberId, ...values });
    await tx.update(events).set({ panelDirtyAt: new Date(), lastActivityAt: new Date() }).where(eq(events.id, eventId));

    const changes = await rebalance(tx, eventId);
    const [mine] = await tx.select().from(eventSignups).where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.memberId, memberId)));
    const groups = await listClassGroups(tx, { includeInactive: true, eventId });
    const groupName = groups.find((g) => g.id === groupId)?.name ?? null;
    const label = status === "going" ? (mine!.waitlisted ? "Going (waitlist)" : "Going") : status === "tentative" ? "Tentative" : "Can't make it";
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.signup",
      summary: `${actor.name} signed up for ${ev.title}: ${label}${character ? ` as ${character.name}${groupName ? ` (${groupName})` : ""}` : ""}`,
      entityType: "event",
      entityId: eventId,
      before: existing ? { status: existing.status, characterId: existing.characterId } : undefined,
      after: { status, characterId: character?.id ?? null, waitlisted: mine!.waitlisted },
    });
    return {
      status,
      waitlisted: mine!.waitlisted,
      characterName: character?.name ?? null,
      groupName,
      promoted: changes.promoted.filter((m) => m !== memberId),
      levelWarning: character && status !== "declined" ? levelWarning(ev, character.level) : null,
      minLevel: ev.minLevel,
      maxLevel: ev.maxLevel,
      characterLevel: character?.level ?? null,
    };
  });
}

/** Takes your own signup off an event, so you count as not having answered. Like signing up, only until the event starts. */
export async function removeSignup(db: Tx, actor: Actor, guild: GuildLike, eventId: number): Promise<{ removed: boolean; promoted: string[] }> {
  requireFeature(guild, actor.access);
  if (!actor.access?.isGuildMember || !actor.discordId) throw new PermissionError("Only guild members can sign up.");
  const memberId = actor.discordId;
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev) throw new UserError("Event not found.");
    if (!signupsOpen(ev)) throw new UserError("Signups are closed: this event has already started.");
    const [gone] = await tx
      .delete(eventSignups)
      .where(and(eq(eventSignups.eventId, eventId), eq(eventSignups.memberId, memberId)))
      .returning();
    if (!gone) return { removed: false, promoted: [] };
    await tx.update(events).set({ panelDirtyAt: new Date(), lastActivityAt: new Date() }).where(eq(events.id, eventId));
    const changes = await rebalance(tx, eventId);
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.signup_removed",
      summary: `${actor.name} removed their signup for ${ev.title}`,
      entityType: "event",
      entityId: eventId,
      before: { status: gone.status, characterId: gone.characterId, waitlisted: gone.waitlisted },
    });
    return { removed: true, promoted: changes.promoted };
  });
}

/** One member's own answer on each of the given events, with the character they picked. */
export async function memberSignups(db: Tx, memberId: string, eventIds: number[]) {
  if (!eventIds.length) return [];
  return db
    .select({ eventId: eventSignups.eventId, status: eventSignups.status, waitlisted: eventSignups.waitlisted, characterName: characters.name })
    .from(eventSignups)
    .leftJoin(characters, eq(characters.id, eventSignups.characterId))
    .where(and(eq(eventSignups.memberId, memberId), inArray(eventSignups.eventId, eventIds)));
}

/** Officers, and the event's creator, move a signup to another role, place it (bypassing limits), or remove it. */
export async function officerUpdateSignup(
  db: Tx,
  actor: Actor,
  guild: GuildLike,
  signupId: number,
  change: { groupId?: number | null; forced?: boolean; remove?: boolean },
) {
  requireFeature(guild, actor.access);
  const denied = () => new PermissionError("Only officers or the event's creator can change other people's signups.");
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(eventSignups).where(eq(eventSignups.id, signupId));
    if (!s) throw new UserError("Signup not found.");
    const [owner] = await tx.select({ createdBy: events.createdBy }).from(events).where(eq(events.id, s.eventId));
    if (!owner || !canEditEvent(actor.access, actor.discordId, owner)) throw denied();
    const ev = await requireOpenEvent(tx, s.eventId);
    const [m] = await tx.select({ name: members.displayName }).from(members).where(eq(members.discordId, s.memberId));
    let what: string;
    if (change.remove) {
      await tx.delete(eventSignups).where(eq(eventSignups.id, signupId));
      what = "removed the signup of";
    } else {
      const set: Partial<typeof eventSignups.$inferInsert> = { updatedAt: new Date() };
      if (change.groupId !== undefined) set.groupId = change.groupId;
      if (change.forced !== undefined) set.forced = change.forced;
      await tx.update(eventSignups).set(set).where(eq(eventSignups.id, signupId));
      what = change.forced ? "gave a guaranteed spot to" : change.forced === false ? "removed the guaranteed spot of" : "changed the role of";
    }
    await tx.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, s.eventId));
    const changes = await rebalance(tx, s.eventId);
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.signup_officer",
      summary: `${actor.name} ${what} ${m?.name ?? s.memberId} for ${ev.title}`,
      entityType: "event",
      entityId: s.eventId,
      before: { groupId: s.groupId, forced: s.forced },
      after: change,
    });
    return changes;
  });
}

// ---------------------------------------------------------------------------
// Attendance checkpoints
// ---------------------------------------------------------------------------

/**
 * Takes an attendance checkpoint from the people in voice. Only roster members
 * are recorded. A missed checkpoint (the bot was offline when it was due) is
 * recorded with nobody in it, so members can add themselves with My attendance
 * instead of everyone in voice now being credited for an hour that has passed.
 */
export async function recordTick(db: Tx, eventId: number, idx: number, voiceMemberIds: string[], voiceCount: number, missed = false) {
  if (missed) {
    voiceMemberIds = [];
    voiceCount = 0;
  }
  return db.transaction(async (tx) => {
    const [tick] = await tx.insert(eventTicks).values({ eventId, idx, voiceCount, missed }).onConflictDoNothing().returning();
    if (!tick) return null; // already taken
    const known = voiceMemberIds.length
      ? (await tx.select({ id: members.discordId }).from(members).where(inArray(members.discordId, voiceMemberIds))).map((m) => m.id)
      : [];
    if (known.length) await tx.insert(tickAttendance).values(known.map((memberId) => ({ tickId: tick.id, memberId, source: "voice" as const })));
    await tx.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, eventId));
    const [ev] = await tx.select({ title: events.title }).from(events).where(eq(events.id, eventId));
    await recordAudit(tx, SYSTEM_ACTOR, {
      type: "event",
      action: "event.tick",
      summary: missed
        ? `${tickLabel(idx)} attendance for ${ev?.title ?? `event ${eventId}`} was missed (the bot was offline); members can add themselves`
        : `${tickLabel(idx)} attendance for ${ev?.title ?? `event ${eventId}`}: ${known.length} on the roster in voice${voiceCount > known.length ? ` (${voiceCount - known.length} others)` : ""}`,
      entityType: "event",
      entityId: eventId,
    });
    return { tick, recorded: known.length, unknown: voiceCount - known.length };
  });
}

/** What a single award raid calls its one attendance list (every voice read and manual add, merged). */
export const ROLLING_LABEL = "Attendance";

/**
 * A single award raid's rolling attendance: everyone on any of its voice
 * reads (the start, each hour while the fight goes on, the time of death or
 * kill) or added by hand, each person once.
 */
export function rollingAttendance(ticks: EventView["ticks"]) {
  const seen = new Map<string, { memberId: string; name: string; source: string }>();
  // Someone the bot found in voice at any read counts as found in voice.
  for (const t of ticks) for (const a of t.attendees) if (!seen.has(a.memberId) || a.source === "voice") seen.set(a.memberId, a);
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Puts a member on a single award raid's rolling attendance, or takes them
 * off it. On = added to the first voice read, unless they're on one already;
 * off = taken off every read. Same rules as setTickAttendance for who may.
 */
export async function setRollingAttendance(db: Tx, actor: Actor, guild: GuildLike, eventId: number, memberId: string, on: boolean) {
  const ticks = await listTicks(db, eventId);
  if (!ticks.length) throw new UserError("No attendance has been taken yet.");
  if (!on) return setTickAttendance(db, actor, guild, eventId, memberId, []);
  const mine = await myTickIds(db, eventId, memberId);
  // Someone the bot had found in voice goes back where the bot found them.
  const back = ticks.filter((t) => t.takenOff[memberId]).map((t) => t.id);
  return setTickAttendance(db, actor, guild, eventId, memberId, mine.length ? mine : back.length ? back : [ticks[0]!.id]);
}

/**
 * A single award raid's mob died (a time of death, an item or a kill was
 * recorded): the fight is over, so the raid ends and the bot stops reading
 * voice for its rolling attendance. Items and attendance fixes stay open
 * until it closes as usual. Does nothing for other raids.
 */
export async function endSingleRaid(db: Tx, ev: Pick<EventRow, "id" | "singleAward" | "status" | "endedAt">, at = new Date()) {
  if (!ev.singleAward || ev.status !== "live" || ev.endedAt) return false;
  const [row] = await db
    .update(events)
    .set({ endedAt: at, checksPausedAt: null, panelDirtyAt: new Date(), updatedAt: new Date() })
    .where(and(eq(events.id, ev.id), sql`${events.endedAt} is null`))
    .returning({ id: events.id });
  return !!row;
}

/** All of an event's checkpoints (On time, hours and kills), in the order they were taken. */
export async function listTicks(db: Tx, eventId: number) {
  return db.select().from(eventTicks).where(eq(eventTicks.eventId, eventId)).orderBy(asc(eventTicks.takenAt), asc(eventTicks.idx));
}

/** How many On time and hourly checkpoints were taken, deleted ones included (kills don't count toward the hourly schedule). */
export function timedTickCount(ticks: { kind: string }[], ev: Pick<EventRow, "deletedChecks">) {
  return ticks.filter((t) => t.kind === "tick").length + ev.deletedChecks.filter((idx) => idx < TOD_IDX).length;
}

/**
 * Sets which checkpoints a member attended. Members change their own until the
 * event is archived; officers change anyone's. With `only`, just those
 * checkpoints change and the rest stay as they are, so a page loaded before
 * the latest check can't take someone off it.
 */
export async function setTickAttendance(db: Tx, actor: Actor, guild: GuildLike, eventId: number, memberId: string, tickIds: number[], only?: number[]) {
  requireFeature(guild, actor.access);
  const self = actor.discordId === memberId;
  if (!self && !actor.access?.isOfficer) throw new PermissionError("Only officers can change other people's attendance.");
  if (self && !actor.access?.isGuildMember) throw new PermissionError("Only guild members can record attendance.");
  const ev = await requireOpenEvent(db, eventId);
  requireDkpEvent(ev, "attendance");
  const ticks = (await listTicks(db, eventId)).filter((t) => !only || only.includes(t.id));
  if (!ticks.length) throw new UserError(only ? "That checkpoint is no longer on this event." : "No attendance has been taken yet.");
  const wanted = new Set(tickIds.filter((id) => ticks.some((t) => t.id === id)));
  return db.transaction(async (tx) => {
    const current = await tx
      .select({ tickId: tickAttendance.tickId, source: tickAttendance.source })
      .from(tickAttendance)
      .where(and(eq(tickAttendance.memberId, memberId), inArray(tickAttendance.tickId, ticks.map((t) => t.id))));
    const have = new Set(current.map((c) => c.tickId));
    const add = [...wanted].filter((id) => !have.has(id));
    const remove = [...have].filter((id) => !wanted.has(id));
    if (!add.length && !remove.length) return { added: [], removed: [] };
    const by = self ? ("self" as const) : ("officer" as const);
    if (add.length) {
      // Putting back someone the bot had found in voice restores what the bot recorded.
      const wasInVoice = (tickId: number) => !!ticks.find((t) => t.id === tickId)!.takenOff[memberId];
      await tx.insert(tickAttendance).values(add.map((tickId) => (wasInVoice(tickId) ? { tickId, memberId, source: "voice" as const } : { tickId, memberId, source: by, addedBy: actor.discordId })));
      await tx.update(eventTicks).set({ takenOff: sql`${eventTicks.takenOff} - ${memberId}::text` }).where(inArray(eventTicks.id, add));
    }
    const fromVoice = current.filter((c) => c.source === "voice" && remove.includes(c.tickId)).map((c) => c.tickId);
    if (fromVoice.length) {
      await tx.update(eventTicks).set({ takenOff: sql`${eventTicks.takenOff} || ${JSON.stringify({ [memberId]: by })}::jsonb` }).where(inArray(eventTicks.id, fromVoice));
    }
    if (remove.length) await tx.delete(tickAttendance).where(and(eq(tickAttendance.memberId, memberId), inArray(tickAttendance.tickId, remove)));
    await tx.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date(), lastActivityAt: new Date() }).where(eq(events.id, eventId));
    const label = (ids: number[]) => ids.map((id) => tickLabel(ticks.find((t) => t.id === id)!.idx)).join(", ");
    const [m] = await tx.select({ name: members.displayName }).from(members).where(eq(members.discordId, memberId));
    const who = self ? "themselves" : (m?.name ?? memberId);
    // A single award raid has one attendance list, not checkpoints.
    const parts = ev.singleAward
      ? [add.length && !remove.length ? `added ${who} to the attendance` : "", remove.length ? `removed ${who} from the attendance` : ""].filter(Boolean)
      : [add.length ? `added ${who} to ${label(add)}` : "", remove.length ? `removed ${who} from ${label(remove)}` : ""].filter(Boolean);
    await recordAudit(tx, actor, { type: "event", action: "event.attendance", summary: `${actor.name} ${parts.join(" and ")} for ${ev.title}`, entityType: "event", entityId: eventId, after: { memberId, add, remove } });
    return { added: add, removed: remove };
  });
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface SignupView {
  id: number;
  memberId: string;
  memberName: string;
  characterName: string | null;
  className: string | null;
  level: number | null;
  status: SignupStatus;
  groupId: number | null;
  waitlisted: boolean;
  forced: boolean;
  queuedAt: Date;
}

export interface EventView {
  event: EventRow;
  groups: ClassGroup[];
  slots: RoleSlot[];
  signups: SignupView[];
  ticks: { id: number; idx: number; kind: string; label: string; takenAt: Date; voiceCount: number; voicePending: boolean; takenOff: Record<string, "self" | "officer">; attendees: { memberId: string; name: string; source: string }[] }[];
  seriesActive: boolean;
  typeName: string | null;
  mobName: string | null;
  /** The mob has a respawn time, so it keeps a time of death (/tod). */
  mobTimed: boolean;
  loot: { id: number; name: string; url: string | null; itemId: number | null; characterName: string | null; memberId: string | null; addedBy: string | null; createdAt: Date; cost: number | null }[];
}

export async function eventView(db: Tx, eventId: number): Promise<EventView | null> {
  const ev = await getEvent(db, eventId);
  if (!ev) return null;
  const [groups, signupRows, ticks, attendance, series, type, loot, mob, killMobs] = await Promise.all([
    listClassGroups(db, { includeInactive: true, eventId }),
    db
      .select({
        id: eventSignups.id,
        memberId: eventSignups.memberId,
        memberName: members.displayName,
        characterName: characters.name,
        className: classes.name,
        level: characters.level,
        status: eventSignups.status,
        groupId: eventSignups.groupId,
        waitlisted: eventSignups.waitlisted,
        forced: eventSignups.forced,
        queuedAt: eventSignups.queuedAt,
      })
      .from(eventSignups)
      .innerJoin(members, eq(members.discordId, eventSignups.memberId))
      .leftJoin(characters, eq(characters.id, eventSignups.characterId))
      .leftJoin(classes, eq(classes.id, characters.classId))
      .where(eq(eventSignups.eventId, eventId))
      .orderBy(asc(eventSignups.queuedAt), asc(eventSignups.id)),
    listTicks(db, eventId),
    db
      .select({ tickId: tickAttendance.tickId, memberId: tickAttendance.memberId, name: members.displayName, source: tickAttendance.source })
      .from(tickAttendance)
      .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
      .innerJoin(members, eq(members.discordId, tickAttendance.memberId))
      .where(eq(eventTicks.eventId, eventId))
      .orderBy(asc(members.displayName)),
    ev.seriesId ? db.select({ active: eventSeries.active }).from(eventSeries).where(eq(eventSeries.id, ev.seriesId)) : Promise.resolve([]),
    ev.templateId ? getEventType(db, ev.templateId) : Promise.resolve(undefined),
    db.select().from(eventLoot).where(eq(eventLoot.eventId, eventId)).orderBy(asc(eventLoot.createdAt), asc(eventLoot.id)),
    ev.mobId ? getMob(db, ev.mobId) : Promise.resolve(undefined),
    db
      .select({ tickId: eventTicks.id, name: mobs.name })
      .from(eventTicks)
      .innerJoin(mobs, eq(mobs.id, eventTicks.mobId))
      .where(and(eq(eventTicks.eventId, eventId), eq(eventTicks.kind, "kill"))),
  ]);
  const killMob = new Map(killMobs.map((k) => [k.tickId, k.name]));
  return {
    event: ev,
    groups,
    slots: (ev.roleSlots as RoleSlot[]) ?? [],
    signups: signupRows as SignupView[],
    ticks: ticks.map((t) => ({ ...t, label: checkpointLabel(t, killMob.get(t.id)), attendees: attendance.filter((a) => a.tickId === t.id) })),
    seriesActive: !!series[0]?.active,
    typeName: type?.name ?? null,
    mobName: mob?.name ?? null,
    mobTimed: mob?.respawnMinutes != null,
    loot: loot.map((l) => ({ id: l.id, name: l.name, url: l.url, itemId: l.itemId, characterName: l.characterName, memberId: l.memberId, addedBy: l.addedBy, createdAt: l.createdAt, cost: l.cost })),
  };
}

/** Events starting in [from, to), for the Schedule calendar. Archived and cancelled ones included for history. */
export async function listEventsBetween(db: Tx, from: Date, to: Date) {
  return db
    .select()
    .from(events)
    .where(and(gte(events.startAt, from), lt(events.startAt, to)))
    .orderBy(asc(events.startAt));
}

/**
 * When the calendar draws an hourly raid as ending. It starts as one hour and
 * grows by an hour at each On time or hourly attendance check, so a running
 * raid always reaches an hour past its latest check. Once the raid is stopped
 * it grows no more and ends at the stop (Dustin, 2026-12-29). Null for
 * anything that isn't a started hourly raid: those keep the calendar's hour.
 */
export function hourlyRaidDisplayEnd(ev: Pick<EventRow, "startAt" | "endedAt" | "status" | "awardsDkp" | "singleAward">, lastCheckAt: Date | null | undefined): Date | null {
  if (!ev.awardsDkp || ev.singleAward || ev.status === "scheduled" || ev.status === "cancelled") return null;
  const hour = TICK_MINUTES * 60_000;
  const least = ev.startAt.getTime() + hour;
  let end = Math.max(least, (lastCheckAt?.getTime() ?? 0) + hour);
  if (ev.endedAt) end = Math.max(least, Math.min(end, ev.endedAt.getTime()));
  return new Date(end);
}

/** When each event's latest On time or hourly check was taken (kills and No Kills aside), for the calendar. */
export async function lastTimedChecks(db: Tx, eventIds: number[]): Promise<Map<number, Date>> {
  if (!eventIds.length) return new Map();
  const rows = await db
    .select({ eventId: eventTicks.eventId, at: sql<string>`max(${eventTicks.takenAt})` })
    .from(eventTicks)
    .where(and(inArray(eventTicks.eventId, eventIds), eq(eventTicks.kind, "tick")))
    .groupBy(eventTicks.eventId);
  return new Map(rows.map((r) => [r.eventId, new Date(r.at)]));
}

/** Upcoming and running events, soonest first. */
export async function listOpenEvents(db: Tx) {
  return db.select().from(events).where(inArray(events.status, ["scheduled", "live", "closed"])).orderBy(asc(events.startAt));
}

// ---------------------------------------------------------------------------
// What the bot does over time
// ---------------------------------------------------------------------------

/** Events the bot has work on: no channel yet, running, closed, or cancelled with a channel left over. */
export async function eventsNeedingWork(db: Tx) {
  return db
    .select()
    .from(events)
    .where(inArray(events.status, ["scheduled", "live", "closed", "cancelled"]))
    .orderBy(asc(events.startAt));
}

export type EventStep =
  | { kind: "channel" }
  | { kind: "reminder" }
  | { kind: "clear_reminder" }
  | { kind: "start" }
  | { kind: "tick"; idx: number; missed: boolean }
  | { kind: "archive" }
  | { kind: "remove_cancelled" }
  | { kind: "panel" }
  | { kind: "close_warning" }
  | { kind: "auto_close" }
  | { kind: "close_notice" }
  | { kind: "no_show_ping" }
  | { kind: "tod_note" }
  | { kind: "began_note" }
  | { kind: "raid_conflict" }
  | { kind: "discord_event"; action: DiscordEventAction };

/** What to do to an event's Discord event (the server's Events list). */
export type DiscordEventAction = "create" | "update" | "start" | "complete" | "cancel";

/** Discord scheduled event statuses. */
export const DISCORD_EVENT_STATUS = { scheduled: 1, active: 2, completed: 3, cancelled: 4 } as const;

/** Whether this event should have a Discord event at all. */
export function wantsDiscordEvent(ev: Pick<EventRow, "testMode"> & { awardsDkp?: boolean }, settings: Pick<GuildSettings, "events">) {
  // No-DKP events are only on the site and in their channel.
  return ev.awardsDkp !== false && settings.events.discordEvents && (!ev.testMode || settings.events.discordEventsForTests);
}

/** The next change the Discord event needs, if any. Pure. */
export function discordEventStep(ev: EventRow, settings: Pick<GuildSettings, "events">, now = new Date()): DiscordEventAction | null {
  const has = !!ev.discordEventId;
  const st = ev.discordEventStatus ?? DISCORD_EVENT_STATUS.scheduled;
  // A deleted event deletes its Discord event too, whatever state it's in. (Older cancelled ones were only marked cancelled there.)
  if (ev.status === "cancelled") return has && st !== DISCORD_EVENT_STATUS.cancelled ? "cancel" : null;
  if (ev.status === "archived" || (has && st >= DISCORD_EVENT_STATUS.completed)) return null;
  if (ev.status === "closed") return has ? "complete" : null;
  if (ev.status === "live") return has && st < DISCORD_EVENT_STATUS.active ? "start" : null;
  // Scheduled. A Discord event needs the channel to link to, and a start in the future.
  if (ev.discordEventId === null) {
    return wantsDiscordEvent(ev, settings) && ev.channelId && ev.startAt.getTime() > now.getTime() + 60_000 ? "create" : null;
  }
  return has && !ev.discordEventSyncedAt ? "update" : null;
}

type RaidClock = Pick<EventRow, "startAt" | "endedAt" | "checksPausedAt" | "checksPausedMs">;

/** When a checkpoint is due: idx hours after the start, plus the time the raid spent paused (up to now, if it's paused now). */
export function checkDueAt(ev: RaidClock, idx: number, now = new Date()) {
  const pausedNow = ev.checksPausedAt ? Math.max(0, now.getTime() - ev.checksPausedAt.getTime()) : 0;
  return new Date(ev.startAt.getTime() + idx * TICK_MINUTES * 60_000 + ev.checksPausedMs + pausedNow);
}

/** The next hourly check of a running raid, or null when there are no more (ended, or the last one is taken). */
export function nextCheck(ev: RaidClock & Pick<EventRow, "status">, tickCount: number, now = new Date()) {
  if (ev.status !== "live" || ev.endedAt || tickCount > MAX_TICKS) return null;
  return { idx: tickCount, label: tickLabel(tickCount), at: checkDueAt(ev, tickCount, now) };
}

/** The number of the final check a raid gets when it's ended now, or null: too soon after the last check, or none left. Paused time doesn't count. */
export function finalCheckIdx(ev: RaidClock & Pick<EventRow, "status">, tickCount: number, now = new Date()) {
  const next = nextCheck(ev, tickCount, now);
  // Before the On time check there's no last check to count from.
  if (!next || tickCount === 0) return null;
  const sinceLast = now.getTime() - checkDueAt(ev, tickCount - 1, now).getTime();
  return sinceLast > FINAL_CHECK_MINUTES * 60_000 ? next.idx : null;
}

/**
 * The next thing the bot should do for an event, given the time and how many
 * checkpoints exist. Pure, so the timing rules are easy to test.
 */
export function nextEventStep(ev: EventRow, settings: Pick<GuildSettings, "events">, tickCount: number, now = new Date()): EventStep | null {
  const t = now.getTime();
  const start = ev.startAt.getTime();
  const discord = discordEventStep(ev, settings, now);
  if (ev.status === "cancelled") {
    if (discord) return { kind: "discord_event", action: discord };
    // Channel (if any) first, then the row itself.
    return { kind: "remove_cancelled" };
  }
  if (ev.status === "archived") return null;
  const archiveAt = archiveTime(ev, settings).getTime();
  const closeAt = start + AUTO_CLOSE_HOURS * 3_600_000;
  if ((ev.status === "live" || ev.status === "closed") && t >= archiveAt) return { kind: "archive" };
  // Channel, panel and thread are made one at a time and each is saved as soon
  // as it exists, so a restart part way through finishes the set instead of
  // starting a second channel.
  if (!ev.channelId || !ev.panelMessageId || !ev.threadId) return { kind: "channel" };
  if (ev.batphone && !ev.todNoteAt && (ev.status === "scheduled" || ev.status === "live")) return { kind: "tod_note" };
  if (ev.status === "scheduled") {
    if (t >= start) return { kind: "start" };
    // The start or reminder time changed after the reminder went out: the old one goes before a new one is due.
    if (ev.reminderMessageId && !ev.reminderSentAt) return { kind: "clear_reminder" };
    const lead = ev.reminderMinutes ?? settings.events.reminderMinutes;
    if (lead > 0 && !ev.reminderSentAt && t >= start - lead * 60_000) return { kind: "reminder" };
  }
  // A no-DKP event has no attendance, items or close: once started it only keeps its panel until the archive.
  if (ev.awardsDkp === false) {
    if (ev.reminderMessageId && ev.status !== "scheduled") return { kind: "clear_reminder" };
    // A DKP raid was scheduled over it: its creator is told once, in its channel.
    if (ev.raidConflict) return { kind: "raid_conflict" };
    if (discord) return { kind: "discord_event", action: discord };
    return ev.panelDirtyAt ? { kind: "panel" } : null;
  }
  if (ev.status === "live" && t >= closeAt) return { kind: "auto_close" };
  if (ev.status === "live" && tickCount <= MAX_TICKS) {
    // The raid's clock stops while it's paused and for good once it's ended. A
    // check that came due just before that is still taken.
    const stopped = ev.checksPausedAt ?? ev.endedAt;
    const clock = stopped ? Math.min(t, stopped.getTime()) : t;
    const due = start + tickCount * TICK_MINUTES * 60_000 + ev.checksPausedMs;
    // A checkpoint is "missed" when the next one would be due too: the bot was
    // offline through it, so reading voice now would credit the wrong hour.
    if (tickCount === 0 || clock >= due) {
      return { kind: "tick", idx: tickCount, missed: (tickCount < MAX_TICKS || !!stopped) && t >= due + TICK_MINUTES * 60_000 };
    }
  }
  // A raid that has started says so once, with where to add items. After the checks, so a failed post can't hold
  // one up. One that was already closed when the bot got to it (offline through the whole raid) doesn't.
  if (ev.status === "live" && !ev.beganNoteAt) return { kind: "began_note" };
  // The event has begun, so its start reminder goes away (people took it for an
  // attendance check). After the checks, so a failed delete can't hold one up.
  if (ev.reminderMessageId && ev.status !== "scheduled") return { kind: "clear_reminder" };
  if (ev.status === "live" && !ev.closeWarnedAt && t >= closeAt - CLOSE_WARNING_HOURS * 3_600_000) return { kind: "close_warning" };
  if (ev.status === "closed" && !ev.closeNoticeAt) return { kind: "close_notice" };
  if (ev.status === "closed" && !ev.noShowPingedAt && t >= archiveAt - NO_SHOW_PING_HOURS * 3_600_000) return { kind: "no_show_ping" };
  if (discord) return { kind: "discord_event", action: discord };
  if (ev.panelDirtyAt) return { kind: "panel" };
  return null;
}

/** The note posted in a raid's channel when it starts: where to add items and use the other /event commands. */
export function beganMessage(links: { threadId: string | null; eventUrl: string }) {
  const thread = links.threadId ? `the thread <#${links.threadId}>` : "the event's thread";
  return `This event has begun! To add items or use other \`/event\` commands use ${thread} or the event's page on the website <${links.eventUrl}>`;
}

/** Records what the bot did to an event's Discord event. id "" = none, don't make one. */
export async function markDiscordEvent(db: Tx, eventId: number, change: { discordEventId?: string | null; synced?: boolean; status?: number }) {
  await db
    .update(events)
    .set({
      ...(change.discordEventId !== undefined ? { discordEventId: change.discordEventId } : {}),
      ...(change.synced ? { discordEventSyncedAt: new Date() } : {}),
      ...(change.status !== undefined ? { discordEventStatus: change.status } : {}),
    })
    .where(eq(events.id, eventId));
}

export async function findEventByDiscordEvent(db: Tx, discordEventId: string) {
  const [row] = await db.select().from(events).where(eq(events.discordEventId, discordEventId));
  return row;
}

export async function setEventDiscord(db: Tx, eventId: number, ids: { channelId?: string | null; threadId?: string | null; panelMessageId?: string | null }) {
  await db.update(events).set({ ...ids, updatedAt: new Date() }).where(eq(events.id, eventId));
}

/** messageId: the reminder posted in the channel, or null when there was nobody to ping. */
export async function markReminderSent(db: Tx, eventId: number, messageId: string | null) {
  await db.update(events).set({ reminderSentAt: new Date(), reminderMessageId: messageId }).where(eq(events.id, eventId));
}

/** The start reminder is gone from the channel. */
export async function clearReminderMessage(db: Tx, eventId: number) {
  await db.update(events).set({ reminderMessageId: null }).where(eq(events.id, eventId));
}

export async function clearPanelDirty(db: Tx, eventId: number, seenAt: Date) {
  // Only clear if nothing changed again since the panel was drawn.
  await db.update(events).set({ panelDirtyAt: null }).where(and(eq(events.id, eventId), sql`${events.panelDirtyAt} <= ${seenAt}`));
}

/** Ask the bot to redraw the event's panel on its next pass. */
export async function markPanelDirty(db: Tx, eventId: number) {
  await db.update(events).set({ panelDirtyAt: new Date() }).where(eq(events.id, eventId));
}

/** Who to ping for the start reminder. */
export async function reminderMemberIds(db: Tx, eventId: number) {
  const rows = await db
    .select({ id: eventSignups.memberId })
    .from(eventSignups)
    .where(and(eq(eventSignups.eventId, eventId), inArray(eventSignups.status, ["going", "tentative"])));
  return rows.map((r) => r.id);
}

/**
 * Marks an event started and, for a weekly event, creates next week's event
 * from the series settings. Returns the new event, if one was made.
 */
export async function startEvent(db: Tx, eventId: number, timezone: string, guild?: { settings: Pick<GuildSettings, "features"> }): Promise<EventRow | null> {
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev || ev.status !== "scheduled") return null;
    // What it pays is fixed now, from its type's and mobs' values at this moment: later edits to DKP Values only reach events that start afterwards. Each week of a weekly event is its own event, so each takes the values at its own start.
    const payoutRule = ev.awardsDkp ? await currentValues(tx, ev.templateId) : undefined;
    // A raid that starts while its mob's earthquake spawn is up is an earthquake raid, however it was made:
    // its time of death never moves the mob's timer, and its close infers none.
    const [mob] = ev.mobId !== null && !ev.earthquake ? await tx.select().from(mobs).where(eq(mobs.id, ev.mobId)) : [];
    const earthquake = !!mob && quakeActive(mob);
    await tx.update(events).set({ status: "live", panelDirtyAt: new Date(), payoutDirtyAt: new Date(), updatedAt: new Date(), ...(payoutRule ? { payoutRule } : {}), ...(earthquake ? { earthquake: true } : {}) }).where(eq(events.id, eventId));
    await recordAudit(tx, SYSTEM_ACTOR, { type: "event", action: "event.started", summary: `${ev.title} started`, entityType: "event", entityId: eventId });
    // A raid for a mob ends the hourly roles held on that mob (its trackers and the like); other roles carry on.
    if (guild && ev.mobId !== null && ev.awardsDkp && !ev.testMode) await closeRolesForRaid(tx, guild, ev.mobId);
    return createNextOccurrence(tx, ev, timezone);
  });
}

/** The week after `from` for a series: a week later, on the series' weekday and local time (edits may have moved them). */
function nextWeek(from: Date, series: Pick<typeof eventSeries.$inferSelect, "weekday" | "startTime">, timezone: string) {
  const [hh, mm] = series.startTime.split(":").map(Number);
  let next = addZonedDays(from, 7, timezone);
  const p = zonedParts(next, timezone);
  next = addZonedDays(next, (series.weekday - p.weekday + 7) % 7, timezone);
  const np = zonedParts(next, timezone);
  return zonedTimeToUtc(np.year, np.month, np.day, hh!, mm!, timezone);
}

/** How far ahead the calendar shows a weekly event's coming weeks. */
export const SERIES_PREVIEW_WEEKS = 26;

export type ProjectedOccurrence = {
  seriesId: number;
  /** The latest occurrence that exists; the coming weeks copy its series' settings. */
  fromEventId: number;
  startAt: Date;
  title: string;
  typeId: number | null;
  mobId: number | null;
  description: string | null;
  minLevel: number | null;
  maxLevel: number | null;
  signupCap: number | null;
  imageId: number | null;
  testMode: boolean;
  awardsDkp: boolean;
  createdBy: string | null;
};

/**
 * The coming weeks of each repeating event, for the calendar only. Nothing is
 * stored: each week's real event (and its Discord channel) is still made when
 * the week before starts. Looks at most SERIES_PREVIEW_WEEKS ahead of now.
 */
export async function projectedOccurrences(db: Tx, from: Date, to: Date, timezone: string, now = new Date()): Promise<ProjectedOccurrence[]> {
  const limit = new Date(Math.min(to.getTime(), now.getTime() + SERIES_PREVIEW_WEEKS * 7 * 86_400_000));
  if (limit <= from) return [];
  const series = await db.select().from(eventSeries).where(eq(eventSeries.active, true));
  const out: ProjectedOccurrence[] = [];
  for (const s of series) {
    const [latest] = await db.select().from(events).where(eq(events.seriesId, s.id)).orderBy(sql`${events.startAt} desc`).limit(1);
    if (!latest || latest.status === "cancelled") continue;
    const c = s.config as Partial<EventConfig>;
    let at = nextWeek(latest.startAt, s, timezone);
    while (at < limit) {
      if (at >= from)
        out.push({
          seriesId: s.id,
          fromEventId: latest.id,
          startAt: at,
          title: c.title ?? s.title ?? latest.title,
          typeId: c.typeId ?? s.templateId,
          mobId: c.mobId ?? null,
          description: c.description ?? null,
          minLevel: c.minLevel ?? null,
          maxLevel: c.maxLevel ?? null,
          signupCap: c.signupCap ?? null,
          imageId: c.imageId ?? null,
          testMode: latest.testMode,
          awardsDkp: latest.awardsDkp,
          createdBy: s.createdBy,
        });
      at = nextWeek(at, s, timezone);
    }
  }
  return out;
}

/**
 * A weekly event's next week, made once per occurrence: when it starts, or
 * when it's cancelled before starting so the series carries on.
 */
async function createNextOccurrence(tx: Tx, ev: EventRow, timezone: string): Promise<EventRow | null> {
  if (!ev.seriesId || ev.nextCreatedAt) return null;
  const [series] = await tx.select().from(eventSeries).where(eq(eventSeries.id, ev.seriesId));
  await tx.update(events).set({ nextCreatedAt: new Date() }).where(eq(events.id, ev.id));
  if (!series?.active) return null;
  const c = series.config as Partial<EventConfig>;
  const next = nextWeek(ev.startAt, series, timezone);
  const [row] = await tx
    .insert(events)
    .values({
      templateId: c.typeId ?? series.templateId,
      mobId: c.mobId ?? null,
      seriesId: series.id,
      title: c.title ?? series.title ?? ev.title,
      description: c.description ?? null,
      voiceChannelId: c.voiceChannelId ?? series.voiceChannelId,
      roleSlots: c.roleSlots ?? [],
      signupCap: c.signupCap ?? null,
      minLevel: c.minLevel ?? null,
      maxLevel: c.maxLevel ?? null,
      reminderMinutes: c.reminderMinutes ?? null,
      groupOverrides: c.groupOverrides ?? {},
      imageId: c.imageId ?? null,
      startAt: next,
      testMode: ev.testMode,
      awardsDkp: ev.awardsDkp,
      singleAward: ev.singleAward,
      createdBy: series.createdBy,
    })
    .returning();
  if (c.customRoles?.length) await syncCustomRoles(tx, row!.id, c.customRoles.map((r) => ({ ...r, id: null })), { roleSlots: c.roleSlots ?? [], groupOverrides: c.groupOverrides ?? {} }, {});
  await recordAudit(tx, SYSTEM_ACTOR, { type: "event", action: "event.created", summary: `Next week's ${row!.title} was created`, entityType: "event", entityId: row!.id });
  return row!;
}

export async function markArchived(db: Tx, eventId: number) {
  const [ev] = await db.update(events).set({ status: "archived", archivedAt: new Date(), channelId: null, threadId: null, panelMessageId: null }).where(eq(events.id, eventId)).returning();
  if (ev) await recordAudit(db, SYSTEM_ACTOR, { type: "event", action: "event.archived", summary: `${ev.title} was archived and its channel removed`, entityType: "event", entityId: eventId });
}

/** The archive synopsis is in the archive channel; never post it again. */
export async function markSynopsisPosted(db: Tx, eventId: number) {
  await db.update(events).set({ synopsisPostedAt: new Date() }).where(eq(events.id, eventId));
}

/**
 * Claims the one "Interested doesn't sign you up" DM for a person and event.
 * True the first time only, across bot restarts.
 */
export async function claimInterestNudge(db: Tx, eventId: number, memberId: string): Promise<boolean> {
  const rows = await db.insert(eventInterestNudges).values({ eventId, memberId }).onConflictDoNothing().returning({ eventId: eventInterestNudges.eventId });
  return rows.length > 0;
}

/** Undo a claim when the DM couldn't be sent for a reason worth retrying. */
export async function releaseInterestNudge(db: Tx, eventId: number, memberId: string) {
  await db.delete(eventInterestNudges).where(and(eq(eventInterestNudges.eventId, eventId), eq(eventInterestNudges.memberId, memberId)));
}


/** A member's own checkpoints at an event (for the My attendance picker). */
export async function myTickIds(db: Tx, eventId: number, memberId: string) {
  const rows = await db
    .select({ tickId: tickAttendance.tickId })
    .from(tickAttendance)
    .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
    .where(and(eq(eventTicks.eventId, eventId), eq(tickAttendance.memberId, memberId)));
  return rows.map((r) => r.tickId);
}

export async function findEventByChannel(db: Tx, channelId: string) {
  const [ev] = await db.select().from(events).where(and(eq(events.channelId, channelId), ne(events.status, "archived")));
  return ev;
}

