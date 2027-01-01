import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { events, mobs, settings as settingsTable, type Tx } from "@tn/db";
import { levelAtLeast, type Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { featureEnabled, featureInTesting } from "./guild-settings";
import { EARTHQUAKE_HOURS } from "./timers";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/**
 * Earthquakes (Dustin, 2026-12-30): a world event that respawns every world mob
 * without resetting its timer. /earthquake gives each world mob an extra
 * "earthquake spawn"; killing it (/tod, or a raid's first item or close) uses the
 * spawn up and leaves the real time of death alone. See pop.ts applyTod.
 */

/** A second /earthquake inside this many seconds is ignored. */
export const EARTHQUAKE_DEBOUNCE_SECONDS = 30;
/**
 * /earthquake has no "when" option, so a kill reported after the earthquake hit
 * but before an officer ran the command has already moved the real timer. A
 * death this many hours before the command can still be switched to an
 * earthquake kill by officers.
 */
export const EARTHQUAKE_LEAD_HOURS = 2;
/** How long after an earthquake officers can still switch a kill between earthquake and normal. */
export const EARTHQUAKE_FIX_DAYS = 7;
/** Where the last earthquake is kept (guild settings table). */
export const EARTHQUAKE_KEY = "earthquake";
export interface EarthquakeState {
  at: string;
  by: string | null;
  byName: string;
}

function isOfficer(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

function requireOfficer(guild: GuildLike, actor: Actor) {
  if (!featureEnabled(guild.settings, "timers", actor.access)) throw new PermissionError("Mob timers aren't turned on for you yet.");
  if (!isOfficer(actor.access)) throw new PermissionError("Only officers can do this.");
}

const worldMobs = and(eq(mobs.active, true), eq(mobs.kind, "raid"), isNotNull(mobs.respawnMinutes));

export async function getEarthquake(db: Tx): Promise<EarthquakeState | null> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, EARTHQUAKE_KEY));
  return (row?.value as EarthquakeState | undefined) ?? null;
}

/**
 * /earthquake: every world mob (active raid mobs with a respawn time) gets an
 * earthquake spawn. A mob that was already called up
 * keeps its normal spawn, so that kill still counts for its timer. Members and
 * above (not applicants), so whoever sees it can call it right away (Dustin, 2026-12-30).
 * A repeat within 30 seconds changes nothing and comes back `debounced`, so the
 * caller sends no second batphone.
 */
export async function startEarthquake(db: Tx, actor: Actor, guild: GuildLike) {
  if (!featureEnabled(guild.settings, "timers", actor.access)) throw new PermissionError("Mob timers aren't turned on for you yet.");
  if (!levelAtLeast(actor.access, "member") && !isOfficer(actor.access)) throw new PermissionError("Only members and above can call an earthquake.");
  const at = new Date();
  const state: EarthquakeState = { at: at.toISOString(), by: actor.discordId, byName: actor.name };
  const testMode = featureInTesting(guild.settings, "events");
  // One statement claims the earthquake, so two officers at the same moment can't both send it.
  const [claimed] = await db
    .insert(settingsTable)
    .values({ key: EARTHQUAKE_KEY, value: state })
    .onConflictDoUpdate({
      target: [settingsTable.guildId, settingsTable.key],
      set: { value: state, updatedAt: new Date() },
      setWhere: lt(settingsTable.updatedAt, new Date(Date.now() - EARTHQUAKE_DEBOUNCE_SECONDS * 1000)),
    })
    .returning({ key: settingsTable.key });
  if (!claimed) return { debounced: true as const, at, count: 0, testMode, by: (await getEarthquake(db))?.byName ?? null };
  const marked = await db
    .update(mobs)
    .set({ quakeUp: sql`(not ${mobs.isUp}) or ${mobs.quakeUp}`, quakeAt: at, quakeKilledAt: null, updatedAt: new Date() })
    .where(worldMobs)
    .returning({ id: mobs.id, quakeUp: mobs.quakeUp });
  const count = marked.filter((m) => m.quakeUp).length;
  // A raid already running on a mob that wasn't up yet is now a raid on its earthquake spawn:
  // if nobody records a time of death, its close must not infer one. (A mob that was already
  // called up keeps its normal spawn, so its raid stays a normal one.)
  const flagged = marked.filter((m) => m.quakeUp).map((m) => m.id);
  if (flagged.length) {
    await db
      .update(events)
      .set({ earthquake: true })
      .where(and(inArray(events.mobId, flagged), eq(events.status, "live"), isNull(events.todAt)));
  }
  await recordAudit(db, actor, {
    type: "timers",
    action: "earthquake.start",
    summary: `${actor.name} called an earthquake: ${count} world ${count === 1 ? "mob has" : "mobs have"} an earthquake spawn up; their timers are unchanged`,
    entityType: "earthquake",
    after: { at: at.toISOString(), mobs: count },
  });
  return { debounced: false as const, at, count, testMode, by: actor.name };
}

/**
 * Ends the earthquake early: earthquake spawns nobody has called up are
 * dropped, so the next kill of those mobs counts as normal. A spawn that was
 * called up with /pop stays until its time of death. Officers only.
 */
export async function endEarthquake(db: Tx, actor: Actor, guild: GuildLike) {
  requireOfficer(guild, actor);
  const cleared = await db
    .update(mobs)
    .set({ quakeUp: false, updatedAt: new Date() })
    .where(and(eq(mobs.quakeUp, true), eq(mobs.isUp, false)))
    .returning({ id: mobs.id });
  await recordAudit(db, actor, {
    type: "timers",
    action: "earthquake.end",
    summary: `${actor.name} ended the earthquake: ${cleared.length} earthquake ${cleared.length === 1 ? "spawn" : "spawns"} dropped`,
    entityType: "earthquake",
  });
  return { count: cleared.length };
}

/** Drops earthquake spawns nobody called up or killed within EARTHQUAKE_HOURS. Run by the bot's timers pass. */
export async function expireEarthquakeSpawns(db: Tx, now = new Date()) {
  const cleared = await db
    .update(mobs)
    .set({ quakeUp: false, updatedAt: new Date() })
    .where(and(eq(mobs.quakeUp, true), eq(mobs.isUp, false), lt(mobs.quakeAt, new Date(now.getTime() - EARTHQUAKE_HOURS * 3_600_000))))
    .returning({ id: mobs.id, name: mobs.name });
  if (cleared.length) {
    await recordAudit(db, SYSTEM_ACTOR, {
      type: "timers",
      action: "earthquake.expired",
      summary: `Earthquake spawns lapsed after ${EARTHQUAKE_HOURS} hours with no pop or time of death: ${cleared.map((m) => m.name).join(", ")}`.slice(0, 500),
      entityType: "earthquake",
    });
  }
  return cleared.length;
}

type QuakeFix = { quakeUp: boolean; isUp: boolean; quakeAt: Date | null; quakeKilledAt: Date | null; lastDeathAt: Date | null };

/** Which way an officer can switch the mob's last kill, if either: to an earthquake kill, or back to a normal one. */
export function earthquakeFix(mob: QuakeFix, now = new Date()): "earthquake" | "normal" | null {
  if (!mob.quakeAt || now.getTime() - mob.quakeAt.getTime() > EARTHQUAKE_FIX_DAYS * 86_400_000) return null;
  if (mob.quakeKilledAt) return "normal";
  // A death since the earthquake, or shortly before the command (it may have been the earthquake spawn, reported before an officer ran /earthquake).
  if (mob.lastDeathAt && (mob.quakeUp ? mob.lastDeathAt < mob.quakeAt : true) && mob.lastDeathAt.getTime() >= mob.quakeAt.getTime() - EARTHQUAKE_LEAD_HOURS * 3_600_000) return "earthquake";
  return null;
}

/**
 * Fixes a kill recorded the wrong way. To "earthquake": the last time of death
 * was really the earthquake spawn, so the timer goes back to the death before
 * it, and any earthquake spawn still flagged on the mob is cleared (that kill
 * was it). To "normal": the earthquake kill was the mob's real spawn, so it becomes
 * the time of death. Officers only.
 */
export async function switchEarthquakeKill(db: Tx, actor: Actor, guild: GuildLike, mobId: number, to: "earthquake" | "normal") {
  requireOfficer(guild, actor);
  const [mob] = await db.select().from(mobs).where(and(eq(mobs.id, mobId), worldMobs));
  if (!mob) throw new UserError("That mob no longer exists.");
  if (earthquakeFix(mob) !== to) throw new UserError(to === "earthquake" ? `${mob.name} has no kill since the earthquake to switch.` : `${mob.name} has no earthquake kill to switch.`);
  if (to === "earthquake") {
    await db.update(mobs).set({ lastDeathAt: mob.prevDeathAt, prevDeathAt: null, quakeKilledAt: mob.lastDeathAt, quakeUp: false, updatedAt: new Date() }).where(eq(mobs.id, mob.id));
  } else {
    await db.update(mobs).set({ lastDeathAt: mob.quakeKilledAt, lastDeathBy: actor.discordId, prevDeathAt: mob.lastDeathAt, quakeKilledAt: null, updatedAt: new Date() }).where(eq(mobs.id, mob.id));
  }
  await recordAudit(db, actor, {
    type: "timers",
    action: "earthquake.kill_switched",
    summary: to === "earthquake" ? `${actor.name} marked ${mob.name}'s last kill as an earthquake kill; its timer went back to the death before it` : `${actor.name} marked ${mob.name}'s earthquake kill as a normal kill; it is now the mob's time of death`,
    entityType: "mob",
    entityId: mob.id,
    before: { lastDeathAt: mob.lastDeathAt?.toISOString() ?? null, earthquakeKillAt: mob.quakeKilledAt?.toISOString() ?? null },
  });
  return { mob, to };
}
