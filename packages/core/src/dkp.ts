/**
 * Points (DKP): payout types, the values each event type and raid mob pays,
 * the awards events make, item costs, and balances.
 *
 * How an event pays out:
 * - When it starts, the event takes a snapshot of its event type's payouts and
 *   amounts (and every raid mob's own amounts for that type), so later edits
 *   to the values only affect events that start afterwards.
 * - Awards are worked out from the event's checkpoints, kills and bonuses and
 *   written to the ledger when the event is archived (archiveWithAwards).
 *   Until then the event page shows them as pending (computeAwards).
 * - Balances count only archived events (isCounted): hand awards and item
 *   costs at a running event are in the ledger but don't count yet.
 * - Every ledger row gets its own audit entry.
 * - Points always go to the attending character: the one the member signed up
 *   with, else their highest-level character.
 */
import { and, asc, desc, eq, gte, inArray, isNull, isNotNull, lte, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import {
  PAYOUT_RECIPIENTS,
  PAYOUT_TRIGGERS,
  characters,
  dkpLedger,
  eventLoot,
  eventSignups,
  events,
  eventTemplates,
  eventTicks,
  eventTypePayouts,
  members,
  mobPayoutValues,
  mobs,
  payoutTypes,
  settings,
  tickAttendance,
  type CheckBonus,
  type EventBonuses,
  type PayoutRecipients,
  type PayoutTrigger,
  type Tx,
} from "@tn/db";
import type { Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { isUniqueViolation, PermissionError, UserError } from "./errors";
import { canEditEvent, requireDkpEvent, endSingleRaid, NOKILL_IDX_BASE, checkDueAt, checkpointLabel, KILL_IDX_BASE, listTicks, markArchived, MAX_TICKS, timedTickCount, TOD_IDX, type EventRow, channelName } from "./events";
import { featureEnabled } from "./guild-settings";
import { formatDate } from "./format";
import { auditEventAwards, auditLedgerRows, isCounted, isSpend, refundPurchases, reverseNet } from "./ledger";

export { PAYOUT_TRIGGERS, PAYOUT_RECIPIENTS };
export type { PayoutTrigger, PayoutRecipients };

type GuildLike = { settings: Pick<GuildSettings, "features"> & Partial<Pick<GuildSettings, "dkp">> };

export type PayoutType = typeof payoutTypes.$inferSelect;

/**
 * The payouts are fixed (Dustin, 2026-12-21): one per trigger, each with a
 * clear trigger point, either a time from the event's start or a Discord
 * command. Officers set what each pays per event type and raid mob.
 */
/**
 * "manual" (Officer award) was dropped from the list (Dustin, 2026-12-21); hand awards pick no payout.
 * The old "No kill" (no_kill) was dropped too and Time of death (tod) became "No Kill" (Dustin, 2026-12-27):
 * a single award raid pays it to everyone on its attendance when it closes without a kill.
 */
export const PAYOUT_ORDER: PayoutTrigger[] = ["on_time", "hourly", "kill", "tod"];
/** The payouts a single award raid has: one of the two, once, to everyone on its attendance. */
export const SINGLE_AWARD_TRIGGERS: PayoutTrigger[] = ["kill", "tod"];

export const PAYOUT_NAME: Record<PayoutTrigger, string> = {
  on_time: "On time",
  hourly: "Hourly",
  no_kill: "No kill (retired)",
  kill: "Kill",
  tod: "No Kill",
  manual: "Officer award",
};

export const PAYOUT_DESCRIPTION: Record<PayoutTrigger, string> = {
  on_time: "Pays once at the event's start time. The bot reads who is in voice then.",
  hourly: "Pays at each hourly check after the start (Hour 1 at start + 1h, Hour 2 at start + 2h, and so on). Stopping the raid over 30 minutes after the last check takes one final check, which pays the same. The bot reads who is in voice at each one.",
  no_kill: "Retired. Older events that started with it still pay it when they close without a kill.",
  kill: "Single award raids: pays once, to everyone on the raid's attendance, when the raid is marked Kill (the Kill button or /event kill). Other raids: pays each time Add Kill is pressed or /event kill [mob] is run (or a kill is recorded on the event page), at that mob's value, to whoever is in voice right then. /tod and items never record kills.",
  tod: "Single award raids: pays once, to everyone on the raid's attendance, when the raid is marked No Kill (the No Kill button or /event nokill), or closes 24 hours after its start without being marked. Other raids: pays each time Add No-Kill is pressed or /event nokill is run, for a failed attempt, to whoever is in voice right then. /tod and items never record one.",
  manual: "Never pays on its own. An officer picks it under Give an award on the event page, and the amount fills in from its value.",
};

export type PayoutGroup = "time" | "command" | "hand";
export const PAYOUT_GROUP: Record<PayoutTrigger, PayoutGroup> = { on_time: "time", hourly: "time", no_kill: "time", kill: "command", tod: "command", manual: "hand" };
export const PAYOUT_GROUP_LABEL: Record<PayoutGroup, string> = { time: "Based on event start time", command: "Discord command", hand: "By hand" };

/** "Discord command: Kill" style label for where a payout's trigger is shown. */
export const TRIGGER_LABEL: Record<PayoutTrigger, string> = Object.fromEntries(
  PAYOUT_ORDER.map((t) => [t, `${PAYOUT_GROUP_LABEL[PAYOUT_GROUP[t]]}: ${PAYOUT_NAME[t]}`]),
) as Record<PayoutTrigger, string>;

export const RECIPIENTS_LABEL: Record<PayoutRecipients, string> = {
  voice: "Everyone in voice or manually added at this trigger",
  attendees: "Everyone in voice or manually added at this trigger", // retired option; paid like voice
};

/** Largest amount a value or a single award can be. */
export const MAX_AMOUNT = 100_000;

/** Who can see points at all (the feature switch). */
export function dkpVisible(guild: GuildLike, access: Access | null | undefined) {
  return featureEnabled(guild.settings, "dkp", access);
}

/** Officers and up edit the values (with the feature on for them). */
export function canEditDkpValues(guild: GuildLike, access: Access | null | undefined) {
  return dkpVisible(guild, access) && !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

function requireValuesEditor(guild: GuildLike, actor: Actor) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canEditDkpValues(guild, actor.access)) throw new PermissionError("Only officers can change these values.");
}

function cleanAmount(v: number | null | undefined, what: string, { allowNull = false, allowNegative = false } = {}): number | null {
  if (v === null || v === undefined || (typeof v === "number" && Number.isNaN(v))) {
    if (allowNull) return null;
    throw new UserError(`${what} needs an amount.`);
  }
  if (!Number.isInteger(v)) throw new UserError(`${what} must be a whole number.`);
  if (v > MAX_AMOUNT || v < (allowNegative ? -MAX_AMOUNT : 0)) throw new UserError(`${what} must be between ${allowNegative ? -MAX_AMOUNT : 0} and ${MAX_AMOUNT}.`);
  return v;
}

// ---------------------------------------------------------------------------
// Payout types
// ---------------------------------------------------------------------------

/**
 * Makes the guild's payout types the fixed set: one active row per trigger,
 * named and ordered as above. Older custom payouts are retired (their values
 * move to the fixed payout with the same trigger where it has none). Cheap
 * when nothing needs changing; run when the values page opens.
 */
export async function ensureFixedPayoutTypes(db: Tx) {
  const rows = await db.select().from(payoutTypes).orderBy(asc(payoutTypes.sortOrder), asc(payoutTypes.id));
  const keep = new Map<PayoutTrigger, (typeof rows)[number]>();
  for (const t of PAYOUT_ORDER) {
    const k = rows.find((r) => r.trigger === t && r.active) ?? rows.find((r) => r.trigger === t);
    if (k) keep.set(t, k);
  }
  const keepIds = new Set([...keep.values()].map((r) => r.id));
  const ok =
    keep.size === PAYOUT_ORDER.length &&
    rows.every((r) => (keepIds.has(r.id) ? r.active && r.name === PAYOUT_NAME[r.trigger] && r.sortOrder === PAYOUT_ORDER.indexOf(r.trigger) + 1 : !r.active));
  if (ok) return;
  await db.transaction(async (tx) => {
    // Retire the rest, freeing their names, and move their values to the fixed payout where it has none.
    for (const r of rows.filter((x) => !keepIds.has(x.id))) {
      // The old "No kill" paid single award raids that closed without a kill: its values become those types' No Kill values, where they have none.
      const noKill = r.trigger === "no_kill" ? keep.get("tod") : undefined;
      if (noKill) {
        await tx.execute(sql`insert into event_type_payouts (guild_id, event_type_id, payout_type_id, amount) select guild_id, event_type_id, ${noKill.id}, amount from event_type_payouts where payout_type_id = ${r.id} and coalesce(amount, 0) > 0 and event_type_id in (select id from event_templates where single_award) on conflict (event_type_id, payout_type_id) do update set amount = excluded.amount where coalesce(event_type_payouts.amount, 0) = 0`);
        await tx.execute(sql`insert into mob_payout_values (guild_id, mob_id, event_type_id, payout_type_id, amount) select guild_id, mob_id, event_type_id, ${noKill.id}, amount from mob_payout_values where payout_type_id = ${r.id} and event_type_id in (select id from event_templates where single_award) on conflict do nothing`);
      }
      const k = keep.get(r.trigger);
      if (k) {
        await tx.execute(sql`insert into event_type_payouts (guild_id, event_type_id, payout_type_id, amount) select guild_id, event_type_id, ${k.id}, amount from event_type_payouts where payout_type_id = ${r.id} on conflict do nothing`);
        await tx.execute(sql`insert into mob_payout_values (guild_id, mob_id, event_type_id, payout_type_id, amount) select guild_id, mob_id, event_type_id, ${k.id}, amount from mob_payout_values where payout_type_id = ${r.id} on conflict do nothing`);
      }
      await tx.update(payoutTypes).set({ active: false, name: `${r.name} (retired ${r.id})`.slice(0, 80), updatedAt: new Date() }).where(eq(payoutTypes.id, r.id));
    }
    for (const t of PAYOUT_ORDER) {
      const k = keep.get(t);
      const values = { name: PAYOUT_NAME[t], trigger: t, recipients: "voice" as const, sortOrder: PAYOUT_ORDER.indexOf(t) + 1, active: true, updatedAt: new Date() };
      if (k) await tx.update(payoutTypes).set(values).where(eq(payoutTypes.id, k.id));
      else await tx.insert(payoutTypes).values(values);
    }
  });
}

/** Old name, kept for callers: the payout types are now fixed. */
export const ensureStarterPayoutTypes = ensureFixedPayoutTypes;

export async function listPayoutTypes(db: Tx, { includeInactive = false } = {}): Promise<PayoutType[]> {
  return db
    .select()
    .from(payoutTypes)
    .where(includeInactive ? undefined : eq(payoutTypes.active, true))
    .orderBy(asc(payoutTypes.sortOrder), asc(payoutTypes.id));
}

// ---------------------------------------------------------------------------
// Event type defaults (General) and raid mob values
// ---------------------------------------------------------------------------

export type EventTypePayout = typeof eventTypePayouts.$inferSelect;
export type MobPayoutValue = typeof mobPayoutValues.$inferSelect;

export async function listEventTypePayouts(db: Tx): Promise<EventTypePayout[]> {
  return db.select().from(eventTypePayouts);
}

export async function listMobPayoutValues(db: Tx): Promise<MobPayoutValue[]> {
  return db.select().from(mobPayoutValues);
}

/**
 * Sets which payouts apply to an event type and its default amount for each
 * (null = the payout's own default). Payouts left out no longer apply, and
 * raid mob values for them under this event type are removed.
 */
export async function saveEventTypePayouts(db: Tx, actor: Actor, guild: GuildLike, eventTypeId: number, entries: { payoutTypeId: number; amount: number | null }[]) {
  requireValuesEditor(guild, actor);
  const [type] = await db.select().from(eventTemplates).where(eq(eventTemplates.id, eventTypeId));
  if (!type) throw new UserError("That event type no longer exists.");
  const known = new Map((await listPayoutTypes(db, { includeInactive: true })).map((p) => [p.id, p]));
  const clean = new Map<number, number | null>();
  for (const e of entries) {
    const p = known.get(e.payoutTypeId);
    if (!p) throw new UserError("One of those payouts no longer exists.");
    clean.set(p.id, cleanAmount(e.amount, `${type.name}'s ${p.name}`, { allowNull: true }));
  }
  return db.transaction(async (tx) => {
    const before = await tx.select().from(eventTypePayouts).where(eq(eventTypePayouts.eventTypeId, eventTypeId));
    const had = new Map(before.map((b) => [b.payoutTypeId, b.amount]));
    const removed = [...had.keys()].filter((id) => !clean.has(id));
    if (removed.length) {
      await tx.delete(eventTypePayouts).where(and(eq(eventTypePayouts.eventTypeId, eventTypeId), inArray(eventTypePayouts.payoutTypeId, removed)));
      await tx.delete(mobPayoutValues).where(and(eq(mobPayoutValues.eventTypeId, eventTypeId), inArray(mobPayoutValues.payoutTypeId, removed)));
    }
    const changes: { text: string; payout: string; before: number | null | undefined; after: number | null | undefined }[] = [];
    for (const [pid, amount] of clean) {
      const name = known.get(pid)!.name;
      const show = (a: number | null) => String(a ?? 0);
      if (!had.has(pid)) changes.push({ text: `added ${name} at ${show(amount)}`, payout: name, before: undefined, after: amount });
      else if (had.get(pid) !== amount) changes.push({ text: `${name} ${show(had.get(pid)!)} → ${show(amount)}`, payout: name, before: had.get(pid), after: amount });
      else continue;
      await tx
        .insert(eventTypePayouts)
        .values({ eventTypeId, payoutTypeId: pid, amount })
        .onConflictDoUpdate({ target: [eventTypePayouts.eventTypeId, eventTypePayouts.payoutTypeId], set: { amount, updatedAt: new Date() } });
    }
    for (const pid of removed) {
      const name = known.get(pid)?.name ?? `payout ${pid}`;
      changes.push({ text: `removed ${name}`, payout: name, before: had.get(pid), after: undefined });
    }
    // One audit entry per value changed.
    for (const c of changes) {
      await recordAudit(tx, actor, {
        type: "dkp",
        action: "event_type_payouts.changed",
        summary: `${actor.name} changed ${type.name} values: ${c.text}`,
        entityType: "event_type",
        entityId: eventTypeId,
        before: c.before === undefined ? undefined : { payout: c.payout, amount: c.before },
        after: c.after === undefined ? undefined : { payout: c.payout, amount: c.after },
      });
    }
    return { changed: changes.length };
  });
}

/**
 * Sets a raid mob's own amounts: one entry per event type and payout that
 * applies to it (null, left out, or equal to the event type's amount = use
 * the event type's default).
 */
export async function saveMobPayoutValues(db: Tx, actor: Actor, guild: GuildLike, mobId: number, entries: { eventTypeId: number; payoutTypeId: number; amount: number | null }[]) {
  requireValuesEditor(guild, actor);
  const [mob] = await db.select().from(mobs).where(eq(mobs.id, mobId));
  if (!mob) throw new UserError("That mob no longer exists.");
  if (mob.kind !== "raid") throw new UserError("Only raid mobs have their own values.");
  const mobTypes = new Set((await db.select({ id: eventTemplates.id }).from(eventTemplates).where(eq(eventTemplates.mobSpecific, true))).map((t) => t.id));
  // Each applicable pair and its event type amount (the mob's default).
  const defaults = new Map((await listEventTypePayouts(db)).filter((a) => mobTypes.has(a.eventTypeId)).map((a) => [`${a.eventTypeId}:${a.payoutTypeId}`, a.amount ?? 0]));
  const applicable = new Set(defaults.keys());
  const typeNames = new Map((await db.select({ id: eventTemplates.id, name: eventTemplates.name }).from(eventTemplates)).map((t) => [t.id, t.name]));
  const payoutNames = new Map((await listPayoutTypes(db, { includeInactive: true })).map((p) => [p.id, p.name]));
  const wanted = new Map<string, { eventTypeId: number; payoutTypeId: number; amount: number }>();
  for (const e of entries) {
    const key = `${e.eventTypeId}:${e.payoutTypeId}`;
    if (!applicable.has(key)) continue; // no longer applies, or the event type isn't mob specific
    const amount = cleanAmount(e.amount, `${typeNames.get(e.eventTypeId) ?? "Event"} ${payoutNames.get(e.payoutTypeId) ?? "payout"}`, { allowNull: true });
    // The same as the event type's amount = no own value, so it keeps following the event type.
    if (amount !== null && amount !== defaults.get(key)) wanted.set(key, { eventTypeId: e.eventTypeId, payoutTypeId: e.payoutTypeId, amount });
  }
  return db.transaction(async (tx) => {
    const before = await tx.select().from(mobPayoutValues).where(eq(mobPayoutValues.mobId, mobId));
    const had = new Map(before.map((b) => [`${b.eventTypeId}:${b.payoutTypeId}`, b.amount]));
    const name = (key: string) => {
      const [t, p] = key.split(":").map(Number);
      return `${typeNames.get(t!) ?? "?"} ${payoutNames.get(p!) ?? "?"}`;
    };
    const changes: { text: string; value: string; before: number | null; after: number | null }[] = [];
    for (const [key, amount] of had) {
      if (!wanted.has(key)) {
        const [t, p] = key.split(":").map(Number);
        await tx.delete(mobPayoutValues).where(and(eq(mobPayoutValues.mobId, mobId), eq(mobPayoutValues.eventTypeId, t!), eq(mobPayoutValues.payoutTypeId, p!)));
        changes.push({ text: `${name(key)} ${amount} → default`, value: name(key), before: amount, after: null });
      }
    }
    for (const [key, w] of wanted) {
      if (had.get(key) === w.amount) continue;
      changes.push({ text: `${name(key)} ${had.has(key) ? had.get(key) : "default"} → ${w.amount}`, value: name(key), before: had.get(key) ?? null, after: w.amount });
      await tx
        .insert(mobPayoutValues)
        .values({ mobId, ...w })
        .onConflictDoUpdate({ target: [mobPayoutValues.mobId, mobPayoutValues.eventTypeId, mobPayoutValues.payoutTypeId], set: { amount: w.amount, updatedAt: new Date() } });
    }
    // One audit entry per value changed (null = the event type's default).
    for (const c of changes) {
      await recordAudit(tx, actor, {
        type: "dkp",
        action: "mob_payouts.changed",
        summary: `${actor.name} changed ${mob.name}'s value: ${c.text}`,
        entityType: "mob",
        entityId: mobId,
        before: { value: c.value, amount: c.before },
        after: { value: c.value, amount: c.after },
      });
    }
    return { changed: changes.length };
  });
}

// ---------------------------------------------------------------------------
// The snapshot an event takes when it starts
// ---------------------------------------------------------------------------

export interface SnapshotPayout {
  id: number;
  name: string;
  trigger: PayoutTrigger;
  recipients: PayoutRecipients;
  /** What the event type pays for it. */
  amount: number;
}

export interface PayoutSnapshot {
  at: string;
  typeId: number | null;
  payouts: SnapshotPayout[];
  /** mob id → payout id → amount, for raid mobs with their own values under this event type (mob-specific types only). */
  mobs: Record<string, Record<string, number>>;
}

export function snapshotOf(ev: Pick<EventRow, "payoutRule">): PayoutSnapshot | null {
  const r = ev.payoutRule as Partial<PayoutSnapshot> | null;
  return r && typeof r.at === "string" && Array.isArray(r.payouts) ? (r as PayoutSnapshot) : null;
}

/** The values an event of this type pays right now. */
export async function currentValues(db: Tx, typeId: number | null): Promise<PayoutSnapshot> {
  const snap: PayoutSnapshot = { at: new Date().toISOString(), typeId, payouts: [], mobs: {} };
  if (!typeId) return snap;
  const rows = await db
    .select({ p: payoutTypes, amount: eventTypePayouts.amount })
    .from(eventTypePayouts)
    .innerJoin(payoutTypes, eq(payoutTypes.id, eventTypePayouts.payoutTypeId))
    .where(and(eq(eventTypePayouts.eventTypeId, typeId), eq(payoutTypes.active, true)))
    .orderBy(asc(payoutTypes.sortOrder), asc(payoutTypes.id));
  snap.payouts = rows.map((r) => ({ id: r.p.id, name: r.p.name, trigger: r.p.trigger, recipients: r.p.recipients, amount: r.amount ?? 0 }));
  const [type] = await db.select({ mobSpecific: eventTemplates.mobSpecific }).from(eventTemplates).where(eq(eventTemplates.id, typeId));
  if (!type?.mobSpecific) return snap;
  const ids = new Set(snap.payouts.map((p) => p.id));
  for (const v of await db.select().from(mobPayoutValues).where(eq(mobPayoutValues.eventTypeId, typeId))) {
    if (!ids.has(v.payoutTypeId)) continue;
    (snap.mobs[String(v.mobId)] ??= {})[String(v.payoutTypeId)] = v.amount;
  }
  return snap;
}

/** What a payout pays at this event for this mob: the mob's own value, else the event type's default. */
export function amountFor(snap: PayoutSnapshot, payout: SnapshotPayout, mobId: number | null | undefined) {
  const own = mobId != null ? snap.mobs[String(mobId)]?.[String(payout.id)] : undefined;
  return own ?? payout.amount;
}

// ---------------------------------------------------------------------------
// Which character attended
// ---------------------------------------------------------------------------

/** For each member: the character they signed up with, else their highest-level character (then by name). */
export async function attendingCharacters(db: Tx, eventId: number, memberIds: string[]): Promise<Map<string, { id: number; name: string } | null>> {
  const out = new Map<string, { id: number; name: string } | null>();
  if (!memberIds.length) return out;
  const signed = await db
    .select({ memberId: eventSignups.memberId, id: characters.id, name: characters.name })
    .from(eventSignups)
    .innerJoin(characters, eq(characters.id, eventSignups.characterId))
    .where(and(eq(eventSignups.eventId, eventId), inArray(eventSignups.memberId, memberIds)));
  for (const s of signed) out.set(s.memberId, { id: s.id, name: s.name });
  const rest = memberIds.filter((m) => !out.has(m));
  if (rest.length) {
    const chars = await db
      .select({ memberId: characters.memberId, id: characters.id, name: characters.name })
      .from(characters)
      .where(inArray(characters.memberId, rest))
      .orderBy(sql`${characters.level} desc nulls last`, asc(sql`lower(${characters.name})`));
    for (const c of chars) if (!out.has(c.memberId)) out.set(c.memberId, { id: c.id, name: c.name });
  }
  for (const m of memberIds) if (!out.has(m)) out.set(m, null);
  return out;
}

// ---------------------------------------------------------------------------
// Kills
// ---------------------------------------------------------------------------

/** Adds a kill checkpoint, without the editor check (recordKill checks it). */
export async function insertKill(db: Tx, ev: Pick<EventRow, "id">, mobId: number | null, at = new Date()) {
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`coalesce(max(${eventTicks.idx}) - ${KILL_IDX_BASE - 1}, 0)::int` })
    .from(eventTicks)
    .where(and(eq(eventTicks.eventId, ev.id), eq(eventTicks.kind, "kill")));
  const [tick] = await db
    .insert(eventTicks)
    .values({ eventId: ev.id, idx: KILL_IDX_BASE + n, kind: "kill", mobId, takenAt: at, voicePending: true })
    .returning();
  await db.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, ev.id));
  return tick!;
}

export async function killCount(db: Tx, eventId: number, mobId?: number | null) {
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(eventTicks)
    .where(and(eq(eventTicks.eventId, eventId), eq(eventTicks.kind, "kill"), mobId != null ? eq(eventTicks.mobId, mobId) : undefined));
  return n;
}

/** The values an event pays: its own snapshot once it started, else today's. */
async function valuesOf(db: Tx, ev: EventRow) {
  return snapshotOf(ev) ?? (await currentValues(db, ev.templateId));
}

/** What a kill of this mob pays each person at an event with these values, before any bonus. */
export function killWorth(snap: PayoutSnapshot, mobId: number | null) {
  return snap.payouts.filter((p) => p.trigger === "kill").reduce((n, p) => n + amountFor(snap, p, mobId), 0);
}

/**
 * Whether /event kill can record a paying kill at this event, and the raid
 * mobs it pays for. An event for one mob goes by that mob's value.
 */
export async function eventKills(db: Tx, ev: EventRow) {
  const snap = await valuesOf(db, ev);
  const raid = await db.select({ id: mobs.id, name: mobs.name }).from(mobs).where(and(eq(mobs.kind, "raid"), eq(mobs.active, true))).orderBy(asc(sql`lower(${mobs.name})`));
  const paying = raid.filter((m) => killWorth(snap, m.id) > 0);
  return { pays: ev.mobId ? killWorth(snap, ev.mobId) > 0 : killWorth(snap, null) > 0 || paying.length > 0, mobs: paying };
}

async function raidMobByName(db: Tx, name: string) {
  const [m] = await db
    .select()
    .from(mobs)
    .where(and(eq(mobs.kind, "raid"), sql`lower(${mobs.name}) = ${name.trim().toLowerCase()}`))
    .limit(1);
  return m;
}

/**
 * /event kill (and the event page): a mob died at this running event. The bot
 * then reads who is in voice, and Kill payouts go to them. Any event can have
 * several kills. Officers and the event's creator.
 */
export async function recordKill(db: Tx, actor: Actor, guild: GuildLike, ev: EventRow, mobName?: string | null) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "kills");
  if (ev.singleAward) throw new UserError("A single award raid has one award: mark it Kill or No Kill instead.");
  if (!canEditEvent(actor.access, actor.discordId, ev)) throw new PermissionError("Only officers or the event's creator can record a kill.");
  if (ev.status !== "live") throw new UserError(ev.status === "scheduled" ? "Kills can be recorded once the event has started." : "This event is closed, so kills can't be added.");
  let mobId = ev.mobId;
  let mobLabel: string | null = null;
  if (mobName?.trim()) {
    const m = await raidMobByName(db, mobName);
    if (!m) throw new UserError(`There's no mob called ${mobName.trim()}. Officers add raid mobs in Admin > Taxonomy.`);
    mobId = m.id;
    mobLabel = m.name;
  } else if (mobId) {
    const [m] = await db.select({ name: mobs.name }).from(mobs).where(eq(mobs.id, mobId));
    mobLabel = m?.name ?? null;
  }
  if (!killWorth(await valuesOf(db, ev), mobId)) {
    throw new UserError("This event type and mob pairing doesn't have a configured DKP payout, so no kill was recorded.");
  }
  const tick = await insertKill(db, ev, mobId);
  await recordAudit(db, actor, {
    type: "event",
    action: "event.kill",
    summary: `${actor.name} recorded ${checkpointLabel(tick, mobLabel)} at ${ev.title}`,
    entityType: "event",
    entityId: ev.id,
    after: { tickId: tick.id, mobId },
  });
  return { tick, mobName: mobLabel };
}

/** Takes back a kill recorded by mistake, with any points it paid. */
export async function removeKill(db: Tx, actor: Actor, guild: GuildLike, tickId: number) {
  const [tick] = await db.select().from(eventTicks).where(and(eq(eventTicks.id, tickId), eq(eventTicks.kind, "kill")));
  if (!tick) throw new UserError("That kill no longer exists.");
  const [ev] = await db.select().from(events).where(eq(events.id, tick.eventId));
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  if (!canEditEvent(actor.access, actor.discordId, ev!)) throw new PermissionError("Only officers or the event's creator can remove a kill.");
  if (ev!.status === "archived" || ev!.status === "cancelled") throw new UserError("That event is over.");
  return db.transaction(async (tx) => {
    const back = await reverseNet(tx, and(eq(dkpLedger.eventId, ev!.id), eq(dkpLedger.tickId, tickId), inArray(dkpLedger.reason, ["payout", "reversal"]), isNull(dkpLedger.reversesId))!, { note: "Kill removed", createdBy: actor.discordId });
    await auditLedgerRows(tx, actor, back, { action: "dkp.reversed", context: ev!.title });
    await tx.delete(eventTicks).where(eq(eventTicks.id, tickId));
    // Its number can go to a later kill, which shouldn't inherit this one's bonus.
    await tx.update(events).set({ bonuses: sql`${events.bonuses} - ${String(tick.idx)}::text`, panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, ev!.id));
    await recordAudit(tx, actor, { type: "event", action: "event.kill_removed", summary: `${actor.name} removed ${checkpointLabel(tick)} from ${ev!.title}`, entityType: "event", entityId: ev!.id, before: { tickId, mobId: tick.mobId } });
    return { event: ev! };
  });
}

/**
 * Deletes a whole checkpoint with everyone's attendance on it and any points
 * it paid. An hourly one still counts as taken, so the bot doesn't take it
 * again. Officers only, until the event is archived.
 */
export async function deleteCheckpoint(db: Tx, actor: Actor, guild: GuildLike, tickId: number) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can delete a checkpoint.");
  const [tick] = await db.select().from(eventTicks).where(eq(eventTicks.id, tickId));
  if (!tick) throw new UserError("That checkpoint no longer exists.");
  if (tick.kind === "kill") {
    await removeKill(db, actor, guild, tickId);
    return { label: checkpointLabel(tick) };
  }
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, tick.eventId)).for("update");
    if (!ev || ev.status === "archived" || ev.status === "cancelled") throw new UserError("That event is over.");
    const on = await tx.select({ memberId: tickAttendance.memberId }).from(tickAttendance).where(eq(tickAttendance.tickId, tickId));
    const back = await reverseNet(tx, and(eq(dkpLedger.eventId, ev.id), eq(dkpLedger.tickId, tickId), inArray(dkpLedger.reason, ["payout", "reversal"]), isNull(dkpLedger.reversesId))!, { note: "Checkpoint deleted", createdBy: actor.discordId });
    await auditLedgerRows(tx, actor, back, { action: "dkp.reversed", context: ev.title });
    const gone = await tx.delete(eventTicks).where(eq(eventTicks.id, tickId)).returning({ id: eventTicks.id });
    if (!gone.length) throw new UserError("That checkpoint no longer exists.");
    await tx
      .update(events)
      .set({ deletedChecks: [...ev.deletedChecks, tick.idx], bonuses: sql`${events.bonuses} - ${String(tick.idx)}::text`, panelDirtyAt: new Date(), payoutDirtyAt: new Date(), lastActivityAt: new Date() })
      .where(eq(events.id, ev.id));
    await recordAudit(tx, actor, {
      type: "event",
      action: "event.checkpoint_deleted",
      summary: `${actor.name} deleted the ${checkpointLabel(tick)} checkpoint from ${ev.title} (${on.length} ${on.length === 1 ? "person" : "people"} on it)`,
      entityType: "event",
      entityId: ev.id,
      before: { tickId, idx: tick.idx, members: on.map((a) => a.memberId) },
    });
    return { label: checkpointLabel(tick) };
  });
}

/**
 * The time of death checkpoint: once per event, when /tod or the first item
 * records the death of a mob with a spawn variance. The bot reads voice for it
 * like a kill. Returns the new checkpoint, or null when it already has one.
 */
export async function insertTodTick(db: Tx, ev: Pick<EventRow, "id" | "deletedChecks">, mobId: number | null, at = new Date()) {
  // An officer deleted it: a later /tod only sets the time.
  if (ev.deletedChecks.includes(TOD_IDX)) return null;
  const [tick] = await db
    .insert(eventTicks)
    .values({ eventId: ev.id, idx: TOD_IDX, kind: "tod", mobId, takenAt: at, voicePending: true })
    .onConflictDoNothing()
    .returning();
  if (tick) await db.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, ev.id));
  return tick ?? null;
}

/** What the No Kill payout pays each person at this event, before any bonus. */
export function noKillWorth(snap: PayoutSnapshot, mobId: number | null) {
  return snap.payouts.filter((p) => p.trigger === "tod").reduce((n, p) => n + amountFor(snap, p, mobId), 0);
}

/**
 * Marks a single award raid Kill or No Kill (the panel's buttons, the event
 * page, /event kill, /event nokill). Marking it again switches it, until the
 * event is archived. The first mark of a running raid ends it and reads voice
 * once more for its rolling attendance. Any applicant or above (Dustin,
 * 2027-01-01: "anyone can set kill/no-kill"); test events stay with the people
 * who can edit them. Hourly raids' kills and no kills keep their own rules.
 */
export function canSetOutcome(access: Access | null | undefined, actorId: string | null | undefined, ev: Pick<EventRow, "createdBy" | "testMode">) {
  return canEditEvent(access, actorId, ev) || (!!access?.isGuildMember && !ev.testMode);
}

export async function setSingleOutcome(db: Tx, actor: Actor, guild: GuildLike, ev: EventRow, outcome: "kill" | "no_kill") {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "kills");
  if (!ev.singleAward) throw new UserError("Only single award raids are marked Kill or No Kill as a whole.");
  if (!canSetOutcome(actor.access, actor.discordId, ev)) throw new PermissionError("Only guild applicants and members can mark this raid Kill or No Kill.");
  if (ev.status === "scheduled") throw new UserError("This raid hasn't started yet.");
  if (ev.status !== "live" && ev.status !== "closed") throw new UserError("This event is archived, so its award is final.");
  const word = outcome === "kill" ? "Kill" : "No Kill";
  if (ev.outcome === outcome) return { changed: false, read: false, word, from: null as string | null };
  await db.update(events).set({ outcome, panelDirtyAt: new Date(), payoutDirtyAt: new Date(), lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(events.id, ev.id));
  // The fight is over: one more voice read (unless a time of death already took it), and no more after that.
  const tick = ev.status === "live" ? await insertTodTick(db, ev, ev.mobId) : null;
  await endSingleRaid(db, ev);
  const from = ev.outcome === "kill" ? "Kill" : ev.outcome === "no_kill" ? "No Kill" : null;
  await recordAudit(db, actor, {
    type: "event",
    action: "event.outcome",
    summary: `${actor.name} marked ${ev.title} ${word}${from ? ` (was ${from})` : ""}`,
    entityType: "event",
    entityId: ev.id,
    before: { outcome: ev.outcome },
    after: { outcome },
  });
  return { changed: true, read: !!tick, word, from };
}

/**
 * Add No-Kill, /event nokill: a failed attempt at a running hourly raid. The
 * bot reads who is in voice, and they get the No Kill value. A raid can have
 * several. Officers only. On a single award raid it marks the raid No Kill.
 */
export async function recordNoKill(db: Tx, actor: Actor, guild: GuildLike, ev: EventRow) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "kills");
  if (ev.singleAward) throw new UserError("A single award raid has one award: mark it Kill or No Kill instead.");
  if (!actor.access?.isOfficer) throw new PermissionError("Only officers can record a no kill.");
  if (ev.status !== "live") throw new UserError(ev.status === "scheduled" ? "A no kill can be recorded once the event has started." : "This event is closed, so a no kill can't be added.");
  if (!noKillWorth(await valuesOf(db, ev), ev.mobId)) throw new UserError("This event type and mob pairing doesn't have a No Kill DKP value, so no checkpoint was recorded.");
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`coalesce(max(${eventTicks.idx}) - ${NOKILL_IDX_BASE - 1}, 0)::int` })
    .from(eventTicks)
    .where(and(eq(eventTicks.eventId, ev.id), eq(eventTicks.kind, "nokill")));
  const [tick] = await db.insert(eventTicks).values({ eventId: ev.id, idx: NOKILL_IDX_BASE + n, kind: "nokill", mobId: ev.mobId, takenAt: new Date(), voicePending: true }).returning();
  await db.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, ev.id));
  await recordAudit(db, actor, { type: "event", action: "event.no_kill", summary: `${actor.name} recorded ${checkpointLabel(tick!)} at ${ev.title}`, entityType: "event", entityId: ev.id, after: { tickId: tick!.id } });
  return { tick: tick! };
}

/** Kills, the time of death and an ended raid's final hourly check waiting for the bot to read who is in voice. */
export async function pendingKills(db: Tx, eventId: number) {
  return db
    .select()
    .from(eventTicks)
    .where(and(eq(eventTicks.eventId, eventId), eq(eventTicks.voicePending, true)))
    .orderBy(asc(eventTicks.idx));
}

/** How long after a kill the bot still reads voice for it; later (the bot was offline) it's marked missed and members add themselves. */
export const KILL_VOICE_GRACE_MINUTES = 15;

/** The bot read voice for a kill (or it was missed). Only roster members are recorded. */
export async function recordKillVoice(db: Tx, tickId: number, voiceMemberIds: string[], missed: boolean) {
  return db.transaction(async (tx) => {
    const [tick] = await tx
      .update(eventTicks)
      .set({ voicePending: false, missed, voiceCount: missed ? 0 : voiceMemberIds.length })
      .where(and(eq(eventTicks.id, tickId), eq(eventTicks.voicePending, true)))
      .returning();
    if (!tick) return null;
    const known = !missed && voiceMemberIds.length ? (await tx.select({ id: members.discordId }).from(members).where(inArray(members.discordId, voiceMemberIds))).map((m) => m.id) : [];
    if (known.length) await tx.insert(tickAttendance).values(known.map((memberId) => ({ tickId, memberId, source: "voice" as const }))).onConflictDoNothing();
    await tx.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, tick.eventId));
    const [ev] = await tx.select({ title: events.title }).from(events).where(eq(events.id, tick.eventId));
    await recordAudit(tx, SYSTEM_ACTOR, {
      type: "event",
      action: "event.kill_voice",
      summary: missed
        ? `${checkpointLabel(tick)} at ${ev?.title ?? `event ${tick.eventId}`}: voice wasn't read (the bot was offline); members can add themselves`
        : `${checkpointLabel(tick)} at ${ev?.title ?? `event ${tick.eventId}`}: ${known.length} on the roster in voice`,
      entityType: "event",
      entityId: tick.eventId,
    });
    return { tick, recorded: known.length };
  });
}

// ---------------------------------------------------------------------------
// Working out an event's awards
// ---------------------------------------------------------------------------

/** Automatic awards and their corrections, not hand awards or items. */
export const isAutomatic = and(inArray(dkpLedger.reason, ["payout", "reversal"]), isNull(dkpLedger.reversesId), isNull(dkpLedger.lootId))!;

/** Rows settleEvent compares against: an event's automatic awards. */
function autoRows(eventId: number) {
  return and(eq(dkpLedger.eventId, eventId), isAutomatic)!;
}

export interface Award {
  payoutTypeId: number | null;
  tickId: number | null;
  memberId: string;
  characterId: number | null;
  amount: number;
  label: string;
}

/**
 * The automatic awards an event's checkpoints, kills and bonuses come to right
 * now, one per payout, checkpoint and member. Writes nothing: the event page
 * shows these as pending until the event is archived. With `memberId`, only
 * that member's.
 */
export async function computeAwards(db: Tx, ev: EventRow, snap: PayoutSnapshot, memberId?: string): Promise<Award[]> {
  // Started before DKP did: it pays nothing, pending or archived.
  if (ev.beforeDkpStart) return [];
  const ticks = await db.select().from(eventTicks).where(eq(eventTicks.eventId, ev.id)).orderBy(asc(eventTicks.idx));
  const att = ticks.length
    ? await db
        .select({ tickId: tickAttendance.tickId, memberId: tickAttendance.memberId })
        .from(tickAttendance)
        .where(and(inArray(tickAttendance.tickId, ticks.map((t) => t.id)), memberId ? eq(tickAttendance.memberId, memberId) : undefined))
    : [];
  const byTick = new Map<number, string[]>();
  for (const a of att) byTick.set(a.tickId, [...(byTick.get(a.tickId) ?? []), a.memberId]);
  const everyone = [...new Set(att.map((a) => a.memberId))];
  const chars = await attendingCharacters(db, ev.id, everyone);
  const killMobIds = [...new Set(ticks.filter((t) => t.kind === "kill" && t.mobId).map((t) => t.mobId!))];
  const mobNames = new Map(killMobIds.length ? (await db.select({ id: mobs.id, name: mobs.name }).from(mobs).where(inArray(mobs.id, killMobIds))).map((m) => [m.id, m.name]) : []);
  const want: Award[] = [];
  const pay = (payoutTypeId: number | null, tickId: number | null, who: string[], amount: number, label: string) => {
    if (!amount) return;
    for (const memberId of who) want.push({ payoutTypeId, tickId, memberId, characterId: chars.get(memberId)?.id ?? null, amount, label });
  };
  const timed = ticks.filter((t) => t.kind === "tick");
  const kills = ticks.filter((t) => t.kind === "kill" && !t.voicePending);
  // "No kill" pays once the event is over (closed, or being archived now).
  const over = ev.status === "closed" || ev.status === "archived";
  if (ev.singleAward) {
    // One award, once, to everyone on the rolling attendance; its checkpoints pay nothing themselves.
    const single = await singleAward(db, ev, snap, ticks);
    for (const a of single.awards) pay(a.payoutTypeId, null, everyone, a.amount, a.label);
    if (single.awards.length && single.flat) pay(null, null, everyone, single.flat, "Bonus: Attendance");
  }
  for (const p of ev.singleAward ? [] : snap.payouts) {
    // No Kill: each failed attempt recorded with Add No-Kill or /event nokill, to whoever is on it.
    if (p.trigger === "tod") {
      for (const t of ticks.filter((x) => x.kind === "nokill" && !x.voicePending)) pay(p.id, t.id, byTick.get(t.id) ?? [], multiplied(amountFor(snap, p, ev.mobId), bonusFor(ev, t.idx)), checkpointLabel({ idx: t.idx }));
    }
    // The amount at a check, with that check's multiplier (or the one on all checks).
    const at = (idx: number, mobId: number | null | undefined) => multiplied(amountFor(snap, p, mobId), bonusFor(ev, idx));
    // Everyone in voice or manually added at that check or kill (the only option now).
    const who = (tickId: number | null) => (tickId === null ? everyone : (byTick.get(tickId) ?? []));
    if (p.trigger === "on_time") {
      const t = timed.find((x) => x.idx === 0);
      if (t) pay(p.id, t.id, who(t.id), at(t.idx, ev.mobId), p.name);
    } else if (p.trigger === "hourly") {
      for (const t of timed.filter((x) => x.idx >= 1)) pay(p.id, t.id, who(t.id), at(t.idx, ev.mobId), `${p.name}: ${checkpointLabel({ idx: t.idx })}`);
    } else if (p.trigger === "kill") {
      for (const t of kills) pay(p.id, t.id, who(t.id), at(t.idx, t.mobId), t.mobId && mobNames.get(t.mobId) ? `${p.name}: ${mobNames.get(t.mobId)}` : `${p.name} (${checkpointLabel({ idx: t.idx })})`);
    } else if (p.trigger === "tod" && ev.todAt && (ev.todSource === "tod" || ev.todSource === "item") && !ev.deletedChecks.includes(TOD_IDX)) {
      // Once per event, when /tod or the first item set its time of death (not the rough one from the close).
      // Whoever is on the time of death checkpoint (in voice when it was recorded, or added since).
      // Only raids that took that checkpoint before No Kill got its own button (Dustin, 2026-12-27) still have one.
      const k = ticks.find((t) => t.kind === "tod");
      if (k && !k.voicePending) pay(p.id, k.id, who(k.id), at(TOD_IDX, ev.mobId), p.name);
    } else if (p.trigger === "no_kill" && over && !ticks.some((t) => t.kind === "kill")) {
      // Single-target raids: everyone who attended (Dustin, 2026-12-21).
      // Not an attendance check, so check bonuses don't touch it.
      pay(p.id, null, everyone, amountFor(snap, p, ev.mobId), p.name);
    }
  }
  // Flat bonuses: an extra award at each check they're on, to whoever is on that check.
  for (const t of ev.singleAward ? [] : ticks) {
    const b = bonusFor(ev, t.idx);
    if (b?.kind === "flat" && !t.voicePending) pay(null, t.id, byTick.get(t.id) ?? [], b.value, `Bonus: ${checkpointLabel({ idx: t.idx }, t.mobId ? mobNames.get(t.mobId) : null)}`);
  }
  const byKey = new Map<string, Award>();
  for (const a of want) {
    const k = awardKey(a);
    const prev = byKey.get(k);
    byKey.set(k, prev ? { ...prev, amount: prev.amount + a.amount } : a);
  }
  return [...byKey.values()];
}

export interface SingleAward {
  /** kill or no_kill = marked so, or (no_kill) closed without being marked; open = still running, not marked. */
  outcome: "kill" | "no_kill" | "open";
  /** What everyone on the attendance gets, the raid's multiplier included. Empty while open, or when the value is 0. */
  awards: { payoutTypeId: number; label: string; amount: number }[];
  /** A flat bonus on the raid: paid once more to everyone, with the award. */
  flat: number;
  /** While open: what No Kill would pay if the raid closes as it stands. */
  ifNoKill: number;
  /** While open: what Kill would pay. */
  ifKill: number;
}

/**
 * A single award raid's one award (Dustin, 2026-12-27): Kill or No Kill as it
 * was marked (the buttons, /event kill, /event nokill; it can be switched
 * until the event is archived), else No Kill when it closes unmarked, 24
 * hours after its start. Items never decide it. Only the bonus on the whole raid applies: a
 * multiplier on the award, a flat amount once on top.
 */
export async function singleAward(db: Tx, ev: EventRow, snap: PayoutSnapshot, ticks?: { kind: string; mobId: number | null }[]): Promise<SingleAward> {
  ticks ??= await db.select({ kind: eventTicks.kind, mobId: eventTicks.mobId }).from(eventTicks).where(eq(eventTicks.eventId, ev.id)).orderBy(asc(eventTicks.idx));
  void ticks;
  const bonus = ev.bonuses[ALL_CHECKS] ?? null;
  const list = (trigger: PayoutTrigger, mobId: number | null, label: (p: SnapshotPayout) => string) =>
    snap.payouts
      .filter((p) => p.trigger === trigger)
      .map((p) => ({ payoutTypeId: p.id, label: label(p), amount: multiplied(amountFor(snap, p, mobId), bonus) }))
      .filter((a) => a.amount);
  const killAwards = list("kill", ev.mobId, (p) => p.name);
  // No Kill is the payout that used to be Time of death; a raid that started before the change may only hold the old "No kill".
  const newer = list("tod", ev.mobId, () => PAYOUT_NAME.tod);
  const noKillAwards = newer.length ? newer : list("no_kill", ev.mobId, () => PAYOUT_NAME.tod);
  const sum = (a: { amount: number }[]) => a.reduce((n, x) => n + x.amount, 0);
  const over = ev.status === "closed" || ev.status === "archived";
  const outcome = ev.outcome === "kill" ? "kill" : ev.outcome === "no_kill" || over ? "no_kill" : "open";
  return {
    outcome,
    awards: outcome === "kill" ? killAwards : outcome === "no_kill" ? noKillAwards : [],
    flat: bonus?.kind === "flat" ? bonus.value : 0,
    ifNoKill: sum(noKillAwards),
    ifKill: sum(killAwards),
  };
}

function awardKey(a: { payoutTypeId: number | null; tickId: number | null; memberId: string }) {
  return `${a.payoutTypeId ?? "bonus"}|${a.tickId ?? "-"}|${a.memberId}`;
}

/**
 * Writes an event's automatic awards to the ledger. Points count only once an
 * event is archived, so this runs as part of archiving (archiveWithAwards).
 * Safe to run again: it writes only the difference, one audit entry per
 * character with their total. Does nothing while the feature is off.
 */
export async function settleEvent(db: Tx, guild: GuildLike & { timezone: string }, eventId: number, seenAt = new Date()) {
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev) return null;
    const clear = () => tx.update(events).set({ payoutDirtyAt: null }).where(and(eq(events.id, eventId), lte(events.payoutDirtyAt, seenAt)));
    // An event that doesn't award DKP pays nothing by any route, whatever values its type or mob has.
    if (!ev.awardsDkp || ev.beforeDkpStart || (guild.settings.features.dkp ?? "off") === "off" || ev.status === "scheduled" || ev.status === "cancelled") {
      await clear();
      return null;
    }
    let snap = snapshotOf(ev);
    if (!snap) {
      snap = await currentValues(tx, ev.templateId);
      await tx.update(events).set({ payoutRule: snap }).where(eq(events.id, eventId));
    }
    const wantBy = new Map((await computeAwards(tx, ev, snap)).map((a) => [awardKey(a), a]));
    // Compare with what's already in the ledger, per payout, checkpoint and member.
    const have = await tx
      .select({
        payoutTypeId: dkpLedger.payoutTypeId,
        tickId: dkpLedger.tickId,
        memberId: dkpLedger.memberId,
        characterId: dkpLedger.characterId,
        label: sql<string | null>`max(${dkpLedger.label})`,
        total: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int`,
      })
      .from(dkpLedger)
      .where(autoRows(eventId))
      .groupBy(dkpLedger.payoutTypeId, dkpLedger.tickId, dkpLedger.memberId, dkpLedger.characterId);
    const writes: (typeof dkpLedger.$inferInsert)[] = [];
    const settled = new Set<string>();
    for (const h of have) {
      if (!h.total) continue;
      const k = awardKey(h);
      const w = wantBy.get(k);
      if (w && w.characterId === h.characterId) {
        settled.add(k);
        if (w.amount !== h.total) writes.push({ memberId: h.memberId, characterId: h.characterId, eventId, payoutTypeId: h.payoutTypeId, tickId: h.tickId, amount: w.amount - h.total, reason: "payout", label: w.label, note: "Attendance changed" });
      } else {
        // No longer due, or now due to a different character: take it back.
        writes.push({ memberId: h.memberId, characterId: h.characterId, eventId, payoutTypeId: h.payoutTypeId, tickId: h.tickId, amount: -h.total, reason: "payout", label: h.label, note: w ? "Moved to the character they attended with" : "No longer due" });
      }
    }
    for (const [k, w] of wantBy) {
      if (settled.has(k) || !w.amount) continue;
      writes.push({ memberId: w.memberId, characterId: w.characterId, eventId, payoutTypeId: w.payoutTypeId, tickId: w.tickId, amount: w.amount, reason: "payout", label: w.label });
    }
    if (writes.length) {
      const rows = await tx.insert(dkpLedger).values(writes).returning();
      await auditEventAwards(tx, SYSTEM_ACTOR, rows, { eventId, context: `${ev.title} (${formatDate(ev.startAt, guild.timezone)})` });
    }
    await clear();
    return { written: writes.length };
  });
}

/**
 * Archives an event and writes its automatic awards in one go, so its points
 * start counting at the same moment (and a restart can't leave one without
 * the other).
 */
export async function archiveWithAwards(db: Tx, guild: GuildLike & { timezone: string }, eventId: number) {
  return db.transaction(async (tx) => {
    const r = await settleEvent(tx, guild, eventId);
    await markArchived(tx, eventId);
    return r;
  });
}

// ---------------------------------------------------------------------------
// Event bonus and hand awards
// ---------------------------------------------------------------------------

function requireEventDkpEditor(guild: GuildLike, actor: Actor, ev: EventRow) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canEditEvent(actor.access, actor.discordId, ev)) throw new PermissionError("Only officers or the event's creator can do that.");
  if (ev.status === "cancelled") throw new UserError("That event was deleted.");
}

/** The key of the bonus on every check of an event, including later ones. */
export const ALL_CHECKS = "all";
export const MAX_MULTIPLIER = 10;

/** The bonus that applies at a check: its own, else the one on all checks. They never stack. */
export function bonusFor(ev: Pick<EventRow, "bonuses">, idx: number): CheckBonus | null {
  return ev.bonuses[String(idx)] ?? ev.bonuses[ALL_CHECKS] ?? null;
}

function multiplied(amount: number, bonus: CheckBonus | null) {
  return bonus?.kind === "multiplier" ? Math.round(amount * bonus.value) : amount;
}

export const MAX_JUSTIFICATION = 150;

/** A typed reason, tidied; refuses an empty one. */
export function cleanJustification(raw: string | null | undefined, what: string) {
  const why = (raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_JUSTIFICATION);
  if (!why) throw new UserError(`Give a justification for ${what}.`);
  return why;
}

/** "+5" or "×1.5". */
export function bonusText(b: CheckBonus) {
  return b.kind === "flat" ? `+${b.value}` : `×${b.value}`;
}

export function sameBonus(a: CheckBonus | null | undefined, b: CheckBonus | null | undefined) {
  return a?.kind === b?.kind && a?.value === b?.value;
}

export interface BonusCheck {
  /** The check's idx as text. */
  key: string;
  idx: number;
  label: string;
  /** When it was taken, or is due. */
  at: Date;
  /** People on it; null while it's still to come. */
  people: number | null;
  mobId: number | null;
  bonus: CheckBonus | null;
}

/** An event's attendance checks a bonus can go on: the ones taken, in order, then the On time and hourly ones still to come. */
export async function bonusChecks(db: Tx, ev: EventRow): Promise<BonusCheck[]> {
  // A single award raid has one award, so a bonus goes on the whole raid ("All checks") only.
  if (ev.singleAward) return [];
  const ticks = await listTicks(db, ev.id);
  const counts = new Map(
    ticks.length
      ? (
          await db
            .select({ tickId: tickAttendance.tickId, n: sql<number>`count(*)::int` })
            .from(tickAttendance)
            .where(inArray(tickAttendance.tickId, ticks.map((t) => t.id)))
            .groupBy(tickAttendance.tickId)
        ).map((c) => [c.tickId, c.n])
      : [],
  );
  const mobIds = [...new Set(ticks.map((t) => t.mobId).filter((m): m is number => m !== null))];
  const names = new Map(mobIds.length ? (await db.select({ id: mobs.id, name: mobs.name }).from(mobs).where(inArray(mobs.id, mobIds))).map((m) => [m.id, m.name]) : []);
  const own = (idx: number) => ev.bonuses[String(idx)] ?? null;
  const out: BonusCheck[] = ticks.map((t) => ({
    key: String(t.idx),
    idx: t.idx,
    label: checkpointLabel(t, t.kind === "kill" && t.mobId ? names.get(t.mobId) : null),
    at: t.takenAt,
    people: counts.get(t.id) ?? 0,
    mobId: t.kind === "kill" ? t.mobId : ev.mobId,
    bonus: own(t.idx),
  }));
  if (ev.status === "scheduled" || ev.status === "live") {
    for (let idx = timedTickCount(ticks, ev); idx <= MAX_TICKS && !ev.endedAt; idx++) {
      out.push({ key: String(idx), idx, label: checkpointLabel({ idx }), at: checkDueAt(ev, idx), people: null, mobId: ev.mobId, bonus: own(idx) });
    }
  }
  return out;
}

function triggerOf(idx: number): PayoutTrigger {
  if (idx === TOD_IDX || idx >= NOKILL_IDX_BASE) return "tod";
  if (idx >= KILL_IDX_BASE) return "kill";
  return idx === 0 ? "on_time" : "hourly";
}

/** What a check pays each person before and after a bonus. */
function checkPays(snap: PayoutSnapshot, trigger: PayoutTrigger, mobId: number | null, bonus: CheckBonus | null) {
  const amounts = snap.payouts.filter((p) => p.trigger === trigger).map((p) => amountFor(snap, p, mobId));
  const base = amounts.reduce((n, a) => n + a, 0);
  const pays = amounts.reduce((n, a) => n + multiplied(a, bonus), 0) + (bonus?.kind === "flat" ? bonus.value : 0);
  return { base, pays };
}

export interface AttendanceWorth {
  /** Checkpoint id → what being on it pays, bonuses included. */
  ticks: Record<number, number>;
  /** Paid once to everyone who is on any checkpoint (No kill; a single award raid's award and flat bonus, which has no payout). */
  everyone: { payoutTypeId: number | null; label: string; amount: number }[];
  /** A single award raid: its award as it stands. */
  single?: SingleAward;
  /** Member id → awards given by hand at this event. */
  hand: Record<string, number>;
  /**
   * Archived events only: what the ledger holds for each member, by checkpoint
   * id, or "p" and the payout's id for one that isn't tied to a checkpoint.
   */
  recorded: Record<string, Record<string, number>> | null;
}

/**
 * What each checkpoint of an event pays, for the attendance grid. Adds up to
 * the same totals as computeAwards. Null when the event has no points: none
 * were set, or it was archived without any being written.
 */
export async function attendanceWorth(db: Tx, ev: EventRow): Promise<AttendanceWorth | null> {
  if (ev.beforeDkpStart) return null;
  const snap = snapshotOf(ev) ?? (ev.status === "archived" ? null : await currentValues(db, ev.templateId));
  if (!snap) return null;
  if (ev.status === "archived") {
    const [written] = await db.select({ id: dkpLedger.id }).from(dkpLedger).where(eq(dkpLedger.eventId, ev.id)).limit(1);
    if (!written) return null;
  }
  const ticks = await listTicks(db, ev.id);
  const todPays = !!ev.todAt && (ev.todSource === "tod" || ev.todSource === "item") && !ev.deletedChecks.includes(TOD_IDX);
  const worth: AttendanceWorth = { ticks: {}, everyone: [], hand: {}, recorded: null };
  const single = ev.singleAward ? await singleAward(db, ev, snap, ticks) : null;
  if (single) {
    worth.single = single;
    worth.everyone = single.awards.map((a) => ({ ...a }));
    if (single.awards.length && single.flat) worth.everyone.push({ payoutTypeId: null, label: "Bonus", amount: single.flat });
  }
  for (const t of ticks) {
    if (single) {
      worth.ticks[t.id] = 0;
      continue;
    }
    const trigger = triggerOf(t.idx);
    const bonus = bonusFor(ev, t.idx);
    worth.ticks[t.id] = t.idx === TOD_IDX && !todPays ? (bonus?.kind === "flat" ? bonus.value : 0) : checkPays(snap, trigger, t.kind === "kill" ? t.mobId : ev.mobId, bonus).pays;
  }
  const over = ev.status === "closed" || ev.status === "archived";
  for (const p of single ? [] : snap.payouts) {
    let amount = 0;
    if (p.trigger === "no_kill" && over && !ticks.some((t) => t.kind === "kill")) amount = amountFor(snap, p, ev.mobId);
    if (amount) worth.everyone.push({ payoutTypeId: p.id, label: p.name, amount });
  }
  const hand = await db
    .select({ memberId: dkpLedger.memberId, total: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int` })
    .from(dkpLedger)
    .where(and(eq(dkpLedger.eventId, ev.id), sql`not (${autoRows(ev.id)})`, sql`not ${isSpend}`))
    .groupBy(dkpLedger.memberId);
  for (const h of hand) if (h.total) worth.hand[h.memberId] = h.total;
  if (ev.status === "archived") {
    worth.recorded = {};
    const rows = await db
      .select({ memberId: dkpLedger.memberId, tickId: dkpLedger.tickId, payoutTypeId: dkpLedger.payoutTypeId, total: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int` })
      .from(dkpLedger)
      .where(autoRows(ev.id))
      .groupBy(dkpLedger.memberId, dkpLedger.tickId, dkpLedger.payoutTypeId);
    for (const r of rows) {
      const mine = (worth.recorded[r.memberId] ??= {});
      const key = r.tickId !== null ? String(r.tickId) : `p${r.payoutTypeId ?? "bonus"}`;
      mine[key] = (mine[key] ?? 0) + r.total;
    }
  }
  return worth;
}

/** Officers and up, for the check bonuses (the event's creator isn't enough). */
export function canSetBonus(guild: GuildLike, access: Access | null | undefined) {
  return canEditDkpValues(guild, access);
}

/**
 * Sets, replaces or (null) removes the bonus on one attendance check, or on
 * all of them (ALL_CHECKS, including checks still to come). It only ever
 * affects this event, and can change until the event is archived. With
 * `expected` (the Remove Bonus button), it only acts while that's still the bonus there.
 */
export async function setCheckBonus(db: Tx, actor: Actor, guild: GuildLike, eventId: number, check: string, input: Pick<CheckBonus, "kind" | "value" | "why"> | null, expected?: CheckBonus) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canSetBonus(guild, actor.access)) throw new PermissionError("Only officers can set a bonus.");
  // Every bonus says why it was given, who set it and when (Dustin, 2026-12-30).
  const bonus: CheckBonus | null = input ? { kind: input.kind, value: input.value, why: cleanJustification(input.why, "the bonus"), by: actor.discordId ?? undefined, byName: actor.name, at: new Date().toISOString() } : null;
  if (bonus?.kind === "flat") {
    cleanAmount(bonus.value, "The flat bonus");
    if (bonus.value < 1) throw new UserError("The flat bonus must be at least 1.");
  }
  if (bonus?.kind === "multiplier" && !(bonus.value > 0 && bonus.value <= MAX_MULTIPLIER)) throw new UserError(`The multiplier must be more than 0 and at most ${MAX_MULTIPLIER}, such as 1.5.`);
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev || ev.status === "cancelled") throw new UserError("That event was deleted.");
    if (ev.status === "archived") throw new UserError("That event is archived; its awards are final.");
    requireDkpEvent(ev, "bonuses");
    const checks = await bonusChecks(tx, ev);
    // The dropdown sends a key; a typed label ("Hour 2") works too.
    const typed = check.trim().toLowerCase();
    const all = typed === ALL_CHECKS || typed === "all checks";
    const target = all ? null : (checks.find((c) => c.key === typed) ?? checks.find((c) => c.label.toLowerCase() === typed));
    if (!all && !target && !(bonus === null && ev.bonuses[typed])) throw new UserError("Pick an attendance check from the list, or All checks.");
    const key = all ? ALL_CHECKS : (target?.key ?? typed);
    const label = all ? "all checks" : (target?.label ?? checkpointLabel({ idx: Number(typed) }));
    const before = ev.bonuses[key] ?? null;
    if (!bonus && !before) throw new UserError(`There's no bonus on ${label}.`);
    if (expected && !sameBonus(before, expected)) throw new UserError(`The bonus on ${label} was already changed to ${bonusText(before!)}.`);
    const bonuses: EventBonuses = { ...ev.bonuses };
    if (bonus) bonuses[key] = bonus;
    else delete bonuses[key];
    await tx.update(events).set({ bonuses, payoutDirtyAt: new Date(), updatedAt: new Date() }).where(eq(events.id, eventId));
    await recordAudit(tx, actor, {
      type: "dkp",
      action: "event.bonus",
      summary: `${actor.name} ${bonus ? `set the bonus on ${label} at ${ev.title}: ${before ? bonusText(before) : "none"} → ${bonusText(bonus)} (${bonus.why})` : `removed the ${bonusText(before!)} bonus from ${label} at ${ev.title}`}`,
      entityType: "event",
      entityId: eventId,
      before: { check: key, bonus: before },
      after: { check: key, bonus },
    });
    const snap = snapshotOf(ev) ?? (await currentValues(tx, ev.templateId));
    const after = { bonuses };
    const lines = all
      ? (ev.singleAward ? (["kill", "tod"] as const) : (["on_time", "hourly", "kill", "tod"] as const))
          .map((t) => ({ name: PAYOUT_NAME[t], ...checkPays(snap, t, ev.mobId, bonuses[ALL_CHECKS] ?? null) }))
          // Time of death only pays for some mobs: leave it out when it's worth nothing.
          .filter((l) => l.name !== PAYOUT_NAME.tod || l.base > 0)
      : [];
    return {
      event: ev,
      key,
      label,
      before,
      bonus,
      /** One check: what it pays each person without a bonus and now, and to how many (null = still to come). */
      check: target ? { ...checkPays(snap, triggerOf(target.idx), target.mobId, bonusFor(after, target.idx)), people: target.people, inherited: bonus ? null : (bonuses[ALL_CHECKS] ?? null) } : null,
      /** All checks: each payout's amounts, and the checks whose own bonus applies instead. */
      lines,
      own: all ? checks.filter((c) => c.bonus).map((c) => ({ label: c.label, bonus: c.bonus! })) : [],
    };
  });
}

/**
 * (No longer on the event page, which uses adjustForEvent; older events still hold these.)
 * An officer's award from an event: to everyone who attended, or to chosen
 * members (each to the character they attended with). Amount may be negative
 * (a penalty). These aren't recalculated when attendance changes.
 */
export async function awardManual(
  db: Tx,
  actor: Actor,
  guild: GuildLike,
  eventId: number,
  input: { payoutTypeId: number | null; amount: number | null; memberIds: string[] | "attendees"; note?: string | null },
) {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId));
  if (!ev) throw new UserError("Event not found.");
  requireEventDkpEditor(guild, actor, ev);
  if (ev.status === "scheduled") throw new UserError("Awards can be made once the event has started.");
  const [payout] = input.payoutTypeId ? await db.select().from(payoutTypes).where(eq(payoutTypes.id, input.payoutTypeId)) : [];
  if (input.payoutTypeId && !payout) throw new UserError("That payout no longer exists.");
  const snap = snapshotOf(ev);
  const snapPayout = payout && snap?.payouts.find((p) => p.id === payout.id);
  const amount = cleanAmount(input.amount ?? (snapPayout ? amountFor(snap!, snapPayout, ev.mobId) : null), "The award", { allowNegative: true })!;
  if (!amount) throw new UserError("The award can't be 0.");
  let who: string[];
  if (input.memberIds === "attendees") {
    const rows = await db
      .selectDistinct({ memberId: tickAttendance.memberId })
      .from(tickAttendance)
      .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
      .where(eq(eventTicks.eventId, eventId));
    who = rows.map((r) => r.memberId);
    if (!who.length) throw new UserError("Nobody is on this event's attendance yet.");
  } else {
    who = [...new Set(input.memberIds)];
    if (!who.length) throw new UserError("Pick who gets it.");
    const found = await db.select({ id: members.discordId }).from(members).where(inArray(members.discordId, who));
    if (found.length !== who.length) throw new UserError("Someone picked isn't on the roster.");
  }
  const chars = await attendingCharacters(db, eventId, who);
  const note = input.note?.trim().slice(0, 200) || null;
  const label = payout?.name ?? "Award";
  const rows = await db
    .insert(dkpLedger)
    .values(who.map((memberId) => ({ memberId, characterId: chars.get(memberId)?.id ?? null, eventId, payoutTypeId: payout?.id ?? null, amount, reason: "manual" as const, label, note, createdBy: actor.discordId })))
    .returning();
  await auditLedgerRows(db, actor, rows, { action: "dkp.manual", context: `${actor.name} at ${ev.title}` });
  return { count: rows.length, amount, label };
}

/** Takes back one hand award (writes a reversing row). */
export async function reverseManual(db: Tx, actor: Actor, guild: GuildLike, ledgerId: number) {
  const [row] = await db.select().from(dkpLedger).where(eq(dkpLedger.id, ledgerId));
  if (!row || row.reason !== "manual") throw new UserError("That award no longer exists.");
  const [ev] = row.eventId ? await db.select().from(events).where(eq(events.id, row.eventId)) : [];
  if (ev) requireEventDkpEditor(guild, actor, ev);
  else if (!canEditDkpValues(guild, actor.access)) throw new PermissionError("Only officers can do that.");
  const [already] = await db.select({ id: dkpLedger.id }).from(dkpLedger).where(eq(dkpLedger.reversesId, ledgerId));
  if (already) throw new UserError("That award was already taken back.");
  await db.insert(dkpLedger).values({ memberId: row.memberId, characterId: row.characterId, eventId: row.eventId, payoutTypeId: row.payoutTypeId, amount: -row.amount, reason: "reversal", reversesId: row.id, label: row.label, note: "Taken back", createdBy: actor.discordId });
  const [m] = await db.select({ name: members.displayName }).from(members).where(eq(members.discordId, row.memberId));
  await recordAudit(db, actor, {
    type: "dkp",
    action: "dkp.manual_reversed",
    summary: `${actor.name} took back ${row.amount} (${row.label ?? "award"}) from ${m?.name ?? row.memberId}${ev ? ` at ${ev.title}` : ""}`,
    entityType: "event",
    entityId: row.eventId ?? undefined,
    before: { ledgerId, amount: row.amount },
  });
}

// ---------------------------------------------------------------------------
// Item costs
// ---------------------------------------------------------------------------

/** Charges an item's cost to the character who won it. Call in the same transaction as the loot row. */
export async function chargeItem(db: Tx, actor: Actor, loot: typeof eventLoot.$inferSelect, eventTitle: string) {
  if (!loot.cost || !loot.memberId) return;
  await db.insert(dkpLedger).values({
    memberId: loot.memberId,
    characterId: loot.characterId,
    eventId: loot.eventId,
    lootId: loot.id,
    amount: -loot.cost,
    reason: "item_purchase",
    label: loot.name,
    createdBy: actor.discordId,
  });
  await recordAudit(db, actor, {
    type: "dkp",
    action: "dkp.item_purchase",
    summary: `${actor.name} charged ${loot.characterName ?? "someone"} ${loot.cost} for ${loot.name} at ${eventTitle}`,
    entityType: "event",
    entityId: loot.eventId,
    after: { lootId: loot.id, cost: loot.cost, characterId: loot.characterId, memberId: loot.memberId },
  });
}

/** Refunds an item's cost (the item was deleted from the event). Call before deleting the loot row. */
export async function refundItem(db: Tx, actor: Actor, loot: typeof eventLoot.$inferSelect, eventTitle: string) {
  const n = await refundPurchases(db, eq(dkpLedger.lootId, loot.id), { note: "Item deleted from the event", createdBy: actor.discordId });
  if (n.length) {
    await recordAudit(db, actor, {
      type: "dkp",
      action: "dkp.item_refund",
      summary: `${actor.name} refunded ${loot.characterName ?? "someone"} ${loot.cost ?? ""} for ${loot.name} at ${eventTitle} (item deleted)`.replace("  ", " "),
      entityType: "event",
      entityId: loot.eventId,
      before: { lootId: loot.id, cost: loot.cost },
    });
  }
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

export interface Balance {
  earned: number;
  spent: number;
  balance: number;
}

const ZERO: Balance = { earned: 0, spent: 0, balance: 0 };

/**
 * Every character's and member's balance. Earned = awards net of corrections;
 * spent = item costs net of refunds. Only archived events count (isCounted).
 */
export async function allBalances(db: Tx) {
  const rows = await db
    .select({
      memberId: dkpLedger.memberId,
      characterId: dkpLedger.characterId,
      earned: sql<number>`coalesce(sum(${dkpLedger.amount}) filter (where not ${isSpend}), 0)::int`,
      spent: sql<number>`coalesce(-sum(${dkpLedger.amount}) filter (where ${isSpend}), 0)::int`,
    })
    .from(dkpLedger)
    .where(isCounted)
    .groupBy(dkpLedger.memberId, dkpLedger.characterId);
  const byCharacter = new Map<number, Balance>();
  const byMember = new Map<string, Balance>();
  for (const r of rows) {
    const b = { earned: r.earned, spent: r.spent, balance: r.earned - r.spent };
    if (r.characterId !== null) byCharacter.set(r.characterId, b);
    const m = byMember.get(r.memberId) ?? { ...ZERO };
    byMember.set(r.memberId, { earned: m.earned + b.earned, spent: m.spent + b.spent, balance: m.balance + b.balance });
  }
  return { byCharacter, byMember };
}

/** What a character can spend: its own balance (per character), or its member's total (pooled). */
export function spendable(settings: Partial<Pick<GuildSettings, "dkp">>, balances: Awaited<ReturnType<typeof allBalances>>, memberId: string, characterId: number | null) {
  if ((settings.dkp?.spending ?? "pooled") === "character" && characterId !== null) return balances.byCharacter.get(characterId)?.balance ?? 0;
  return balances.byMember.get(memberId)?.balance ?? 0;
}

/** A member's points: their total and each character's (archived events only). Their transactions are memberTransactions. */
export async function memberDkp(db: Tx, memberId: string) {
  const balances = await allBalances(db);
  const chars = await db.select({ id: characters.id, name: characters.name }).from(characters).where(eq(characters.memberId, memberId)).orderBy(asc(characters.name));
  return {
    total: balances.byMember.get(memberId) ?? { ...ZERO },
    characters: chars.map((c) => ({ ...c, ...(balances.byCharacter.get(c.id) ?? ZERO) })),
  };
}

/**
 * An event's points for its page: what it pays, totals per character, and
 * hand awards. Until the event is archived nothing counts yet: totals show the
 * automatic awards as they stand now (pending), plus hand awards and items.
 */
export async function eventDkp(db: Tx, ev: EventRow) {
  const snap = snapshotOf(ev) ?? (ev.status === "scheduled" || ev.status === "live" || ev.status === "closed" ? await currentValues(db, ev.templateId) : null);
  const pending = ev.status !== "archived";
  const rows = await db
    .select({
      memberId: dkpLedger.memberId,
      memberName: members.displayName,
      characterId: dkpLedger.characterId,
      characterName: characters.name,
      total: sql<number>`coalesce(sum(${dkpLedger.amount}) filter (where not ${isSpend}), 0)::int`,
      spent: sql<number>`coalesce(-sum(${dkpLedger.amount}) filter (where ${isSpend}), 0)::int`,
    })
    .from(dkpLedger)
    .innerJoin(members, eq(members.discordId, dkpLedger.memberId))
    .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
    // Before archiving, automatic awards come from the preview, not the ledger.
    // An event that started before DKP did has no totals: nothing of it counts.
    .where(and(eq(dkpLedger.eventId, ev.id), ev.beforeDkpStart ? sql`false` : undefined, pending ? sql`not (${autoRows(ev.id)})` : undefined))
    .groupBy(dkpLedger.memberId, members.displayName, dkpLedger.characterId, characters.name);
  const byKey = new Map(rows.map((r) => [`${r.memberId}|${r.characterId ?? "-"}`, { ...r }]));
  if (pending && snap && (ev.status === "live" || ev.status === "closed")) {
    const awards = await computeAwards(db, ev, snap);
    const missing = awards.filter((a) => !byKey.has(`${a.memberId}|${a.characterId ?? "-"}`));
    const memberIds = [...new Set(missing.map((a) => a.memberId))];
    const charIds = [...new Set(missing.map((a) => a.characterId).filter((c): c is number => c !== null))];
    const mNames = new Map(memberIds.length ? (await db.select({ id: members.discordId, name: members.displayName }).from(members).where(inArray(members.discordId, memberIds))).map((m) => [m.id, m.name]) : []);
    const cNames = new Map(charIds.length ? (await db.select({ id: characters.id, name: characters.name }).from(characters).where(inArray(characters.id, charIds))).map((c) => [c.id, c.name]) : []);
    for (const a of awards) {
      const k = `${a.memberId}|${a.characterId ?? "-"}`;
      const t = byKey.get(k);
      if (t) t.total += a.amount;
      else byKey.set(k, { memberId: a.memberId, memberName: mNames.get(a.memberId) ?? a.memberId, characterId: a.characterId, characterName: a.characterId !== null ? (cNames.get(a.characterId) ?? null) : null, total: a.amount, spent: 0 });
    }
  }
  const totals = [...byKey.values()]
    .filter((t) => t.total || t.spent)
    .sort((x, y) => (x.characterName ?? x.memberName).toLowerCase().localeCompare((y.characterName ?? y.memberName).toLowerCase()));
  const manual = await db
    .select({
      id: dkpLedger.id,
      amount: dkpLedger.amount,
      label: dkpLedger.label,
      note: dkpLedger.note,
      memberName: members.displayName,
      characterName: characters.name,
      createdAt: dkpLedger.createdAt,
      /** The officer who gave it. */
      byName: sql<string | null>`(select g.display_name from members g where g.guild_id = ${dkpLedger.guildId} and g.discord_id = ${dkpLedger.createdBy})`,
      reversed: sql<boolean>`exists (select 1 from ${dkpLedger} r where r.reverses_id = ${dkpLedger.id})`,
    })
    .from(dkpLedger)
    .innerJoin(members, eq(members.discordId, dkpLedger.memberId))
    .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
    // Awards made on this event's page: the old kind tied to the event, and adjustments made from it.
    .where(and(or(eq(dkpLedger.eventId, ev.id), eq(dkpLedger.forEventId, ev.id)), eq(dkpLedger.reason, "manual")))
    .orderBy(desc(dkpLedger.createdAt), desc(dkpLedger.id));
  return { snapshot: snap, locked: !!snapshotOf(ev), pending, totals, manual };
}

// ---------------------------------------------------------------------------
// Adjustments (/dkp adjust) and activity (/who, member pages)
// ---------------------------------------------------------------------------

/** The character a name means: a character on the roster, else a member (their highest-level character). */
export async function resolveCharacterOrMember(db: Tx, raw: string): Promise<{ memberId: string; characterId: number | null; characterName: string | null; memberName: string }> {
  const name = raw.trim().replace(/^@/, "");
  if (!name) throw new UserError("Name a character or member.");
  const [c] = await db
    .select({ id: characters.id, name: characters.name, memberId: characters.memberId, memberName: members.displayName })
    .from(characters)
    .innerJoin(members, eq(members.discordId, characters.memberId))
    .where(sql`lower(${characters.name}) = ${name.toLowerCase()}`)
    .limit(1);
  if (c) return { memberId: c.memberId, characterId: c.id, characterName: c.name, memberName: c.memberName };
  const found = await db
    .select({ id: members.discordId, name: members.displayName })
    .from(members)
    .where(or(sql`lower(${members.displayName}) = ${name.toLowerCase()}`, sql`lower(${members.username}) = ${name.toLowerCase()}`, eq(members.discordId, name)));
  if (found.length > 1) throw new UserError(`More than one member is called ${name}. Use a character name.`);
  const m = found[0];
  if (!m) throw new UserError(`There's no character or member called ${name} on the roster.`);
  const [lead] = await db
    .select({ id: characters.id, name: characters.name })
    .from(characters)
    .where(eq(characters.memberId, m.id))
    .orderBy(sql`${characters.level} desc nulls last`, asc(sql`lower(${characters.name})`))
    .limit(1);
  return { memberId: m.id, characterId: lead?.id ?? null, characterName: lead?.name ?? null, memberName: m.name };
}

/**
 * /dkp adjust: an officer adds or takes away points from a character (or a
 * member's highest-level character), with a reason. Not tied to an event.
 */
export async function adjustDkp(db: Tx, actor: Actor, guild: GuildLike, name: string, amount: number, justification: string, forEventId: number | null = null) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canEditDkpValues(guild, actor.access)) throw new PermissionError("Only officers and up can adjust points.");
  const n = cleanAmount(amount, "The adjustment", { allowNegative: true })!;
  if (!n) throw new UserError("The adjustment can't be 0.");
  const why = justification.replace(/\s+/g, " ").trim().slice(0, 200);
  if (!why) throw new UserError("Give a reason for the adjustment.");
  const who = await resolveCharacterOrMember(db, name);
  const [row] = await db
    .insert(dkpLedger)
    .values({ memberId: who.memberId, characterId: who.characterId, amount: n, reason: "manual", label: "Adjustment", note: why, forEventId, createdBy: actor.discordId })
    .returning();
  const target = who.characterName ? `${who.characterName} (${who.memberName})` : who.memberName;
  await recordAudit(db, actor, {
    type: "dkp",
    action: "dkp.adjust",
    summary: `${actor.name} adjusted ${target} by ${n > 0 ? `+${n}` : n}: ${why}`,
    entityType: "member",
    entityId: who.memberId,
    after: { ledgerId: row!.id, amount: n, characterId: who.characterId, justification: why },
  });
  const balances = await allBalances(db);
  return { ...who, amount: n, justification: why, balance: spendable(guild.settings, balances, who.memberId, who.characterId) };
}

/**
 * The event page's Award individuals: one /dkp adjust for each person picked,
 * to the character they attended with. The justification is the event's
 * channel name and the reason typed. Like the command, it counts right away.
 */
export async function adjustForEvent(db: Tx, actor: Actor, guild: GuildLike & { timezone: string }, eventId: number, memberIds: string[], amount: number, justification: string) {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId));
  if (!ev || ev.status === "cancelled") throw new UserError("Event not found.");
  requireDkpEvent(ev, "awards");
  const who = [...new Set(memberIds)];
  if (!who.length) throw new UserError("Pick who gets it.");
  const why = `${channelName(ev, guild.timezone)}: ${cleanJustification(justification, "the award")}`;
  return db.transaction(async (tx) => {
    const chars = await attendingCharacters(tx, eventId, who);
    for (const id of who) await adjustDkp(tx, actor, guild, chars.get(id)?.name ?? id, amount, why, eventId);
    return { count: who.length, amount, justification: why };
  });
}

export const ATTENDANCE_DAYS = 30;

/** Events that count toward attendance: held ones that award DKP, leaving out test events. Events that don't award DKP never count, in the attended number or the total (Dustin, 2026-12-23). */
const isHeld = () => and(inArray(events.status, ["live", "closed", "archived"]), eq(events.testMode, false), eq(events.awardsDkp, true));
const attendanceSince = (now: Date) => new Date(now.getTime() - ATTENDANCE_DAYS * 86_400_000);
const attendancePercent = (attended: number, total: number) => (total ? Math.round((attended / total) * 100) : null);

/**
 * Everyone's share of the guild's events in the last 30 days, by the same
 * rules as memberActivity. Members missing from `byMember` attended none.
 */
export async function allAttendance(db: Tx, now = new Date()) {
  const recent = and(isHeld(), gte(events.startAt, attendanceSince(now)), lte(events.startAt, now));
  const [{ total } = { total: 0 }] = await db.select({ total: sql<number>`count(*)::int` }).from(events).where(recent);
  const rows = await db
    .select({ memberId: tickAttendance.memberId, attended: sql<number>`count(distinct ${events.id})::int` })
    .from(tickAttendance)
    .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
    .innerJoin(events, eq(events.id, eventTicks.eventId))
    .where(recent)
    .groupBy(tickAttendance.memberId);
  const byMember = new Map(rows.map((r) => [r.memberId, { attended: r.attended, percent: attendancePercent(r.attended, total) }]));
  return { days: ATTENDANCE_DAYS, total, byMember };
}

/**
 * A member's recent activity: share of the guild's events in the last 30 days
 * they were on attendance for (any checkpoint or kill), their 5 most recent
 * events, and their 5 most recent items won. Test events don't count.
 */
export async function memberActivity(db: Tx, memberId: string, now = new Date(), recent = 5) {
  const since = attendanceSince(now);
  const held = isHeld();
  const attendedSql = sql<boolean>`exists (select 1 from ${tickAttendance} ta join ${eventTicks} t on t.id = ta.tick_id where t.event_id = ${events.id} and ta.member_id = ${memberId})`;
  const [{ total, attended } = { total: 0, attended: 0 }] = await db
    .select({ total: sql<number>`count(*)::int`, attended: sql<number>`count(*) filter (where ${attendedSql})::int` })
    .from(events)
    .where(and(held, gte(events.startAt, since), lte(events.startAt, now)));
  const recentEvents = await db
    .select({ id: events.id, title: events.title, startAt: events.startAt, typeName: eventTemplates.name })
    .from(events)
    .leftJoin(eventTemplates, eq(eventTemplates.id, events.templateId))
    .where(and(held, attendedSql))
    .orderBy(desc(events.startAt))
    .limit(recent);
  const recentLoot = await db
    .select({ id: eventLoot.id, name: eventLoot.name, url: eventLoot.url, itemId: eventLoot.itemId, characterName: eventLoot.characterName, cost: eventLoot.cost, createdAt: eventLoot.createdAt, eventTitle: events.title })
    .from(eventLoot)
    .innerJoin(events, eq(events.id, eventLoot.eventId))
    .where(and(eq(eventLoot.memberId, memberId), eq(events.testMode, false)))
    .orderBy(desc(eventLoot.createdAt), desc(eventLoot.id))
    .limit(recent);
  return { days: ATTENDANCE_DAYS, total, attended, percent: attendancePercent(attended, total), recentEvents, recentLoot };
}
