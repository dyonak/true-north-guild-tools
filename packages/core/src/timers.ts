import { and, asc, desc, eq, gte, ilike, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { characters, dkpLedger, eventTemplates, events, members, mobs, settings as settingsTable, trackingSessions, type Tx } from "@tn/db";
import type { Access } from "./access";
import { recordAudit, SYSTEM_ACTOR, type Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { auditLedgerRows } from "./ledger";
import { featureEnabled } from "./guild-settings";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** How far ahead the timers board lists events. */
export const TIMER_EVENT_DAYS = 7;
/** A tracking session left running this long is closed (and paid up to here). */
export const TRACKING_MAX_HOURS = 12;

// ---------------------------------------------------------------------------
// Mob timer status
// ---------------------------------------------------------------------------

/**
 * Where a mob's timer stands:
 * - popped: called up with /pop, until a time of death is recorded
 * - in_window: has variance, and its spawn window is open now
 * - window_passed: has variance, its window closed without a pop or time of death
 * - upcoming: has variance and the window opens later (at = opens), or no variance and respawn is later (at = respawn)
 * - due: no variance, the respawn time has passed (at = respawn)
 * - unknown: no time of death recorded
 */
export type TimerStatus = "popped" | "in_window" | "window_passed" | "upcoming" | "due" | "unknown";

export interface TimerMob {
  id: number;
  name: string;
  respawnMinutes: number | null;
  varianceMinutes: number;
  lastDeathAt: Date | null;
  isUp: boolean;
  upAt: Date | null;
  trackingPerHour: number | null;
}

export interface MobTimer {
  mob: TimerMob;
  status: TimerStatus;
  /** Has a variance, so it has a window and can be tracked. */
  windowed: boolean;
  /** Window opens (variance) or respawns (no variance). */
  at: Date | null;
  /** Window closes (variance only). */
  closesAt: Date | null;
}

const STATUS_ORDER: Record<TimerStatus, number> = { popped: 0, in_window: 1, window_passed: 2, due: 3, upcoming: 4, unknown: 5 };

/** One mob's timer at `now`. */
export function mobTimer(mob: TimerMob, now = new Date()): MobTimer {
  const windowed = mob.varianceMinutes > 0;
  const base = { mob, windowed };
  if (mob.isUp) return { ...base, status: "popped", at: null, closesAt: null };
  if (mob.respawnMinutes === null || !mob.lastDeathAt) return { ...base, status: "unknown", at: null, closesAt: null };
  const mid = mob.lastDeathAt.getTime() + mob.respawnMinutes * 60_000;
  if (!windowed) {
    const at = new Date(mid);
    return { ...base, status: at > now ? "upcoming" : "due", at, closesAt: null };
  }
  const opens = new Date(mid - mob.varianceMinutes * 60_000);
  const closes = new Date(mid + mob.varianceMinutes * 60_000);
  if (opens > now) return { ...base, status: "upcoming", at: opens, closesAt: closes };
  if (closes > now) return { ...base, status: "in_window", at: opens, closesAt: closes };
  return { ...base, status: "window_passed", at: opens, closesAt: closes };
}

/**
 * Board order: popped on top, then open windows (least time left first),
 * windows that passed, respawns that are due, upcoming (soonest first), and
 * mobs with no time of death last.
 */
export function sortTimers(list: MobTimer[]): MobTimer[] {
  const key = (t: MobTimer) => {
    if (t.status === "in_window") return t.closesAt!.getTime();
    if (t.status === "popped") return -(t.mob.upAt?.getTime() ?? 0);
    if (t.status === "window_passed") return -t.closesAt!.getTime();
    return t.at?.getTime() ?? 0;
  };
  return [...list].sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || key(a) - key(b) || a.mob.name.localeCompare(b.mob.name));
}

/** "5h 20m", "45m", "2d 3h"; under a minute is "<1m". */
export function formatSpan(ms: number): string {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return "<1m";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d >= 2) return h ? `${d}d ${h}h` : `${d}d`;
  const hours = d * 24 + h;
  if (!hours) return `${m}m`;
  return m ? `${hours}h ${m}m` : `${hours}h`;
}

// ---------------------------------------------------------------------------
// The board: timers, who is tracking, and the next 7 days of events
// ---------------------------------------------------------------------------

export interface Tracker {
  sessionId: number;
  memberId: string;
  name: string;
  mobId: number;
  mobName: string;
  since: Date;
}

export interface BoardEvent {
  id: number;
  title: string;
  startAt: Date;
  status: string;
  typeName: string | null;
  channelId: string | null;
  testMode: boolean;
}

export interface TimerBoard {
  timers: MobTimer[];
  trackers: Tracker[];
  events: BoardEvent[];
  now: Date;
}

function seesTests(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

/** Everyone tracking right now, oldest first. */
export async function openTrackers(db: Tx): Promise<Tracker[]> {
  const rows = await db
    .select({ id: trackingSessions.id, memberId: trackingSessions.memberId, name: members.displayName, mobId: trackingSessions.mobId, mobName: mobs.name, since: trackingSessions.signedInAt })
    .from(trackingSessions)
    .innerJoin(mobs, eq(mobs.id, trackingSessions.mobId))
    .leftJoin(members, eq(members.discordId, trackingSessions.memberId))
    .where(isNull(trackingSessions.signedOutAt))
    .orderBy(asc(trackingSessions.signedInAt));
  return rows.map((r) => ({ sessionId: r.id, memberId: r.memberId, name: r.name ?? r.memberId, mobId: r.mobId, mobName: r.mobName, since: r.since }));
}

/**
 * What the Timers page and the timers channel show: every active raid mob
 * with a respawn time, who is tracking, and events in the next 7 days
 * (running or scheduled). A raid someone stopped is over, so it drops off here
 * while it waits to close. Events that don't award DKP never show here (Dustin, 2026-12-23). Test events only when `includeTests`.
 */
export async function loadTimerBoard(db: Tx, { now = new Date(), includeTests = false }: { now?: Date; includeTests?: boolean } = {}): Promise<TimerBoard> {
  const mobRows = await db
    .select({
      id: mobs.id,
      name: mobs.name,
      respawnMinutes: mobs.respawnMinutes,
      varianceMinutes: mobs.varianceMinutes,
      lastDeathAt: mobs.lastDeathAt,
      isUp: mobs.isUp,
      upAt: mobs.upAt,
      trackingPerHour: mobs.trackingPerHour,
    })
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), isNotNull(mobs.respawnMinutes)));
  const until = new Date(now.getTime() + TIMER_EVENT_DAYS * 86_400_000);
  const evRows = await db
    .select({ ev: events, typeName: eventTemplates.name })
    .from(events)
    .leftJoin(eventTemplates, eq(eventTemplates.id, events.templateId))
    .where(and(eq(events.awardsDkp, true), or(and(eq(events.status, "live"), isNull(events.endedAt)), and(eq(events.status, "scheduled"), gte(events.startAt, now), lt(events.startAt, until)))))
    .orderBy(asc(events.startAt));
  return {
    timers: sortTimers(mobRows.map((m) => mobTimer(m, now))),
    trackers: await openTrackers(db),
    events: evRows
      .filter((r) => includeTests || !r.ev.testMode)
      .map((r) => ({ id: r.ev.id, title: r.ev.title, startAt: r.ev.startAt, status: r.ev.status, typeName: r.typeName, channelId: r.ev.channelId, testMode: r.ev.testMode })),
    now,
  };
}

/** The board for someone on the website: test events only for officers. */
export function boardIncludesTests(access: Access | null | undefined) {
  return seesTests(access);
}

// ---------------------------------------------------------------------------
// Tracking (/track start, /track stop)
// ---------------------------------------------------------------------------

/** Points for one session: per-hour value × time, rounded down (6 per hour pays 1 per full 10 minutes). */
export function trackingPayout(perHour: number | null, ms: number): number {
  if (!perHour || ms <= 0) return 0;
  return Math.floor((perHour * Math.floor(ms / 60_000)) / 60);
}

function requireTimers(guild: GuildLike, actor: Actor) {
  if (!featureEnabled(guild.settings, "timers", actor.access)) throw new PermissionError("Mob timers aren't turned on for you yet.");
  if (!actor.access?.isGuildMember) throw new PermissionError("Only guild applicants and members can use this.");
}

function isOfficer(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

/** Mobs that can be tracked (raid mobs with a variance), for autocomplete. */
export async function suggestTrackableMobs(db: Tx, text: string, limit = 25) {
  const q = text.trim().replace(/[%_\\]/g, "");
  return db
    .select({ id: mobs.id, name: mobs.name })
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), isNotNull(mobs.respawnMinutes), sql`${mobs.varianceMinutes} > 0`, q ? ilike(mobs.name, `%${q}%`) : undefined))
    .orderBy(sql`case when lower(${mobs.name}) like ${`${q.toLowerCase()}%`} then 0 else 1 end`, mobs.name)
    .limit(limit);
}

/**
 * /track start: signs someone in to track a mob's spawn window. Only mobs with
 * a variance; not while it's popped, and not before its window opens (when the
 * time of death is known). One mob at a time.
 */
export async function startTracking(db: Tx, actor: Actor, guild: GuildLike, mobName: string, now = new Date()) {
  requireTimers(guild, actor);
  if (!actor.discordId) throw new UserError("Tracking needs a Discord member.");
  const [mob] = await db
    .select()
    .from(mobs)
    .where(and(eq(mobs.active, true), eq(mobs.kind, "raid"), sql`lower(${mobs.name}) = ${mobName.trim().toLowerCase()}`))
    .limit(1);
  if (!mob) throw new UserError(`There's no mob called ${mobName.trim()}. Officers add mobs in Admin > Taxonomy.`);
  if (mob.respawnMinutes === null || mob.varianceMinutes <= 0) throw new UserError(`${mob.name} has no spawn window to track (it needs a respawn time with a variance).`);
  const t = mobTimer(mob, now);
  if (t.status === "popped") throw new UserError(`${mob.name} is already up. Tracking starts again once its time of death is recorded.`);
  if (t.status === "upcoming") throw new UserError(`${mob.name}'s window isn't open yet. It opens in ${formatSpan(t.at!.getTime() - now.getTime())}.`);
  const [open] = await db
    .select({ id: trackingSessions.id, mobName: mobs.name, mobId: trackingSessions.mobId })
    .from(trackingSessions)
    .innerJoin(mobs, eq(mobs.id, trackingSessions.mobId))
    .where(and(eq(trackingSessions.memberId, actor.discordId), isNull(trackingSessions.signedOutAt)));
  if (open) {
    throw new UserError(open.mobId === mob.id ? `You're already tracking ${mob.name}.` : `You're tracking ${open.mobName}. Use /track stop first.`);
  }
  const [member] = await db.select({ id: members.discordId }).from(members).where(eq(members.discordId, actor.discordId));
  if (!member) throw new UserError("You aren't on the roster yet. Try again in a minute.");
  const [session] = await db
    .insert(trackingSessions)
    .values({ memberId: actor.discordId, mobId: mob.id, signedInAt: now })
    .onConflictDoNothing()
    .returning();
  if (!session) throw new UserError("You're already tracking a mob. Use /track stop first.");
  // Tracking is audited as DKP: start (the clock starts), stop (time and payout worked out), then the payment.
  await recordAudit(db, actor, {
    type: "timers",
    action: "tracking.start",
    summary: `${actor.name} started tracking ${mob.name} (clock started)`,
    entityType: "tracking_session",
    entityId: session.id,
    after: { mobId: mob.id },
  });
  return { session, mob, timer: t };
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

export type TrackingCloseReason = "stopped" | "officer" | "popped" | "tod" | "time_limit";

const CLOSE_TEXT: Record<TrackingCloseReason, string> = {
  stopped: "stopped tracking",
  officer: "was stopped by an officer",
  popped: "stopped: the mob popped",
  tod: "stopped: a time of death was recorded",
  time_limit: `stopped after ${TRACKING_MAX_HOURS} hours`,
};

/**
 * Closes one open session at `at` and pays it (while points are on): the
 * mob's tracking value per hour, rounded down, to their highest-level
 * character. Not tied to an event, so it counts right away.
 */
async function closeSession(db: Tx, actor: Actor, guild: GuildLike, sessionId: number, reason: TrackingCloseReason, at: Date) {
  return db.transaction(async (tx) => {
    const [s] = await tx
      .select({ session: trackingSessions, mobName: mobs.name, perHour: mobs.trackingPerHour, memberName: members.displayName })
      .from(trackingSessions)
      .innerJoin(mobs, eq(mobs.id, trackingSessions.mobId))
      .leftJoin(members, eq(members.discordId, trackingSessions.memberId))
      .where(and(eq(trackingSessions.id, sessionId), isNull(trackingSessions.signedOutAt)))
      .for("update", { of: trackingSessions });
    if (!s) return null;
    const ms = at.getTime() - s.session.signedInAt.getTime();
    const pointsOn = (guild.settings.features.dkp ?? "off") !== "off";
    const amount = pointsOn ? trackingPayout(s.perHour, ms) : null;
    const lead = await leadCharacter(tx, s.session.memberId);
    await tx
      .update(trackingSessions)
      .set({ signedOutAt: at, closedReason: reason, stoppedBy: reason === "stopped" || reason === "officer" ? actor.discordId : null, characterId: lead?.id ?? null, dkpPaid: amount })
      .where(eq(trackingSessions.id, sessionId));
    const who = s.memberName ?? s.session.memberId;
    const minutes = Math.max(0, Math.floor(ms / 60_000));
    const payoutText = amount === null ? "" : `: ${formatSpan(ms)} × ${s.perHour ?? 0}/hour = ${amount} DKP`;
    await recordAudit(tx, actor, {
      type: "timers",
      action: "tracking.stop",
      summary: `${who} ${CLOSE_TEXT[reason]} ${s.mobName} after ${formatSpan(ms)}${reason === "officer" ? ` (${actor.name})` : ""}${payoutText}`,
      entityType: "tracking_session",
      entityId: sessionId,
      after: { mobId: s.session.mobId, minutes, reason, perHour: s.perHour, payout: amount },
    });
    if (amount) {
      const rows = await tx
        .insert(dkpLedger)
        .values({ memberId: s.session.memberId, characterId: lead?.id ?? null, amount, reason: "tracking", trackingSessionId: sessionId, label: `Tracking: ${s.mobName}`, note: formatSpan(ms), createdBy: actor.discordId })
        .returning();
      await auditLedgerRows(tx, actor, rows, { action: "dkp.tracking_paid", context: `Tracking ${s.mobName} paid` });
    }
    return { sessionId, memberId: s.session.memberId, memberName: who, mobName: s.mobName, ms, amount, characterName: lead?.name ?? null };
  });
}

/**
 * /track stop: ends your own tracking, or (officers) someone else's. Pass the
 * Discord id of whoever to stop, or null for yourself.
 */
export async function stopTracking(db: Tx, actor: Actor, guild: GuildLike, targetId: string | null, now = new Date()) {
  requireTimers(guild, actor);
  const target = targetId?.trim() || actor.discordId;
  if (!target) throw new UserError("Tracking needs a Discord member.");
  const other = target !== actor.discordId;
  if (other && !isOfficer(actor.access)) throw new PermissionError("Only officers can stop someone else's tracking.");
  const [open] = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .where(and(eq(trackingSessions.memberId, target), isNull(trackingSessions.signedOutAt)));
  if (!open) throw new UserError(other ? "They aren't tracking anything." : "You aren't tracking anything.");
  const r = await closeSession(db, actor, guild, open.id, other ? "officer" : "stopped", now);
  if (!r) throw new UserError("That tracking session just ended.");
  return r;
}

/** Closes everyone tracking a mob (it popped, or it died). */
export async function closeTrackingForMob(db: Tx, actor: Actor, guild: GuildLike, mobId: number, reason: "popped" | "tod", at = new Date()) {
  const open = await db
    .select({ id: trackingSessions.id })
    .from(trackingSessions)
    .where(and(eq(trackingSessions.mobId, mobId), isNull(trackingSessions.signedOutAt)));
  const closed = [];
  for (const s of open) {
    const r = await closeSession(db, actor, guild, s.id, reason, at);
    if (r) closed.push(r);
  }
  return closed;
}

/** Sessions left running past the limit are closed at the limit (paid up to there). Run by the bot every minute. */
export async function closeOverdueTracking(db: Tx, guild: GuildLike, now = new Date()) {
  const cutoff = new Date(now.getTime() - TRACKING_MAX_HOURS * 3_600_000);
  const overdue = await db
    .select({ id: trackingSessions.id, since: trackingSessions.signedInAt })
    .from(trackingSessions)
    .where(and(isNull(trackingSessions.signedOutAt), lt(trackingSessions.signedInAt, cutoff)));
  const closed = [];
  for (const s of overdue) {
    const r = await closeSession(db, SYSTEM_ACTOR, guild, s.id, "time_limit", new Date(s.since.getTime() + TRACKING_MAX_HOURS * 3_600_000));
    if (r) closed.push(r);
  }
  return closed;
}

/** People tracking now, for /track stop's user autocomplete. */
export async function suggestTrackers(db: Tx, text: string, limit = 25) {
  const q = text.trim().toLowerCase();
  const all = await openTrackers(db);
  return all.filter((t) => !q || t.name.toLowerCase().includes(q) || t.mobName.toLowerCase().includes(q)).slice(0, limit);
}

/** Someone's recent tracking sessions, newest first (for tests and history). */
export async function trackingHistory(db: Tx, memberId: string, limit = 20) {
  return db.select().from(trackingSessions).where(eq(trackingSessions.memberId, memberId)).orderBy(desc(trackingSessions.signedInAt)).limit(limit);
}


// ---------------------------------------------------------------------------
// The timers channel board (Discord)
// ---------------------------------------------------------------------------

const unix = (d: Date) => Math.floor(d.getTime() / 1000);
/** A Discord timestamp: each viewer sees it in their own time zone. Time only within a day, else date and time. */
function stamp(d: Date, now: Date) {
  return Math.abs(d.getTime() - now.getTime()) < 20 * 3_600_000 ? `<t:${unix(d)}:t>` : `<t:${unix(d)}:f>`;
}

/**
 * One line per mob for the board; trackers are listed under the mob they're on.
 * Countdowns are Discord relative timestamps (<t:…:R>), which Discord keeps live.
 */
export function timerLines(board: Pick<TimerBoard, "timers" | "trackers" | "now">): string[] {
  const { now } = board;
  const byMob = new Map<number, Tracker[]>();
  for (const t of board.trackers) byMob.set(t.mobId, [...(byMob.get(t.mobId) ?? []), t]);
  const lines: string[] = [];
  for (const t of board.timers) {
    const name = `**${t.mob.name}**`;
    let line: string;
    switch (t.status) {
      case "popped":
        line = `🟥 ${name} · **Popped**${t.mob.upAt ? ` <t:${unix(t.mob.upAt)}:R>` : ""}`;
        break;
      case "in_window":
        line = `🟨 ${name} · **In window** · closes <t:${unix(t.closesAt!)}:R> (${stamp(t.closesAt!, now)})`;
        break;
      case "window_passed":
        line = `🟧 ${name} · Window closed <t:${unix(t.closesAt!)}:R> · no pop or time of death recorded`;
        break;
      case "due":
        line = `🟧 ${name} · Respawn was due <t:${unix(t.at!)}:R> · no pop or time of death recorded`;
        break;
      case "upcoming":
        line = t.windowed
          ? `⬜ ${name} · Window opens ${stamp(t.at!, now)} · <t:${unix(t.at!)}:R>`
          : `⬜ ${name} · Respawns ${stamp(t.at!, now)} · <t:${unix(t.at!)}:R>`;
        break;
      default:
        line = `▫️ ${name} · Unknown (no time of death)`;
    }
    lines.push(line);
    const trackers = byMob.get(t.mob.id);
    if (trackers?.length) lines.push(`-# 👁️ Tracking: ${trackers.map((x) => `<@${x.memberId}>`).join(", ")}`);
  }
  return lines;
}

/** One line per event in the next 7 days. */
export function eventLines(board: Pick<TimerBoard, "events" | "now">): string[] {
  return board.events.map((e) => {
    const type = e.typeName ? ` (${e.typeName})` : "";
    const where = e.channelId ? ` <#${e.channelId}>` : "";
    return e.status === "live" ? `🟢 **${e.title}**${type} · running now${where}` : `📅 <t:${unix(e.startAt)}:f> · **${e.title}**${type} · <t:${unix(e.startAt)}:R>${where}`;
  });
}

/** Joins lines under Discord's embed description limit, ending with "…and N more" when they don't fit. */
export function fitLines(lines: string[], empty: string, max = 4000): string {
  if (!lines.length) return empty;
  const out: string[] = [];
  let len = 0;
  for (let i = 0; i < lines.length; i++) {
    const more = `…and ${lines.length - i} more`;
    if (len + lines[i]!.length + 1 + more.length + 1 > max) {
      out.push(more);
      break;
    }
    out.push(lines[i]!);
    len += lines[i]!.length + 1;
  }
  return out.join("\n");
}

/** Where the bot keeps the board message (guild settings table, key timer_board). */
export const TIMER_BOARD_KEY = "timer_board";
export interface TimerBoardState {
  channelId: string;
  messageId: string | null;
}

export async function getTimerBoardState(db: Tx): Promise<TimerBoardState | null> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, TIMER_BOARD_KEY));
  return (row?.value as TimerBoardState | undefined) ?? null;
}

/** Saved right after each post, so a restart edits the same message instead of posting another. */
export async function saveTimerBoardState(db: Tx, state: TimerBoardState | null) {
  if (!state) {
    await db.delete(settingsTable).where(eq(settingsTable.key, TIMER_BOARD_KEY));
    return;
  }
  await db
    .insert(settingsTable)
    .values({ key: TIMER_BOARD_KEY, value: state })
    .onConflictDoUpdate({ target: [settingsTable.guildId, settingsTable.key], set: { value: state, updatedAt: new Date() } });
}

// ---------------------------------------------------------------------------
// "Your tracking stopped" DMs (sent by the bot for every closed session)
// ---------------------------------------------------------------------------

/** Closed sessions older than this are no longer worth a DM (e.g. after a long outage). */
export const TRACKING_NOTICE_MAX_AGE_MS = 6 * 3_600_000;

export interface TrackingNotice {
  id: number;
  memberId: string;
  mobName: string;
  reason: TrackingCloseReason;
  ms: number;
  amount: number | null;
  characterName: string | null;
}

/** Closed sessions whose DM hasn't gone out yet. */
export async function pendingTrackingNotices(db: Tx, now = new Date()): Promise<TrackingNotice[]> {
  const rows = await db
    .select({ s: trackingSessions, mobName: mobs.name, characterName: characters.name })
    .from(trackingSessions)
    .innerJoin(mobs, eq(mobs.id, trackingSessions.mobId))
    .leftJoin(characters, eq(characters.id, trackingSessions.characterId))
    .where(and(isNotNull(trackingSessions.signedOutAt), isNull(trackingSessions.notifiedAt), gte(trackingSessions.signedOutAt, new Date(now.getTime() - TRACKING_NOTICE_MAX_AGE_MS))))
    .orderBy(asc(trackingSessions.signedOutAt));
  return rows.map((r) => ({
    id: r.s.id,
    memberId: r.s.memberId,
    mobName: r.mobName,
    reason: (r.s.closedReason ?? "stopped") as TrackingCloseReason,
    ms: r.s.signedOutAt!.getTime() - r.s.signedInAt.getTime(),
    amount: r.s.dkpPaid,
    characterName: r.characterName,
  }));
}

/** Marks a session's DM as sent (before sending, so a restart can't send it twice). False if already taken. */
export async function claimTrackingNotice(db: Tx, id: number): Promise<boolean> {
  const r = await db
    .update(trackingSessions)
    .set({ notifiedAt: new Date() })
    .where(and(eq(trackingSessions.id, id), isNull(trackingSessions.notifiedAt)))
    .returning({ id: trackingSessions.id });
  return r.length > 0;
}

const NOTICE_REASON: Record<TrackingCloseReason, string> = {
  stopped: "you stopped it",
  officer: "an officer stopped it",
  popped: "the mob popped",
  tod: "a time of death was recorded",
  time_limit: `it reached the ${TRACKING_MAX_HOURS}-hour limit`,
};

/** The DM text. Points are mentioned only when the member can see them. */
export function trackingNoticeText(n: TrackingNotice, showPoints: boolean) {
  const points = showPoints && n.amount !== null ? ` You earned **${n.amount}** DKP${n.characterName ? ` on ${n.characterName}` : ""}.` : "";
  return `👁️ Your tracking of **${n.mobName}** has stopped: ${NOTICE_REASON[n.reason]}. You tracked for ${formatSpan(n.ms)}.${points}`;
}
