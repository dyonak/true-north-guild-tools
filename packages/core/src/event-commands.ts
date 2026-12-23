import { and, asc, eq, gte, ilike, isNotNull, lt, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { events, eventTemplates, eventTicks, mobs, type Tx } from "@tn/db";
import type { Access } from "./access";
import { recordAudit, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { canEditEvent, requireDkpEvent, finalCheckIdx, listTicks, nextCheck, tickLabel, timedTickCount, type EventRow } from "./events";
import { featureEnabled } from "./guild-settings";
import { canCreateEventType } from "./event-taxonomy";
import { POP_EVENT_TYPE } from "./pop";
import { formatSpan } from "./timers";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** How far ahead /event list looks. */
export const EVENT_LIST_HOURS = 24;

/** Active event types for autocomplete: names starting with the text first. */
export async function suggestEventTypes(db: Tx, text: string, limit = 25) {
  const q = text.trim().replace(/[%_\\]/g, "");
  return db
    .select({ id: eventTemplates.id, name: eventTemplates.name })
    .from(eventTemplates)
    .where(and(eq(eventTemplates.active, true), q ? ilike(eventTemplates.name, `%${q}%`) : undefined))
    .orderBy(sql`case when lower(${eventTemplates.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, eventTemplates.name)
    .limit(limit);
}

/** Officers, the event's creator, and whoever sent the batphone that opened it. */
function canRunEvent(actor: Actor, ev: EventRow) {
  return canEditEvent(actor.access, actor.discordId, ev) || (ev.batphone && !!actor.discordId && ev.createdBy === actor.discordId);
}

/** Refuses anyone who can't pause or end the event, and events that aren't running. */
export function requireRaidControl(actor: Actor, guild: GuildLike, ev: EventRow) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  requireDkpEvent(ev, "attendance to pause or end");
  if (!canRunEvent(actor, ev)) throw new PermissionError("Only officers or the event's creator can pause, resume or end it.");
  if (ev.status === "scheduled") throw new UserError("This event hasn't started yet.");
  if (ev.status !== "live") throw new UserError("This event is already closed.");
  if (ev.endedAt) throw new UserError("This raid was already ended.");
}

/** Single-target raids (what a batphone opens) have no hourly DKP, so they get no final check (Dustin, 2026-12-23). One retyped to an hourly raid does. */
export async function takesFinalCheck(db: Tx, ev: Pick<EventRow, "templateId">) {
  if (!ev.templateId) return true;
  const [type] = await db.select({ name: eventTemplates.name }).from(eventTemplates).where(eq(eventTemplates.id, ev.templateId));
  return type?.name.toLowerCase() !== POP_EVENT_TYPE.toLowerCase();
}

/**
 * Pauses, resumes or ends a running event's hourly checks. While paused its
 * clock stands still: pause 21 minutes in, resume any time later, and the next
 * check comes 39 minutes after that. Ending stops the checks for good, after
 * one final hourly check if the last one was over 30 minutes ago (not on single-target raids); items and
 * attendance fixes stay open until the event closes as usual.
 */
export async function controlRaid(db: Tx, actor: Actor, guild: GuildLike, eventId: number, op: "pause" | "resume" | "end", now = new Date()) {
  return db.transaction(async (tx) => {
    // Locked, so two people pressing at once can't count a pause twice.
    const [ev] = await tx.select().from(events).where(eq(events.id, eventId)).for("update");
    if (!ev) throw new UserError("That event no longer exists.");
    requireRaidControl(actor, guild, ev);
    const tickCount = timedTickCount(await listTicks(tx, eventId), ev);
    if (op === "pause" && ev.checksPausedAt) throw new UserError("This raid is already paused.");
    if (op === "pause" && !nextCheck(ev, tickCount, now)) throw new UserError("All of this raid's hourly checks are already taken.");
    if (op === "resume" && !ev.checksPausedAt) throw new UserError("This raid isn't paused.");
    const finalIdx = op === "end" && (await takesFinalCheck(tx, ev)) ? finalCheckIdx(ev, tickCount, now) : null;
    const pausedFor = ev.checksPausedAt ? Math.max(0, now.getTime() - ev.checksPausedAt.getTime()) : 0;
    const [row] = await tx
      .update(events)
      .set({
        checksPausedAt: op === "pause" ? now : null,
        checksPausedMs: ev.checksPausedMs + pausedFor,
        ...(op === "end" ? { endedAt: now } : {}),
        panelDirtyAt: now,
        lastActivityAt: now,
        updatedAt: now,
      })
      .where(eq(events.id, eventId))
      .returning();
    // Saved with the end itself, so it can't be lost; the bot reads voice for it right after, like a kill.
    const [finalTick] = finalIdx === null ? [] : await tx.insert(eventTicks).values({ eventId, idx: finalIdx, takenAt: now, voicePending: true }).onConflictDoNothing().returning();
    const final = finalTick ? { idx: finalTick.idx, label: tickLabel(finalTick.idx) } : null;
    const word = { pause: "paused", resume: "resumed", end: "ended" }[op];
    await recordAudit(tx, actor, {
      type: "event",
      action: `event.${word}`,
      summary: `${actor.name} ${word} ${ev.title}${pausedFor ? ` after a ${formatSpan(pausedFor)} pause` : ""}${op === "end" ? `; ${final ? `${final.label} is the final attendance` : "no more hourly attendance"}` : ""}`,
      entityType: "event",
      entityId: eventId,
    });
    return { event: row!, next: nextCheck(row!, tickCount, now), pausedFor, final };
  });
}

/**
 * /event type: changes the type of the event whose channel or thread this is.
 * Officers and the event's creator; whoever sent a batphone can retype the
 * raid it opened (a Single Raid Event that turns into an hourly one).
 */
export async function changeEventType(db: Tx, actor: Actor, guild: GuildLike, ev: EventRow, typeName: string) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  if (!canRunEvent(actor, ev)) throw new PermissionError("Only officers or the event's creator can change its type.");
  if (ev.status !== "scheduled" && ev.status !== "live") throw new UserError("Only events that haven't closed can change type.");
  const [type] = await db
    .select()
    .from(eventTemplates)
    .where(and(eq(eventTemplates.active, true), sql`lower(${eventTemplates.name}) = ${typeName.trim().toLowerCase()}`))
    .limit(1);
  if (!type) throw new UserError(`There's no event type called ${typeName.trim()}. Officers add event types in Admin > Taxonomy.`);
  if (type.id === ev.templateId) throw new UserError(`It's already a ${type.name}.`);
  // Fixed when the event is made: its channel name, voice attendance and Discord event hang on it.
  if (type.awardsDkp !== ev.awardsDkp) throw new UserError(ev.awardsDkp ? `${type.name} events don't award DKP, and this event does. Pick a type that awards DKP.` : `${type.name} events award DKP, and this event doesn't. Pick a type that doesn't award DKP.`);
  if (!ev.awardsDkp && !canCreateEventType(actor.access, type)) throw new PermissionError(`Your role can't create ${type.name} events.`);
  if (type.requiresMob && !ev.mobId) throw new UserError(`${type.name} events need a mob, and this one has none. Set the mob on the web first.`);
  if (!type.requiresMob && !type.mobSpecific && ev.mobId) throw new UserError(`${type.name} events don't have a mob, and this one does. Clear the mob on the web first.`);
  const [before] = ev.templateId ? await db.select({ name: eventTemplates.name }).from(eventTemplates).where(eq(eventTemplates.id, ev.templateId)) : [];
  await db
    .update(events)
    // A running event takes the new type's current payout values.
    .set({ templateId: type.id, panelDirtyAt: new Date(), discordEventSyncedAt: null, updatedAt: new Date(), ...(ev.status === "live" ? { payoutRule: {}, payoutDirtyAt: new Date() } : {}) })
    .where(eq(events.id, ev.id));
  await recordAudit(db, actor, {
    type: "event",
    action: "event.type_changed",
    summary: `${actor.name} changed ${ev.title} from ${before?.name ?? "no type"} to ${type.name}`,
    entityType: "event",
    entityId: ev.id,
    before: { typeId: ev.templateId },
    after: { typeId: type.id },
  });
  return { type, from: before?.name ?? null };
}

export type MobWindow = { mobId: number; name: string; opensAt: Date; closesAt: Date; lastDeathAt: Date; isUp: boolean };

/** When a mob can spawn next, from its last death and respawn ± variance. Null without both. */
export function mobWindow(m: { respawnMinutes: number | null; varianceMinutes: number; lastDeathAt: Date | null }) {
  if (m.respawnMinutes === null || !m.lastDeathAt) return null;
  const mid = m.lastDeathAt.getTime() + m.respawnMinutes * 60_000;
  return { opensAt: new Date(mid - m.varianceMinutes * 60_000), closesAt: new Date(mid + m.varianceMinutes * 60_000) };
}

function seesTests(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

/**
 * /event list: running events and events starting in the next 24 hours, and
 * mobs whose spawn window is open now or opens in that time.
 */
export async function upcomingList(db: Tx, actor: Actor, guild: GuildLike, now = new Date()) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  const until = new Date(now.getTime() + EVENT_LIST_HOURS * 3_600_000);
  const evRows = await db
    .select({ ev: events, typeName: eventTemplates.name, mobName: mobs.name })
    .from(events)
    .leftJoin(eventTemplates, eq(eventTemplates.id, events.templateId))
    .leftJoin(mobs, eq(mobs.id, events.mobId))
    .where(or(eq(events.status, "live"), and(eq(events.status, "scheduled"), gte(events.startAt, now), lt(events.startAt, until))))
    .orderBy(asc(events.startAt));
  const list = evRows.filter((r) => !r.ev.testMode || seesTests(actor.access)).map((r) => ({ ...r.ev, typeName: r.typeName, mobName: r.mobName }));
  const mobRows = await db
    .select()
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), isNotNull(mobs.respawnMinutes), isNotNull(mobs.lastDeathAt)));
  const windows: MobWindow[] = [];
  for (const m of mobRows) {
    const w = mobWindow(m);
    if (!w) continue;
    // Up now, or a window that's open or opens before the list ends.
    if (m.isUp || (w.closesAt > now && w.opensAt < until)) windows.push({ mobId: m.id, name: m.name, ...w, lastDeathAt: m.lastDeathAt!, isUp: m.isUp });
  }
  windows.sort((a, b) => Number(b.isUp) - Number(a.isUp) || a.opensAt.getTime() - b.opensAt.getTime());
  return { events: list, windows, until };
}
