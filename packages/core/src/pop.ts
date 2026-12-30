import { and, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { events, eventTemplates, mobs, type Tx } from "@tn/db";
import { insertTodTick } from "./dkp";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { endSingleRaid, type EventRow } from "./events";
import { featureEnabled, featureInTesting } from "./guild-settings";
import { formatSpan } from "./timers";
import { closeWindowRolesForMob } from "./hourly-roles";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** The event type /pop events get. Made the first time it's needed if Taxonomy doesn't have it. */
export const POP_EVENT_TYPE = "Single Raid Event";
/** Furthest back /tod accepts: 14 days, enough for mobs with multi-day respawns. */
export const MAX_TOD_MINUTES_AGO = 14 * 24 * 60;

export type TodSource = "tod" | "item" | "close";

function requireMember(guild: GuildLike, actor: Actor) {
  if (!featureEnabled(guild.settings, "events", actor.access)) throw new PermissionError("Events aren't turned on for you yet.");
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use this.");
}

/** Active mobs for autocomplete: names starting with the text first. `timed` keeps only mobs with a respawn time (for /tod). */
export async function suggestMobs(db: Tx, text: string, limit = 25, { timed = false }: { timed?: boolean } = {}) {
  const q = text.trim().replace(/[%_\\]/g, "");
  return db
    .select({ id: mobs.id, name: mobs.name })
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), q ? ilike(mobs.name, `%${q}%`) : undefined, timed ? isNotNull(mobs.respawnMinutes) : undefined))
    .orderBy(sql`case when lower(${mobs.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, mobs.name)
    .limit(limit);
}

async function mobByName(db: Tx, name: string) {
  const [mob] = await db
    .select()
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), sql`lower(${mobs.name}) = ${name.trim().toLowerCase()}`))
    .limit(1);
  if (!mob) throw new UserError(`There's no mob called ${name.trim()}. Officers add mobs in Admin > Taxonomy.`);
  return mob;
}

/** The mob's newest event that's running or closed but not archived yet. */
async function openMobEvent(db: Tx, mobId: number): Promise<EventRow | undefined> {
  const [ev] = await db
    .select()
    .from(events)
    .where(and(eq(events.mobId, mobId), eq(events.awardsDkp, true), inArray(events.status, ["live", "closed"])))
    .orderBy(desc(events.startAt))
    .limit(1);
  return ev;
}

/**
 * /tod: records a mob's time of death, now or some minutes ago. The mob's
 * running (or just closed) event takes it too, replacing a time that was only
 * inferred from an item or the close.
 */
export async function recordTod(db: Tx, actor: Actor, guild: GuildLike, mobName: string, minutesAgo = 0) {
  requireMember(guild, actor);
  if (!Number.isInteger(minutesAgo) || minutesAgo < 0 || minutesAgo > MAX_TOD_MINUTES_AGO) throw new UserError(`The time of death can be at most 14 days (${MAX_TOD_MINUTES_AGO} minutes) ago.`);
  const mob = await mobByName(db, mobName);
  const at = new Date(Date.now() - minutesAgo * 60_000);
  return applyTod(db, actor, guild, mob, at, minutesAgo ? ` (${formatSpan(minutesAgo * 60_000)} ago)` : "");
}

/**
 * Edit timer (Schedule tab, Timers section): sets a mob's last time of death to a date and
 * time (not in the future, at most 14 days back). Same effect as /tod. Anyone
 * the mob timers feature is on for, like /tod.
 */
export async function setMobTod(db: Tx, actor: Actor, guild: GuildLike, mobId: number, at: Date) {
  if (!featureEnabled(guild.settings, "timers", actor.access)) throw new PermissionError("Mob timers aren't turned on for you yet.");
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use this.");
  if (Number.isNaN(at.getTime())) throw new UserError("Pick a date and time.");
  if (at.getTime() > Date.now() + 60_000) throw new UserError("The time of death can't be in the future.");
  if (at.getTime() < Date.now() - MAX_TOD_MINUTES_AGO * 60_000) throw new UserError("The time of death can be at most 14 days ago.");
  const [mob] = await db.select().from(mobs).where(and(eq(mobs.id, mobId), eq(mobs.active, true), eq(mobs.kind, "raid")));
  if (!mob) throw new UserError("That mob no longer exists.");
  return applyTod(db, actor, guild, mob, at, " on the website");
}

/** Records a death at `at`: the mob's timer, its trackers, and its open raid event. */
async function applyTod(db: Tx, actor: Actor, guild: GuildLike, mob: typeof mobs.$inferSelect, at: Date, how: string) {
  if (mob.respawnMinutes === null) throw new UserError(`${mob.name} has no respawn time, so it has no timer. Officers set one in Admin > Taxonomy > Mobs.`);
  await db.update(mobs).set({ lastDeathAt: at, lastDeathBy: actor.discordId, isUp: false, upAt: null, updatedAt: new Date() }).where(eq(mobs.id, mob.id));
  // Anyone still tracking it stops here: it died.
  const trackingClosed = await closeWindowRolesForMob(db, actor, guild, mob.id, "tod");
  const ev = await openMobEvent(db, mob.id);
  // A death from well before the event began belongs to an earlier spawn.
  // Only mobs with a spawn variance record a time of death on their raid event (Dustin, 2026-12-21);
  // a death from well before the event began belongs to an earlier spawn. Kills come only from /event kill.
  // A single award raid always takes it: the time of death is where its attendance is read again.
  const forEvent = ev && (mob.varianceMinutes > 0 || ev.singleAward) && ev.startAt.getTime() <= at.getTime() + 60 * 60_000 ? ev : undefined;
  if (forEvent) await db.update(events).set({ todAt: at, todBy: actor.discordId, todSource: "tod", panelDirtyAt: new Date() }).where(eq(events.id, forEvent.id));
  // A running single award raid reads voice again here, for its rolling attendance. Other raids take no checkpoint:
  // their No Kill comes from Add No-Kill or /event nokill (Dustin, 2026-12-27).
  const killed = forEvent && forEvent.singleAward && forEvent.status === "live" ? await insertTodTick(db, forEvent, mob.id) : null;
  if (forEvent) await endSingleRaid(db, forEvent);
  await recordAudit(db, actor, {
    type: "timers",
    action: "mob.tod",
    summary: `${actor.name} recorded ${mob.name}'s time of death${how}`,
    entityType: "mob",
    entityId: mob.id,
    before: { lastDeathAt: mob.lastDeathAt?.toISOString() ?? null },
    after: { lastDeathAt: at.toISOString(), eventId: forEvent?.id ?? null },
  });
  return { mob, at, event: forEvent ?? null, todRecorded: !!killed, trackingClosed };
}

/**
 * Sets the time of death of the event's mob when nobody entered one: from the
 * first item recorded, or from the close. A time already set is never changed.
 * Returns the time when it set one.
 */
export async function inferTod(db: Tx, ev: EventRow, source: Exclude<TodSource, "tod">, at = new Date()): Promise<Date | null> {
  if (!ev.mobId || ev.todAt) return null;
  // Only mobs with a spawn variance record a time of death automatically (Dustin, 2026-12-21).
  const [mob] = await db.select({ respawnMinutes: mobs.respawnMinutes, varianceMinutes: mobs.varianceMinutes }).from(mobs).where(eq(mobs.id, ev.mobId));
  if (mob?.respawnMinutes == null || mob.varianceMinutes <= 0) return null;
  const [updated] = await db
    .update(events)
    .set({ todAt: at, todSource: source, panelDirtyAt: new Date() })
    .where(and(eq(events.id, ev.id), sql`${events.todAt} is null`))
    .returning({ id: events.id });
  if (!updated) return null;
  // The mob's timer moves too, unless someone entered a later death since the event began.
  await db
    .update(mobs)
    .set({ lastDeathAt: at, isUp: false, upAt: null, updatedAt: new Date() })
    .where(and(eq(mobs.id, ev.mobId), or(isNull(mobs.lastDeathAt), lt(mobs.lastDeathAt, ev.startAt))));
  await recordAudit(db, SYSTEM_ACTOR, {
    type: "timers",
    action: "mob.tod_inferred",
    summary: `${ev.title}: time of death set from the ${source === "item" ? "first item recorded" : "event closing"}`,
    entityType: "event",
    entityId: ev.id,
    after: { todAt: at.toISOString(), source },
  });
  return at;
}

async function popEventType(db: Tx) {
  const [found] = await db.select().from(eventTemplates).where(sql`lower(${eventTemplates.name}) = ${POP_EVENT_TYPE.toLowerCase()}`);
  if (found) return found;
  const [made] = await db
    .insert(eventTemplates)
    .values({ name: POP_EVENT_TYPE, description: "A mob that just spawned, called with /pop and the batphone.", requiresMob: true, mobSpecific: true, singleAward: true })
    .onConflictDoNothing()
    .returning();
  return made ?? (await db.select().from(eventTemplates).where(eq(eventTemplates.name, POP_EVENT_TYPE)))[0]!;
}

/**
 * /pop: a mob is up. With the batphone, it also gets a Single Raid Event that
 * starts now (the bot makes its channel on the next pass). A second /pop while
 * that event is still running (not ended) returns the same event.
 */
export async function popMob(db: Tx, actor: Actor, guild: GuildLike, mobName: string, batphone: boolean) {
  requireMember(guild, actor);
  const mob = await mobByName(db, mobName);
  // Popped stays until a time of death is recorded; a second /pop keeps the first time.
  await db
    .update(mobs)
    .set({ isUp: true, upAt: mob.isUp && mob.upAt ? mob.upAt : new Date(), updatedAt: new Date() })
    .where(eq(mobs.id, mob.id));
  // The trackers found it: their sessions end now.
  const trackingClosed = await closeWindowRolesForMob(db, actor, guild, mob.id, "popped");
  let event: EventRow | null = null;
  let existing = false;
  if (batphone) {
    const [running] = await db
      .select()
      .from(events)
      .where(and(eq(events.mobId, mob.id), eq(events.batphone, true), inArray(events.status, ["scheduled", "live"]), isNull(events.endedAt)))
      .orderBy(desc(events.startAt))
      .limit(1);
    if (running) {
      event = running;
      existing = true;
    } else {
      const type = await popEventType(db);
      const [made] = await db
        .insert(events)
        .values({
          title: mob.name,
          templateId: type.id,
          mobId: mob.id,
          singleAward: type.awardsDkp && type.singleAward,
          startAt: new Date(),
          batphone: true,
          reminderMinutes: 0,
          testMode: featureInTesting(guild.settings, "events"),
          createdBy: actor.discordId,
        })
        .returning();
      event = made!;
    }
  }
  await recordAudit(db, actor, {
    type: "timers",
    action: batphone ? "mob.pop_batphone" : "mob.pop",
    summary: `${actor.name} called ${mob.name} up${batphone ? (existing ? " (its raid event was already open)" : " and sent the batphone; a raid event was created") : ""}`,
    entityType: event ? "event" : "mob",
    entityId: event?.id ?? mob.id,
  });
  return { mob, event, existing, trackingClosed, testMode: event?.testMode ?? featureInTesting(guild.settings, "events") };
}

/** The two phones: the batphone calls raids, the jokerphone is the same call for non-raid content, in its own channel. */
export type PhoneKind = "batphone" | "jokerphone";

/** /batphone (/bp), /jokerphone (/jp) and /pop's batphone: audited like every other action. */
export async function recordBatphone(db: Tx, actor: Actor, guild: GuildLike, message: string, kind: PhoneKind = "batphone") {
  requireMember(guild, actor);
  const text = message.trim();
  if (!text) throw new UserError("Write the message to send.");
  if (text.length > 1500) throw new UserError(`Keep the ${kind} under 1500 characters.`);
  await recordAudit(db, actor, { type: "event", action: `${kind}.sent`, summary: `${actor.name} sent a ${kind}: ${text.slice(0, 200)}`, entityType: kind });
  return text;
}
