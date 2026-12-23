/**
 * DKP decay: at the end of every week or month each balance loses a percent
 * of itself (Settings > DKP > DKP Decay). Recently earned DKP can be
 * protected, and a floor can stop decay for low balances.
 *
 * - It happens once per period, at the start of Monday (weekly) or of the 1st
 *   (monthly) in the guild's time zone, for every period that ended after
 *   decay was turned on. A period missed while the bot was offline is made up
 *   as of its own moment; none is ever applied twice.
 * - Spending and earlier decay use up a member's oldest DKP first, so what is
 *   left of a balance is its newest DKP: the protected part is the DKP earned
 *   inside the protected stretch, up to the whole balance.
 * - The floor looks at the whole balance, protected DKP included.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DkpDecayPeriod, DkpDecaySettings, DkpDecayUnit, GuildSettings } from "@tn/config";
import { dkpLedger, events, eventTicks, settings as settingsTable, type Tx } from "@tn/db";
import { recordAudit, SYSTEM_ACTOR } from "./audit";
import { isCounted, isSpend } from "./ledger";
import { zonedParts, zonedTimeToUtc } from "./zoned-time";

export const DECAY_LABEL = "DKP Decay";
/** Where the last decayed period is remembered (settings table, so it travels with backups like the ledger does). */
export const DECAY_STATE_KEY = "dkp_decay.state";
/** The most missed periods made up in one go. */
const MAX_CATCH_UP = 60;

interface DecayState {
  /** The latest boundary handled, ISO. */
  lastBoundary?: string;
}

type DecayGuild = { settings: Pick<GuildSettings, "features" | "dkp">; timezone: string };

/** The first moment a week (Monday 00:00) or month (the 1st, 00:00) starts after `after`, guild time. */
export function decayBoundaryAfter(after: Date, period: DkpDecayPeriod, timeZone: string): Date {
  const p = zonedParts(after, timeZone);
  if (period === "monthly") {
    const next = new Date(Date.UTC(p.year, p.month, 1));
    return zonedTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, 1, 0, 0, timeZone);
  }
  // weekday: 0 = Sunday. On a Monday the next one is seven days on.
  const days = (8 - p.weekday) % 7 || 7;
  const next = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return zonedTimeToUtc(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate(), 0, 0, timeZone);
}

/** `length` weeks or months before a boundary, guild time: DKP earned from here on is protected. */
export function decayProtectedFrom(boundary: Date, length: number, unit: DkpDecayUnit, timeZone: string): Date {
  const p = zonedParts(boundary, timeZone);
  if (unit === "weeks") {
    const d = new Date(Date.UTC(p.year, p.month - 1, p.day - 7 * length));
    return zonedTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), p.hour, p.minute, timeZone);
  }
  const first = new Date(Date.UTC(p.year, p.month - 1 - length, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return zonedTimeToUtc(first.getUTCFullYear(), first.getUTCMonth() + 1, Math.min(p.day, lastDay), p.hour, p.minute, timeZone);
}

export interface DecayResult {
  /** DKP taken (0 = none). */
  amount: number;
  /** The part of the balance that was protected as recently earned. */
  protectedAmount: number;
  /** True when the floor cut the amount short. */
  floored: boolean;
}

/**
 * What one balance loses. `recent` is the DKP earned inside the protected
 * stretch (awards net of corrections; spending and decay don't count).
 * Rounded to the nearest whole DKP.
 */
export function decayFor(balance: number, recent: number, d: DkpDecaySettings): DecayResult {
  const none = { amount: 0, protectedAmount: 0, floored: false };
  if (balance <= 0) return none;
  if (d.floorEnabled && balance <= d.floor) return none;
  const protectedAmount = d.protectRecent ? Math.min(balance, Math.max(0, recent)) : 0;
  // Hundredths of a percent as a whole number, so 12.5% of 8 isn't thrown off by floating point.
  let amount = Math.round(((balance - protectedAmount) * Math.round(d.percent * 100)) / 10_000);
  let floored = false;
  if (d.floorEnabled && amount > balance - d.floor) {
    amount = balance - d.floor;
    floored = true;
  }
  return amount > 0 ? { amount, protectedAmount, floored } : { ...none, protectedAmount };
}

/** "5% weekly" / "2.5% monthly". */
export function decayRateText(d: Pick<DkpDecaySettings, "percent" | "period">) {
  return `${d.percent}% ${d.period}`;
}

/** "3 months" / "1 week". */
export function decayProtectText(d: Pick<DkpDecaySettings, "protectLength" | "protectUnit">) {
  return `${d.protectLength} ${d.protectLength === 1 ? d.protectUnit.slice(0, -1) : d.protectUnit}`;
}

const earnedAt = sql`(case when ${dkpLedger.reason} = 'payout' and ${dkpLedger.note} is null then coalesce(${eventTicks.takenAt}, ${events.startAt}, ${dkpLedger.createdAt}) else ${dkpLedger.createdAt} end)`;

async function readState(tx: Tx): Promise<DecayState> {
  // Make sure the row exists, then lock it: two runners can't decay the same period.
  await tx.insert(settingsTable).values({ key: DECAY_STATE_KEY, value: {} }).onConflictDoNothing();
  const [row] = await tx.select().from(settingsTable).where(eq(settingsTable.key, DECAY_STATE_KEY)).for("update");
  return (row?.value ?? {}) as DecayState;
}

/** Decays every balance as of one boundary. Returns what it took. */
async function decayAt(tx: Tx, guild: DecayGuild, boundary: Date) {
  const d = guild.settings.dkp.decay;
  const perCharacter = guild.settings.dkp.spending === "character";
  const from = decayProtectedFrom(boundary, d.protectLength, d.protectUnit, guild.timezone);
  // Pooled: one balance per member. Per character: one per character.
  const characterId = perCharacter ? sql<number | null>`${dkpLedger.characterId}` : sql<number | null>`null::int`;
  const q = tx
    .select({
      memberId: dkpLedger.memberId,
      characterId,
      balance: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int`,
      recent: sql<number>`coalesce(sum(${dkpLedger.amount}) filter (where not ${isSpend} and ${dkpLedger.reason} <> 'decay' and ${earnedAt} >= ${from.toISOString()}::timestamptz), 0)::int`,
    })
    .from(dkpLedger)
    .leftJoin(events, eq(events.id, dkpLedger.eventId))
    .leftJoin(eventTicks, eq(eventTicks.id, dkpLedger.tickId))
    .where(and(isCounted, sql`${dkpLedger.createdAt} < ${boundary.toISOString()}::timestamptz`));
  const balances = await (perCharacter ? q.groupBy(dkpLedger.memberId, dkpLedger.characterId) : q.groupBy(dkpLedger.memberId));
  const rate = decayRateText(d);
  const writes: (typeof dkpLedger.$inferInsert)[] = [];
  for (const b of balances) {
    const r = decayFor(b.balance, b.recent, d);
    if (!r.amount) continue;
    const parts = [`${rate} decay of ${b.balance - r.protectedAmount} DKP`];
    if (r.protectedAmount) parts.push(`${r.protectedAmount} earned in the last ${decayProtectText(d)} protected`);
    if (r.floored) parts.push(`stopped at the floor of ${d.floor}`);
    writes.push({ memberId: b.memberId, characterId: b.characterId, amount: -r.amount, reason: "decay", label: DECAY_LABEL, note: parts.join(" · "), createdAt: boundary });
  }
  if (writes.length) await tx.insert(dkpLedger).values(writes);
  const total = writes.reduce((n, w) => n - w.amount, 0);
  const members = new Set(writes.map((w) => w.memberId)).size;
  const day = new Intl.DateTimeFormat("en-US", { timeZone: guild.timezone, weekday: "short", month: "short", day: "numeric", year: "numeric" }).format(boundary);
  await recordAudit(tx, SYSTEM_ACTOR, {
    type: "dkp",
    action: "dkp.decay",
    summary: writes.length
      ? `DKP decay for ${day} (${rate}): ${total} DKP taken from ${members} ${members === 1 ? "member" : "members"}`
      : `DKP decay for ${day} (${rate}): nobody had DKP to decay`,
    entityType: "dkp_decay",
    entityId: boundary.toISOString(),
    after: { boundary: boundary.toISOString(), settings: d, total, rows: writes.map((w) => ({ memberId: w.memberId, characterId: w.characterId ?? null, amount: w.amount })) },
  });
  return { boundary, total, members };
}

/**
 * Applies every decay that has come due: one per week or month that ended
 * since decay was turned on and hasn't been handled. Safe to call as often as
 * you like, from any process. Returns the decays it applied.
 */
export async function runDueDecay(db: Tx, guild: DecayGuild, now = new Date()) {
  const d = guild.settings.dkp.decay;
  if (!d.enabled || !d.since) return [];
  const since = new Date(d.since);
  // Cheap check before taking the lock: nothing can be due before the first boundary.
  if (decayBoundaryAfter(since, d.period, guild.timezone) > now) return [];
  return db.transaction(async (tx) => {
    const state = await readState(tx);
    const last = state.lastBoundary ? new Date(state.lastBoundary) : null;
    let from = last && last > since ? last : since;
    const done: Awaited<ReturnType<typeof decayAt>>[] = [];
    const featureOn = (guild.settings.features.dkp ?? "off") !== "off";
    for (let i = 0; i < MAX_CATCH_UP; i++) {
      const boundary = decayBoundaryAfter(from, d.period, guild.timezone);
      if (boundary > now) break;
      // While the DKP feature is off a period passes without decay, and is not made up later.
      if (featureOn) done.push(await decayAt(tx, guild, boundary));
      from = boundary;
    }
    if (from !== since && from.getTime() !== last?.getTime()) {
      await tx.update(settingsTable).set({ value: { lastBoundary: from.toISOString() } satisfies DecayState, updatedAt: new Date() }).where(eq(settingsTable.key, DECAY_STATE_KEY));
    }
    return done;
  });
}

/** For the Settings tab: when decay last happened and when it happens next. */
export async function decayStatus(db: Tx, guild: DecayGuild, now = new Date()) {
  const d = guild.settings.dkp.decay;
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, DECAY_STATE_KEY));
  const lastRaw = (row?.value as DecayState | undefined)?.lastBoundary;
  const last = lastRaw ? new Date(lastRaw) : null;
  const since = d.enabled && d.since ? new Date(d.since) : null;
  const from = since ? (last && last > since ? last : since) : now;
  return { last, next: decayBoundaryAfter(from, d.period, guild.timezone) };
}
