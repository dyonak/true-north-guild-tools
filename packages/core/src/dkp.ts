/**
 * Points (DKP): payout types, the values each event type and raid mob pays,
 * the awards events make, item costs, and balances.
 *
 * How an event pays out:
 * - When it starts, the event takes a snapshot of its event type's payouts and
 *   amounts (and every raid mob's own amounts for that type), so later edits
 *   to the values only affect events that start afterwards.
 * - Awards are worked out from the event's checkpoints and kills each time
 *   something changes (events.payout_dirty_at, cleared by settleEvent). The
 *   ledger is append-only, so a change in attendance writes the difference as
 *   new rows; running it again with nothing changed writes nothing.
 * - Points always go to the attending character: the one the member signed up
 *   with, else their highest-level character.
 */
import { and, asc, desc, eq, inArray, isNull, isNotNull, lte, or, sql } from "drizzle-orm";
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
  type PayoutRecipients,
  type PayoutTrigger,
  type Tx,
} from "@tn/db";
import type { Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { isUniqueViolation, PermissionError, UserError } from "./errors";
import { canEditEvent, checkpointLabel, KILL_IDX_BASE, type EventRow } from "./events";
import { featureEnabled } from "./guild-settings";
import { isSpend, refundPurchases, reverseNet } from "./ledger";

export { PAYOUT_TRIGGERS, PAYOUT_RECIPIENTS };
export type { PayoutTrigger, PayoutRecipients };

type GuildLike = { settings: Pick<GuildSettings, "features"> & Partial<Pick<GuildSettings, "dkp">> };

export type PayoutType = typeof payoutTypes.$inferSelect;

export const TRIGGER_LABEL: Record<PayoutTrigger, string> = {
  kill: "Kill",
  no_kill: "No kill (at close)",
  on_time: "On time check",
  hourly: "Each hourly check",
  manual: "Manual (officer awards it)",
};

export const RECIPIENTS_LABEL: Record<PayoutRecipients, string> = {
  voice: "In voice at that moment",
  attendees: "Everyone who attended",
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

const STARTERS_KEY = "dkp.starterPayouts";

/** The first time anyone opens the values page: Kill, No kill, On time and Hourly, at 0, ready to fill in. */
export async function ensureStarterPayoutTypes(db: Tx) {
  const [marker] = await db.select().from(settings).where(eq(settings.key, STARTERS_KEY));
  if (marker) return;
  const [any] = await db.select({ id: payoutTypes.id }).from(payoutTypes).limit(1);
  if (!any) {
    await db
      .insert(payoutTypes)
      .values([
        { name: "Kill", trigger: "kill" as const, recipients: "voice" as const, sortOrder: 1 },
        { name: "No kill", trigger: "no_kill" as const, recipients: "voice" as const, sortOrder: 2 },
        { name: "On time", trigger: "on_time" as const, recipients: "voice" as const, sortOrder: 3 },
        { name: "Hourly", trigger: "hourly" as const, recipients: "voice" as const, sortOrder: 4 },
      ])
      .onConflictDoNothing();
  }
  await db.insert(settings).values({ key: STARTERS_KEY, value: true }).onConflictDoNothing();
}

export async function listPayoutTypes(db: Tx, { includeInactive = false } = {}): Promise<PayoutType[]> {
  return db
    .select()
    .from(payoutTypes)
    .where(includeInactive ? undefined : eq(payoutTypes.active, true))
    .orderBy(asc(payoutTypes.sortOrder), asc(payoutTypes.id));
}

export interface PayoutTypeInput {
  name: string;
  trigger: string;
  recipients: string;
  defaultAmount: number | null;
}

function cleanPayoutInput(input: PayoutTypeInput) {
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name) throw new UserError("Give the payout a name.");
  if (name.length > 40) throw new UserError("Keep the name to 40 characters.");
  if (!(PAYOUT_TRIGGERS as readonly string[]).includes(input.trigger)) throw new UserError("Pick when it pays.");
  if (!(PAYOUT_RECIPIENTS as readonly string[]).includes(input.recipients)) throw new UserError("Pick who gets paid.");
  return {
    name,
    trigger: input.trigger as PayoutTrigger,
    recipients: input.recipients as PayoutRecipients,
    defaultAmount: cleanAmount(input.defaultAmount ?? 0, "The default amount")!,
  };
}

/** Adds (id null) or changes a payout type. */
export async function savePayoutType(db: Tx, actor: Actor, guild: GuildLike, id: number | null, input: PayoutTypeInput) {
  requireValuesEditor(guild, actor);
  const clean = cleanPayoutInput(input);
  try {
    if (id === null) {
      const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`coalesce(max(${payoutTypes.sortOrder}), 0)::int` }).from(payoutTypes);
      const [row] = await db.insert(payoutTypes).values({ ...clean, sortOrder: n + 1 }).returning();
      await recordAudit(db, actor, { type: "dkp", action: "payout_type.added", summary: `${actor.name} added the payout ${clean.name} (${TRIGGER_LABEL[clean.trigger]}, ${clean.defaultAmount} by default)`, entityType: "payout_type", entityId: row!.id, after: clean });
      return row!;
    }
    const [before] = await db.select().from(payoutTypes).where(eq(payoutTypes.id, id));
    if (!before) throw new UserError("That payout no longer exists.");
    const [row] = await db.update(payoutTypes).set({ ...clean, updatedAt: new Date() }).where(eq(payoutTypes.id, id)).returning();
    const changed = (Object.keys(clean) as (keyof typeof clean)[]).filter((k) => clean[k] !== before[k]);
    if (changed.length) {
      await recordAudit(db, actor, {
        type: "dkp",
        action: "payout_type.changed",
        summary: `${actor.name} changed the payout ${clean.name}: ${changed.map((k) => `${k} ${String(before[k])} → ${String(clean[k])}`).join(", ")}`,
        entityType: "payout_type",
        entityId: id,
        before: Object.fromEntries(changed.map((k) => [k, before[k]])),
        after: Object.fromEntries(changed.map((k) => [k, clean[k]])),
      });
    }
    return row!;
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There's already a payout called ${clean.name}.`);
    throw err;
  }
}

/** Retires or restores a payout type. Retired ones stop paying at events that start afterwards; past awards stay. */
export async function setPayoutTypeActive(db: Tx, actor: Actor, guild: GuildLike, id: number, active: boolean) {
  requireValuesEditor(guild, actor);
  const [row] = await db.update(payoutTypes).set({ active, updatedAt: new Date() }).where(eq(payoutTypes.id, id)).returning();
  if (!row) throw new UserError("That payout no longer exists.");
  await recordAudit(db, actor, { type: "dkp", action: active ? "payout_type.restored" : "payout_type.retired", summary: `${actor.name} ${active ? "restored" : "retired"} the payout ${row.name}`, entityType: "payout_type", entityId: id });
  return row;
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
    const changes: string[] = [];
    for (const [pid, amount] of clean) {
      const name = known.get(pid)!.name;
      const show = (a: number | null) => (a === null ? `default (${known.get(pid)!.defaultAmount})` : String(a));
      if (!had.has(pid)) changes.push(`added ${name} at ${show(amount)}`);
      else if (had.get(pid) !== amount) changes.push(`${name} ${show(had.get(pid)!)} → ${show(amount)}`);
      else continue;
      await tx
        .insert(eventTypePayouts)
        .values({ eventTypeId, payoutTypeId: pid, amount })
        .onConflictDoUpdate({ target: [eventTypePayouts.eventTypeId, eventTypePayouts.payoutTypeId], set: { amount, updatedAt: new Date() } });
    }
    for (const pid of removed) changes.push(`removed ${known.get(pid)?.name ?? `payout ${pid}`}`);
    if (changes.length) {
      await recordAudit(tx, actor, {
        type: "dkp",
        action: "event_type_payouts.changed",
        summary: `${actor.name} changed ${type.name} payouts: ${changes.join(", ")}`,
        entityType: "event_type",
        entityId: eventTypeId,
        before: Object.fromEntries(before.map((b) => [known.get(b.payoutTypeId)?.name ?? b.payoutTypeId, b.amount])),
        after: Object.fromEntries([...clean].map(([pid, a]) => [known.get(pid)!.name, a])),
      });
    }
    return { changed: changes.length };
  });
}

/**
 * Sets a raid mob's own amounts: one entry per event type and payout that
 * applies to it (null or left out = use the event type's default).
 */
export async function saveMobPayoutValues(db: Tx, actor: Actor, guild: GuildLike, mobId: number, entries: { eventTypeId: number; payoutTypeId: number; amount: number | null }[]) {
  requireValuesEditor(guild, actor);
  const [mob] = await db.select().from(mobs).where(eq(mobs.id, mobId));
  if (!mob) throw new UserError("That mob no longer exists.");
  if (mob.kind !== "raid") throw new UserError("Only raid mobs have their own values.");
  const applicable = new Set((await listEventTypePayouts(db)).map((a) => `${a.eventTypeId}:${a.payoutTypeId}`));
  const typeNames = new Map((await db.select({ id: eventTemplates.id, name: eventTemplates.name }).from(eventTemplates)).map((t) => [t.id, t.name]));
  const payoutNames = new Map((await listPayoutTypes(db, { includeInactive: true })).map((p) => [p.id, p.name]));
  const wanted = new Map<string, { eventTypeId: number; payoutTypeId: number; amount: number }>();
  for (const e of entries) {
    const key = `${e.eventTypeId}:${e.payoutTypeId}`;
    if (!applicable.has(key)) continue; // no longer applies to that event type
    const amount = cleanAmount(e.amount, `${typeNames.get(e.eventTypeId) ?? "Event"} ${payoutNames.get(e.payoutTypeId) ?? "payout"}`, { allowNull: true });
    if (amount !== null) wanted.set(key, { eventTypeId: e.eventTypeId, payoutTypeId: e.payoutTypeId, amount });
  }
  return db.transaction(async (tx) => {
    const before = await tx.select().from(mobPayoutValues).where(eq(mobPayoutValues.mobId, mobId));
    const had = new Map(before.map((b) => [`${b.eventTypeId}:${b.payoutTypeId}`, b.amount]));
    const name = (key: string) => {
      const [t, p] = key.split(":").map(Number);
      return `${typeNames.get(t!) ?? "?"} ${payoutNames.get(p!) ?? "?"}`;
    };
    const changes: string[] = [];
    for (const [key, amount] of had) {
      if (!wanted.has(key)) {
        const [t, p] = key.split(":").map(Number);
        await tx.delete(mobPayoutValues).where(and(eq(mobPayoutValues.mobId, mobId), eq(mobPayoutValues.eventTypeId, t!), eq(mobPayoutValues.payoutTypeId, p!)));
        changes.push(`${name(key)} ${amount} → default`);
      }
    }
    for (const [key, w] of wanted) {
      if (had.get(key) === w.amount) continue;
      changes.push(`${name(key)} ${had.has(key) ? had.get(key) : "default"} → ${w.amount}`);
      await tx
        .insert(mobPayoutValues)
        .values({ mobId, ...w })
        .onConflictDoUpdate({ target: [mobPayoutValues.mobId, mobPayoutValues.eventTypeId, mobPayoutValues.payoutTypeId], set: { amount: w.amount, updatedAt: new Date() } });
    }
    if (changes.length) {
      await recordAudit(tx, actor, {
        type: "dkp",
        action: "mob_payouts.changed",
        summary: `${actor.name} changed ${mob.name}'s values: ${changes.join(", ")}`,
        entityType: "mob",
        entityId: mobId,
        before: Object.fromEntries([...had].map(([k, v]) => [name(k), v])),
        after: Object.fromEntries([...wanted].map(([k, v]) => [name(k), v.amount])),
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
  /** The event type's default (or the payout's own default). */
  amount: number;
}

export interface PayoutSnapshot {
  at: string;
  typeId: number | null;
  payouts: SnapshotPayout[];
  /** mob id → payout id → amount, for raid mobs with their own values under this event type. */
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
  snap.payouts = rows.map((r) => ({ id: r.p.id, name: r.p.name, trigger: r.p.trigger, recipients: r.p.recipients, amount: r.amount ?? r.p.defaultAmount }));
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

/** A kill recorded by the bot from /tod or the first item, without the editor check. */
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
    await reverseNet(tx, and(eq(dkpLedger.eventId, ev!.id), eq(dkpLedger.tickId, tickId), inArray(dkpLedger.reason, ["payout", "reversal"]), isNull(dkpLedger.reversesId))!, { note: "Kill removed", createdBy: actor.discordId });
    await tx.delete(eventTicks).where(eq(eventTicks.id, tickId));
    await tx.update(events).set({ panelDirtyAt: new Date(), payoutDirtyAt: new Date() }).where(eq(events.id, ev!.id));
    await recordAudit(tx, actor, { type: "event", action: "event.kill_removed", summary: `${actor.name} removed ${checkpointLabel(tick)} from ${ev!.title}`, entityType: "event", entityId: ev!.id, before: { tickId, mobId: tick.mobId } });
    return { event: ev! };
  });
}

/** Kills waiting for the bot to read who is in voice. */
export async function pendingKills(db: Tx, eventId: number) {
  return db
    .select()
    .from(eventTicks)
    .where(and(eq(eventTicks.eventId, eventId), eq(eventTicks.kind, "kill"), eq(eventTicks.voicePending, true)))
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

/** Rows settleEvent compares against: automatic awards and their corrections, not hand awards or items. */
function autoRows(eventId: number) {
  return and(eq(dkpLedger.eventId, eventId), inArray(dkpLedger.reason, ["payout", "reversal"]), isNull(dkpLedger.reversesId), isNull(dkpLedger.lootId))!;
}

interface Award {
  payoutTypeId: number | null;
  tickId: number | null;
  memberId: string;
  characterId: number | null;
  amount: number;
  label: string;
}

/**
 * Brings an event's automatic awards in line with its checkpoints, kills and
 * bonus. Safe to run any number of times: it writes only the difference.
 * Does nothing (but clears the flag) while the feature is off.
 */
export async function settleEvent(db: Tx, guild: GuildLike, eventId: number, seenAt = new Date()) {
  return db.transaction(async (tx) => {
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev) return null;
    const clear = () => tx.update(events).set({ payoutDirtyAt: null }).where(and(eq(events.id, eventId), lte(events.payoutDirtyAt, seenAt)));
    if ((guild.settings.features.dkp ?? "off") === "off" || (ev.status !== "live" && ev.status !== "closed")) {
      await clear();
      return null;
    }
    let snap = snapshotOf(ev);
    if (!snap) {
      snap = await currentValues(tx, ev.templateId);
      await tx.update(events).set({ payoutRule: snap }).where(eq(events.id, eventId));
    }
    const ticks = await tx.select().from(eventTicks).where(eq(eventTicks.eventId, eventId)).orderBy(asc(eventTicks.idx));
    const att = ticks.length
      ? await tx
          .select({ tickId: tickAttendance.tickId, memberId: tickAttendance.memberId })
          .from(tickAttendance)
          .where(inArray(tickAttendance.tickId, ticks.map((t) => t.id)))
      : [];
    const byTick = new Map<number, string[]>();
    for (const a of att) byTick.set(a.tickId, [...(byTick.get(a.tickId) ?? []), a.memberId]);
    const everyone = [...new Set(att.map((a) => a.memberId))];
    const chars = await attendingCharacters(tx, eventId, everyone);
    const killMobIds = [...new Set(ticks.filter((t) => t.kind === "kill" && t.mobId).map((t) => t.mobId!))];
    const mobNames = new Map(killMobIds.length ? (await tx.select({ id: mobs.id, name: mobs.name }).from(mobs).where(inArray(mobs.id, killMobIds))).map((m) => [m.id, m.name]) : []);
    const factor = ev.bonusKind === "multiplier" && ev.bonusValue && ev.bonusValue > 0 ? ev.bonusValue : 1;
    const want: Award[] = [];
    const pay = (payoutTypeId: number | null, tickId: number | null, who: string[], amount: number, label: string) => {
      if (!amount) return;
      for (const memberId of who) want.push({ payoutTypeId, tickId, memberId, characterId: chars.get(memberId)?.id ?? null, amount, label });
    };
    const timed = ticks.filter((t) => t.kind !== "kill");
    const kills = ticks.filter((t) => t.kind === "kill" && !t.voicePending);
    for (const p of snap.payouts) {
      const scaled = (mobId: number | null | undefined) => Math.round(amountFor(snap!, p, mobId) * factor);
      const who = (tickId: number | null) => (p.recipients === "attendees" || tickId === null ? everyone : (byTick.get(tickId) ?? []));
      if (p.trigger === "on_time") {
        const t = timed.find((x) => x.idx === 0);
        if (t) pay(p.id, t.id, who(t.id), scaled(ev.mobId), p.name);
      } else if (p.trigger === "hourly") {
        for (const t of timed.filter((x) => x.idx >= 1)) pay(p.id, t.id, who(t.id), scaled(ev.mobId), `${p.name}: ${checkpointLabel({ idx: t.idx })}`);
      } else if (p.trigger === "kill") {
        for (const t of kills) pay(p.id, t.id, who(t.id), scaled(t.mobId), t.mobId && mobNames.get(t.mobId) ? `${p.name}: ${mobNames.get(t.mobId)}` : `${p.name} (${checkpointLabel({ idx: t.idx })})`);
      } else if (p.trigger === "no_kill" && ev.status === "closed" && !ticks.some((t) => t.kind === "kill")) {
        // Whoever was on the last checkpoint (or everyone who attended).
        const last = timed[timed.length - 1];
        pay(p.id, null, p.recipients === "attendees" || !last ? everyone : (byTick.get(last.id) ?? []), scaled(ev.mobId), p.name);
      }
    }
    if (ev.bonusKind === "flat" && ev.bonusValue && ev.bonusValue > 0) pay(null, null, everyone, Math.round(ev.bonusValue), "Event bonus");

    // Compare with what's already in the ledger, per payout, checkpoint and member.
    const key = (a: { payoutTypeId: number | null; tickId: number | null; memberId: string }) => `${a.payoutTypeId ?? "bonus"}|${a.tickId ?? "-"}|${a.memberId}`;
    const wantBy = new Map<string, Award>();
    for (const a of want) {
      const k = key(a);
      const prev = wantBy.get(k);
      wantBy.set(k, prev ? { ...prev, amount: prev.amount + a.amount } : a);
    }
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
      const k = key(h);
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
      await tx.insert(dkpLedger).values(writes);
      const plus = writes.filter((r) => r.amount > 0);
      const minus = writes.filter((r) => r.amount < 0);
      const sum = (rs: typeof writes) => rs.reduce((n, r) => n + r.amount, 0);
      const parts = [plus.length ? `${sum(plus)} awarded in ${plus.length} ${plus.length === 1 ? "entry" : "entries"}` : "", minus.length ? `${-sum(minus)} taken back in ${minus.length}` : ""].filter(Boolean);
      await recordAudit(tx, SYSTEM_ACTOR, {
        type: "dkp",
        action: "dkp.payout",
        summary: `${ev.title}: ${parts.join(", ")}`,
        entityType: "event",
        entityId: eventId,
        after: { rows: writes.map((w) => ({ memberId: w.memberId, characterId: w.characterId, amount: w.amount, label: w.label })) },
      });
    }
    await clear();
    return { written: writes.length };
  });
}

/** Events whose awards need working out (the bot runs settleEvent for each). */
export async function eventsNeedingPayout(db: Tx) {
  return db.select({ id: events.id }).from(events).where(and(isNotNull(events.payoutDirtyAt), inArray(events.status, ["live", "closed"])));
}

// ---------------------------------------------------------------------------
// Event bonus and hand awards
// ---------------------------------------------------------------------------

function requireEventDkpEditor(guild: GuildLike, actor: Actor, ev: EventRow) {
  if (!dkpVisible(guild, actor.access)) throw new PermissionError("This isn't turned on for you yet.");
  if (!canEditEvent(actor.access, actor.discordId, ev)) throw new PermissionError("Only officers or the event's creator can do that.");
  if (ev.status === "cancelled") throw new UserError("That event was deleted.");
}

/** Sets or clears the event bonus: flat (an extra award to everyone who attended) or multiplier (every automatic award times this). */
export async function setEventBonus(db: Tx, actor: Actor, guild: GuildLike, eventId: number, kind: "flat" | "multiplier" | null, value: number | null) {
  const [ev] = await db.select().from(events).where(eq(events.id, eventId));
  if (!ev) throw new UserError("Event not found.");
  requireEventDkpEditor(guild, actor, ev);
  if (ev.status === "archived") throw new UserError("That event is archived; its awards are final.");
  if (kind === "flat") cleanAmount(value, "The flat bonus");
  if (kind === "multiplier" && (!value || value <= 0 || value > 10)) throw new UserError("The multiplier must be more than 0 and at most 10, such as 1.5.");
  const v = kind ? value : null;
  await db.update(events).set({ bonusKind: kind, bonusValue: v, payoutDirtyAt: new Date(), updatedAt: new Date() }).where(eq(events.id, eventId));
  const show = (k: string | null, n: number | null) => (!k ? "none" : k === "flat" ? `+${n}` : `×${n}`);
  await recordAudit(db, actor, {
    type: "dkp",
    action: "event.bonus",
    summary: `${actor.name} set the bonus for ${ev.title}: ${show(ev.bonusKind, ev.bonusValue)} → ${show(kind, v)}`,
    entityType: "event",
    entityId: eventId,
    before: { kind: ev.bonusKind, value: ev.bonusValue },
    after: { kind, value: v },
  });
}

/**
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
  const amount = cleanAmount(input.amount ?? (snapPayout ? amountFor(snap!, snapPayout, ev.mobId) : payout?.defaultAmount ?? null), "The award", { allowNegative: true })!;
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
  await recordAudit(db, actor, {
    type: "dkp",
    action: "dkp.manual",
    summary: `${actor.name} gave ${amount} (${label}) to ${who.length} ${who.length === 1 ? "person" : "people"} at ${ev.title}${note ? `: ${note}` : ""}`,
    entityType: "event",
    entityId: eventId,
    after: { amount, label, note, to: rows.map((r) => ({ memberId: r.memberId, characterId: r.characterId })) },
  });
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
  if (n) {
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

/** Every character's and member's balance. Earned = awards net of corrections; spent = item costs net of refunds. */
export async function allBalances(db: Tx) {
  const rows = await db
    .select({
      memberId: dkpLedger.memberId,
      characterId: dkpLedger.characterId,
      earned: sql<number>`coalesce(sum(${dkpLedger.amount}) filter (where not ${isSpend}), 0)::int`,
      spent: sql<number>`coalesce(-sum(${dkpLedger.amount}) filter (where ${isSpend}), 0)::int`,
    })
    .from(dkpLedger)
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

export interface LedgerEntryView {
  id: number;
  amount: number;
  reason: string;
  label: string | null;
  note: string | null;
  characterName: string | null;
  eventId: number | null;
  eventTitle: string | null;
  createdAt: Date;
}

async function entries(db: Tx, where: ReturnType<typeof and>, limit: number): Promise<LedgerEntryView[]> {
  return db
    .select({
      id: dkpLedger.id,
      amount: dkpLedger.amount,
      reason: dkpLedger.reason,
      label: dkpLedger.label,
      note: dkpLedger.note,
      characterName: characters.name,
      eventId: dkpLedger.eventId,
      eventTitle: events.title,
      createdAt: dkpLedger.createdAt,
    })
    .from(dkpLedger)
    .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
    .leftJoin(events, eq(events.id, dkpLedger.eventId))
    .where(where)
    .orderBy(desc(dkpLedger.createdAt), desc(dkpLedger.id))
    .limit(limit);
}

/** A member's points for their page: totals, each character, recent awards and recent item purchases. */
export async function memberDkp(db: Tx, memberId: string, { recent = 20 } = {}) {
  const balances = await allBalances(db);
  const chars = await db.select({ id: characters.id, name: characters.name }).from(characters).where(eq(characters.memberId, memberId)).orderBy(asc(characters.name));
  const [awards, purchases] = await Promise.all([
    entries(db, and(eq(dkpLedger.memberId, memberId), sql`not ${isSpend}`), recent),
    db
      .select({
        id: dkpLedger.id,
        amount: dkpLedger.amount,
        reason: dkpLedger.reason,
        label: dkpLedger.label,
        characterName: characters.name,
        eventId: dkpLedger.eventId,
        eventTitle: events.title,
        itemId: eventLoot.itemId,
        url: eventLoot.url,
        createdAt: dkpLedger.createdAt,
      })
      .from(dkpLedger)
      .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
      .leftJoin(events, eq(events.id, dkpLedger.eventId))
      .leftJoin(eventLoot, eq(eventLoot.id, dkpLedger.lootId))
      .where(and(eq(dkpLedger.memberId, memberId), isSpend))
      .orderBy(desc(dkpLedger.createdAt), desc(dkpLedger.id))
      .limit(recent),
  ]);
  return {
    total: balances.byMember.get(memberId) ?? { ...ZERO },
    characters: chars.map((c) => ({ ...c, ...(balances.byCharacter.get(c.id) ?? ZERO) })),
    awards,
    purchases,
  };
}

/** An event's points for its page: what it pays, totals per character, and hand awards. */
export async function eventDkp(db: Tx, ev: EventRow) {
  const snap = snapshotOf(ev) ?? (ev.status === "scheduled" ? await currentValues(db, ev.templateId) : null);
  const totals = await db
    .select({
      memberId: dkpLedger.memberId,
      memberName: members.displayName,
      characterName: characters.name,
      total: sql<number>`coalesce(sum(${dkpLedger.amount}) filter (where not ${isSpend}), 0)::int`,
      spent: sql<number>`coalesce(-sum(${dkpLedger.amount}) filter (where ${isSpend}), 0)::int`,
    })
    .from(dkpLedger)
    .innerJoin(members, eq(members.discordId, dkpLedger.memberId))
    .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
    .where(eq(dkpLedger.eventId, ev.id))
    .groupBy(dkpLedger.memberId, members.displayName, characters.name)
    .orderBy(asc(sql`lower(coalesce(${characters.name}, ${members.displayName}))`));
  const manual = await db
    .select({
      id: dkpLedger.id,
      amount: dkpLedger.amount,
      label: dkpLedger.label,
      note: dkpLedger.note,
      memberName: members.displayName,
      characterName: characters.name,
      createdAt: dkpLedger.createdAt,
      reversed: sql<boolean>`exists (select 1 from ${dkpLedger} r where r.reverses_id = ${dkpLedger.id})`,
    })
    .from(dkpLedger)
    .innerJoin(members, eq(members.discordId, dkpLedger.memberId))
    .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
    .where(and(eq(dkpLedger.eventId, ev.id), eq(dkpLedger.reason, "manual")))
    .orderBy(desc(dkpLedger.createdAt), desc(dkpLedger.id));
  return { snapshot: snap, locked: !!snapshotOf(ev), totals: totals.filter((t) => t.total || t.spent), manual };
}
