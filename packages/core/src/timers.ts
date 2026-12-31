import { and, asc, eq, gte, isNotNull, isNull, lt, or } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { eventTemplates, events, mobs, settings as settingsTable, type Tx } from "@tn/db";
import type { Access } from "./access";
import { openRoleHolders, type RoleHolder } from "./hourly-roles";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/** How far ahead the timers board lists events. */
export const TIMER_EVENT_DAYS = 7;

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
  /** An earthquake respawned it and that extra spawn is still up. */
  quakeUp?: boolean;
  quakeAt?: Date | null;
  quakeKilledAt?: Date | null;
}

/** An earthquake spawn nobody called up or killed stops counting after this long, so it can't swallow a real kill weeks later. */
export const EARTHQUAKE_HOURS = 24;

/**
 * Whether the mob's earthquake spawn is up at `now`: flagged by /earthquake and
 * not killed yet. Once someone calls it up with /pop it stays until its time of
 * death; otherwise it lapses after EARTHQUAKE_HOURS.
 */
export function quakeActive(mob: Pick<TimerMob, "isUp" | "quakeUp" | "quakeAt">, now = new Date()): boolean {
  if (!mob.quakeUp || !mob.quakeAt) return false;
  return mob.isUp || now.getTime() - mob.quakeAt.getTime() < EARTHQUAKE_HOURS * 3_600_000;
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
  /**
   * Its earthquake spawn is up. The status and times are then the real timer,
   * which keeps running underneath (also while the spawn is popped).
   */
  quake: boolean;
}

const STATUS_ORDER: Record<TimerStatus, number> = { popped: 0, in_window: 1, window_passed: 2, due: 3, upcoming: 4, unknown: 5 };

/** One mob's timer at `now`. */
export function mobTimer(mob: TimerMob, now = new Date()): MobTimer {
  const windowed = mob.varianceMinutes > 0;
  const quake = quakeActive(mob, now);
  const base = { mob, windowed, quake };
  if (mob.isUp && !quake) return { ...base, status: "popped", at: null, closesAt: null };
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
 * Board order: popped and earthquake spawns on top, then open windows (least time left first),
 * windows that passed, respawns that are due, upcoming (soonest first), and
 * mobs with no time of death last.
 */
export function sortTimers(list: MobTimer[]): MobTimer[] {
  const key = (t: MobTimer) => {
    if (t.quake) return -(t.mob.upAt ?? t.mob.quakeAt)!.getTime();
    if (t.status === "in_window") return t.closesAt!.getTime();
    if (t.status === "popped") return -(t.mob.upAt?.getTime() ?? 0);
    if (t.status === "window_passed") return -t.closesAt!.getTime();
    return t.at?.getTime() ?? 0;
  };
  // A popped earthquake spawn sits with the popped mobs; one nobody has called up yet comes right after them.
  const order = (t: MobTimer) => (t.quake ? (t.mob.isUp ? 0 : 0.5) : STATUS_ORDER[t.status]);
  return [...list].sort((a, b) => order(a) - order(b) || key(a) - key(b) || a.mob.name.localeCompare(b.mob.name));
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
// The board: timers, who holds an hourly role, and the next 7 days of events
// ---------------------------------------------------------------------------

export interface BoardEvent {
  id: number;
  title: string;
  startAt: Date;
  status: (typeof events.$inferSelect)["status"];
  typeName: string | null;
  channelId: string | null;
  testMode: boolean;
  minLevel: number | null;
}

export interface TimerBoard {
  timers: MobTimer[];
  /**
   * Everyone signed in to an hourly role, oldest first. A role held on a mob
   * shows under that mob's timer; the rest are grouped by role under the timers.
   */
  holders: RoleHolder[];
  events: BoardEvent[];
  now: Date;
}

function seesTests(access: Access | null | undefined) {
  return !!access && (access.isOfficer || access.isGuildAdmin || access.isSuperAdmin);
}

/**
 * What the Timers page and the timers channel show: every active raid mob
 * with a respawn time, who holds an hourly role, and events in the next 7 days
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
      quakeUp: mobs.quakeUp,
      quakeAt: mobs.quakeAt,
      quakeKilledAt: mobs.quakeKilledAt,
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
    holders: await openRoleHolders(db),
    events: evRows
      .filter((r) => includeTests || !r.ev.testMode)
      .map((r) => ({ id: r.ev.id, title: r.ev.title, startAt: r.ev.startAt, status: r.ev.status, typeName: r.typeName, channelId: r.ev.channelId, testMode: r.ev.testMode, minLevel: r.ev.minLevel })),
    now,
  };
}

/** The board for someone on the website: test events only for officers. */
export function boardIncludesTests(access: Access | null | undefined) {
  return seesTests(access);
}

// ---------------------------------------------------------------------------
// The timers channel board (Discord)
// ---------------------------------------------------------------------------

const unix = (d: Date) => Math.floor(d.getTime() / 1000);
/** A Discord timestamp: each viewer sees it in their own time zone. Time only within a day, else date and time. */
function stamp(d: Date, now: Date) {
  return Math.abs(d.getTime() - now.getTime()) < 20 * 3_600_000 ? `<t:${unix(d)}:t>` : `<t:${unix(d)}:f>`;
}

/** Role holders by role name, in name order: [role, icon, people]. */
function byRole(holders: RoleHolder[]): [string, string, RoleHolder[]][] {
  const map = new Map<string, RoleHolder[]>();
  for (const h of holders) map.set(h.roleName, [...(map.get(h.roleName) ?? []), h]);
  return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([role, people]) => [role, people[0]!.roleIcon, people]);
}

/** Splits role holders into those on a mob with a timer (shown under it) and the rest (grouped by role below). */
export function splitHolders(board: Pick<TimerBoard, "timers" | "holders">) {
  const onBoard = new Set(board.timers.map((t) => t.mob.id));
  return {
    onMob: board.holders.filter((h) => h.mobId !== null && onBoard.has(h.mobId)),
    other: board.holders.filter((h) => h.mobId === null || !onBoard.has(h.mobId)),
  };
}

/**
 * One line per mob for the board; the hourly roles held on a mob are listed
 * under it, one small line per role.
 * Countdowns are Discord relative timestamps (<t:…:R>), which Discord keeps live.
 */
export function timerLines(board: Pick<TimerBoard, "timers" | "holders" | "now">): string[] {
  const { now } = board;
  const { onMob } = splitHolders(board);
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
    // An earthquake spawn: say so, and show the real timer still running behind it.
    if (t.quake) line = `🌋 ${name} · **Earthquake spawn ${t.mob.isUp ? "popped" : "up"}**${t.mob.isUp && t.mob.upAt ? ` <t:${unix(t.mob.upAt)}:R>` : ""} · timer unchanged: ${line.slice(line.indexOf(" · ") + 3)}`;
    lines.push(line);
    for (const [role, icon, people] of byRole(onMob.filter((h) => h.mobId === t.mob.id))) {
      lines.push(`-# ${icon} ${role}: ${people.map((x) => `<@${x.memberId}>`).join(", ")}`);
    }
  }
  return lines;
}

/** The hourly roles not shown under a timer, one line per role: who holds it (with the mob, if it has one off the board). */
export function roleLines(board: Pick<TimerBoard, "timers" | "holders">): string[] {
  return byRole(splitHolders(board).other).map(([role, icon, people]) => `${icon} **${role}**: ${people.map((h) => `<@${h.memberId}>${h.mobName ? ` (${h.mobName})` : ""}`).join(", ")}`);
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
