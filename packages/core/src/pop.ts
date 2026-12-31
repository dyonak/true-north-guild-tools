import { and, desc, eq, ilike, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { events, eventTemplates, mobs, type Tx } from "@tn/db";
import { insertTodTick } from "./dkp";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { endSingleRaid, type EventRow } from "./events";
import { featureEnabled, featureInTesting } from "./guild-settings";
import { formatSpan, mobTimer, quakeActive } from "./timers";
import { closeWindowRolesForMob } from "./hourly-roles";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** The event type /pop events get. Made the first time it's needed if Taxonomy doesn't have it. */
export const POP_EVENT_TYPE = "Single Raid Event";
/** Furthest back /tod accepts: 14 days, enough for mobs with multi-day respawns. */
export const MAX_TOD_MINUTES_AGO = 14 * 24 * 60;

export type TodSource = "tod" | "item" | "close";
/** A second /pop batphone for the same mob inside this many seconds is ignored. */
export const BATPHONE_DEBOUNCE_SECONDS = 30;
/**
 * After an earthquake kill, a time of death within this many minutes of it is
 * another report of the same kill when the mob's real window is already open
 * (before the window opens, every report is: it can't have respawned).
 */
export const QUAKE_REPEAT_MINUTES = 60;

type MobRow = typeof mobs.$inferSelect;

/**
 * Whether a time of death at `at` is one more report of the mob's earthquake
 * kill (five people entering /tod for the same death), which must leave the
 * real timer alone. Not once someone has called the mob up again, and not for
 * a death from before the earthquake.
 */
export function isQuakeRepeat(mob: Pick<MobRow, "isUp" | "quakeUp" | "quakeAt" | "quakeKilledAt" | "respawnMinutes" | "varianceMinutes" | "lastDeathAt">, at: Date): boolean {
  if (mob.quakeUp || mob.isUp || !mob.quakeKilledAt || !mob.quakeAt || at < mob.quakeAt) return false;
  // Before the real window (or respawn) opens it can't be up again.
  const real = mobTimer({ id: 0, name: "", respawnMinutes: mob.respawnMinutes, varianceMinutes: mob.varianceMinutes, lastDeathAt: mob.lastDeathAt, isUp: false, upAt: null }, at);
  if (real.status === "upcoming") return true;
  return Math.abs(at.getTime() - mob.quakeKilledAt.getTime()) <= QUAKE_REPEAT_MINUTES * 60_000;
}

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
  return applyTod(db, actor, guild, mob, at, " on the website", true);
}

/**
 * Records a death at `at`: the mob's timer, its trackers, and its open raid event.
 *
 * While the mob's earthquake spawn is up, the death uses that spawn up and the
 * real time of death (the timer) stays as it was; further reports of the same
 * death change nothing. `edit` is Edit timer on the website, which always sets
 * the real time of death and never touches the earthquake spawn.
 */
async function applyTod(db: Tx, actor: Actor, guild: GuildLike, mob: MobRow, at: Date, how: string, edit = false) {
  if (mob.respawnMinutes === null) throw new UserError(`${mob.name} has no respawn time, so it has no timer. Officers set one in Admin > Taxonomy > Mobs.`);
  const quake = quakeActive(mob) && at >= mob.quakeAt!;
  if (edit && quakeActive(mob)) {
    await db.update(mobs).set({ lastDeathAt: at, lastDeathBy: actor.discordId, prevDeathAt: mob.lastDeathAt, updatedAt: new Date() }).where(eq(mobs.id, mob.id));
    await recordAudit(db, actor, {
      type: "timers",
      action: "mob.tod",
      summary: `${actor.name} set ${mob.name}'s time of death${how} (its earthquake spawn is still up)`,
      entityType: "mob",
      entityId: mob.id,
      before: { lastDeathAt: mob.lastDeathAt?.toISOString() ?? null },
      after: { lastDeathAt: at.toISOString() },
    });
    return { mob, at, event: null, todRecorded: false, trackingClosed: [], earthquake: false, repeat: false };
  }
  const repeated = async () => {
    await recordAudit(db, actor, {
      type: "timers",
      action: "mob.tod_earthquake_repeat",
      summary: `${actor.name} reported ${mob.name}'s earthquake kill again${how}; it was already recorded and the timer is unchanged`,
      entityType: "mob",
      entityId: mob.id,
    });
    const [now] = await db.select({ killedAt: mobs.quakeKilledAt }).from(mobs).where(eq(mobs.id, mob.id));
    return { mob, at: now?.killedAt ?? mob.quakeKilledAt ?? at, event: null, todRecorded: false, trackingClosed: [], earthquake: true, repeat: true };
  };
  if (!edit && isQuakeRepeat(mob, at)) return repeated();
  if (quake) {
    // Only one report uses the spawn up, however many arrive at once; the rest are repeats.
    const [used] = await db
      .update(mobs)
      .set({ quakeUp: false, quakeKilledAt: at, isUp: false, upAt: null, updatedAt: new Date() })
      .where(and(eq(mobs.id, mob.id), eq(mobs.quakeUp, true)))
      .returning({ id: mobs.id });
    if (!used) return repeated();
  } else {
    // A real death from before the earthquake leaves the earthquake spawn (and its pop) as it is.
    const keepUp = quakeActive(mob);
    await db
      .update(mobs)
      .set({ lastDeathAt: at, lastDeathBy: actor.discordId, prevDeathAt: mob.lastDeathAt, quakeKilledAt: keepUp ? mob.quakeKilledAt : null, isUp: keepUp ? mob.isUp : false, upAt: keepUp ? mob.upAt : null, updatedAt: new Date() })
      .where(eq(mobs.id, mob.id));
  }
  // Anyone still tracking it stops here: it died. An earthquake kill leaves them be: the real window is still theirs to watch.
  const trackingClosed = quake ? [] : await closeWindowRolesForMob(db, actor, guild, mob.id, "tod");
  const ev = await openMobEvent(db, mob.id);
  // Only mobs with a spawn variance record a time of death on their raid event (Dustin, 2026-12-21);
  // a death from well before the event began belongs to an earlier spawn. Kills come only from /event kill.
  // A single award raid always takes it: the time of death is where its attendance is read again.
  const forEvent = ev && (mob.varianceMinutes > 0 || ev.singleAward) && ev.startAt.getTime() <= at.getTime() + 60 * 60_000 ? ev : undefined;
  if (forEvent) await db.update(events).set({ todAt: at, todBy: actor.discordId, todSource: "tod", panelDirtyAt: new Date(), ...(quake ? { earthquake: true } : {}) }).where(eq(events.id, forEvent.id));
  // A running single award raid reads voice again here, for its rolling attendance. Other raids take no checkpoint:
  // their No Kill comes from Add No-Kill or /event nokill (Dustin, 2026-12-27).
  const killed = forEvent && forEvent.singleAward && forEvent.status === "live" ? await insertTodTick(db, forEvent, mob.id) : null;
  if (forEvent) await endSingleRaid(db, forEvent);
  await recordAudit(db, actor, {
    type: "timers",
    action: quake ? "mob.tod_earthquake" : "mob.tod",
    summary: quake ? `${actor.name} recorded ${mob.name}'s earthquake kill${how}; its timer is unchanged` : `${actor.name} recorded ${mob.name}'s time of death${how}`,
    entityType: "mob",
    entityId: mob.id,
    before: { lastDeathAt: mob.lastDeathAt?.toISOString() ?? null },
    after: quake ? { earthquakeKillAt: at.toISOString(), eventId: forEvent?.id ?? null } : { lastDeathAt: at.toISOString(), eventId: forEvent?.id ?? null },
  });
  return { mob, at, event: forEvent ?? null, todRecorded: !!killed, trackingClosed, earthquake: quake, repeat: false };
}

/**
 * Sets the time of death of the event's mob when nobody entered one: from the
 * first item recorded, or from the close. A time already set is never changed.
 * Returns the time when it set one.
 *
 * A raid on an earthquake spawn never moves the mob's timer (Dustin, 2026-12-31):
 * its close infers no time of death at all, and its first item only sets the
 * raid's own time. Either one uses the earthquake spawn up.
 */
export async function inferTod(db: Tx, ev: EventRow, source: Exclude<TodSource, "tod">, at = new Date()): Promise<Date | null> {
  if (!ev.mobId || ev.todAt) return null;
  // Only mobs with a spawn variance record a time of death automatically (Dustin, 2026-12-21).
  const [mob] = await db.select().from(mobs).where(eq(mobs.id, ev.mobId));
  if (mob?.respawnMinutes == null || mob.varianceMinutes <= 0) return null;
  // Read again: the raid may have been marked as an earthquake raid since the caller loaded it.
  const [fresh] = await db.select({ earthquake: events.earthquake }).from(events).where(eq(events.id, ev.id));
  const quake = !!fresh?.earthquake || (quakeActive(mob) && at >= mob.quakeAt!);
  if (quake && source === "close") {
    const [used] = await db
      .update(mobs)
      .set({ quakeUp: false, quakeKilledAt: at, isUp: false, upAt: null, updatedAt: new Date() })
      .where(and(eq(mobs.id, ev.mobId), eq(mobs.quakeUp, true)))
      .returning({ id: mobs.id });
    if (!fresh?.earthquake) await db.update(events).set({ earthquake: true }).where(eq(events.id, ev.id));
    await recordAudit(db, SYSTEM_ACTOR, {
      type: "timers",
      action: "mob.tod_not_inferred",
      summary: `${ev.title}: closed with no time of death. It was an earthquake raid, so none was set and the mob's timer is unchanged${used ? "; its earthquake spawn is used up" : ""}`,
      entityType: "event",
      entityId: ev.id,
    });
    return null;
  }
  const [updated] = await db
    .update(events)
    .set({ todAt: at, todSource: source, panelDirtyAt: new Date() })
    .where(and(eq(events.id, ev.id), sql`${events.todAt} is null`))
    .returning({ id: events.id });
  if (!updated) return null;
  // An earthquake raid never moves the mob's timer: at most it uses the earthquake spawn up.
  if (quake) {
    await db
      .update(mobs)
      .set({ quakeUp: false, quakeKilledAt: at, isUp: false, upAt: null, updatedAt: new Date() })
      .where(and(eq(mobs.id, ev.mobId), eq(mobs.quakeUp, true)));
    if (!fresh?.earthquake) await db.update(events).set({ earthquake: true }).where(eq(events.id, ev.id));
  } else if (!isQuakeRepeat(mob, at)) {
    // The mob's timer moves too, unless someone entered a later death since the event began.
    await db
      .update(mobs)
      .set({ lastDeathAt: at, prevDeathAt: mob.lastDeathAt, quakeKilledAt: null, isUp: false, upAt: null, updatedAt: new Date() })
      .where(and(eq(mobs.id, ev.mobId), or(isNull(mobs.lastDeathAt), lt(mobs.lastDeathAt, ev.startAt))));
  }
  await recordAudit(db, SYSTEM_ACTOR, {
    type: "timers",
    action: "mob.tod_inferred",
    summary: `${ev.title}: time of death set from the ${source === "item" ? "first item recorded" : "event closing"}${quake ? " (earthquake raid: the mob's timer is unchanged)" : ""}`,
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
  // The trackers found it: their sessions end now. Not for an earthquake spawn: the real window is still theirs to watch.
  const quake = quakeActive(mob);
  const trackingClosed = quake ? [] : await closeWindowRolesForMob(db, actor, guild, mob.id, "popped");
  let event: EventRow | null = null;
  let existing = false;
  /** Another batphone for this mob went out in the last 30 seconds, so this one is ignored. */
  let debounced = false;
  if (batphone) {
    const [running] = await db
      .select()
      .from(events)
      .where(and(eq(events.mobId, mob.id), eq(events.batphone, true), inArray(events.status, ["scheduled", "live"]), isNull(events.endedAt)))
      .orderBy(desc(events.startAt))
      .limit(1);
    // A raid already open for the mob is an earthquake raid from here on: its close must not infer a time of death.
    if (running && quake && !running.earthquake) await db.update(events).set({ earthquake: true }).where(eq(events.id, running.id));
    // Claimed in one statement, so two /pop at the same moment can't both send.
    const cutoff = new Date(Date.now() - BATPHONE_DEBOUNCE_SECONDS * 1000);
    const [claimed] = running
      ? []
      : await db
          .update(mobs)
          .set({ batphoneAt: new Date() })
          .where(and(eq(mobs.id, mob.id), or(isNull(mobs.batphoneAt), lt(mobs.batphoneAt, cutoff))))
          .returning({ id: mobs.id });
    if (running) {
      event = running;
      existing = true;
    } else if (!claimed) {
      const [recent] = await db.select().from(events).where(and(eq(events.mobId, mob.id), eq(events.batphone, true))).orderBy(desc(events.startAt)).limit(1);
      event = recent ?? null;
      existing = true;
      debounced = true;
    } else {
      const type = await popEventType(db);
      const [made] = await db
        .insert(events)
        .values({
          title: quake ? `${mob.name} (Earthquake)` : mob.name,
          earthquake: quake,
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
    summary: `${actor.name} called ${mob.name}${quake ? "'s earthquake spawn" : ""} up${batphone ? (debounced ? " (a batphone for it had just gone out, so no second one was sent)" : existing ? " (its raid event was already open)" : " and sent the batphone; a raid event was created") : ""}`,
    entityType: event ? "event" : "mob",
    entityId: event?.id ?? mob.id,
  });
  return { mob, event, existing, debounced, earthquake: quake, trackingClosed, testMode: event?.testMode ?? featureInTesting(guild.settings, "events") };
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
