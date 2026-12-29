/**
 * A member's points history: every ledger row, plus the awards that events
 * not archived yet come to right now (pending, not in the ledger until then).
 */
import { and, desc, eq, exists, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { characters, dkpLedger, eventLoot, events, eventTicks, tickAttendance, type Tx } from "@tn/db";
import { bonusFor, computeAwards, currentValues, isAutomatic, snapshotOf } from "./dkp";
import { archiveTime, type EventRow } from "./events";
import { isSpend } from "./ledger";

export type TransactionSource = "attendance" | "bonus" | "item_purchase" | "refund" | "tracking" | "officer" | "correction" | "decay";

export interface Transaction {
  key: string;
  /** When it happened: the check, the start (No kill), the sale, or the adjustment. The same before and after archiving. */
  at: Date;
  /** What it was for: "On time", "Kill: Zladen", "Adjustment"; an item's name for a purchase. */
  type: string;
  source: TransactionSource;
  /** The check's multiplier bonus, already in the amount. */
  multiplier: number | null;
  note: string | null;
  amount: number;
  characterName: string | null;
  /** Null once the event was deleted, or when it wasn't at an event. */
  event: Pick<EventRow, "id" | "title" | "testMode" | "createdBy"> | null;
  itemId: number | null;
  itemUrl: string | null;
  /** When its event is due to be archived and it starts counting; null when it already counts. */
  pendingUntil: Date | null;
}

export const RECENT_DAYS = 14;
/** The recent view shows at least this many, however old. */
const RECENT_MIN = 10;
export const TRANSACTIONS_PER_PAGE = 50;

/** Statuses of an event whose points are still to come. */
const PENDING = ["live", "closed"] as const;

/**
 * Automatic awards are written when the event is archived, days after it was
 * held, so they're dated by their check (or the event's start) instead.
 */
const happenedAt = sql`(case when ${dkpLedger.reason} = 'payout' and ${dkpLedger.note} is null then coalesce(${eventTicks.takenAt}, ${events.startAt}, ${dkpLedger.createdAt}) else ${dkpLedger.createdAt} end)`;

const BONUS = "Bonus: ";
const NO_ITEM = { itemId: null, itemUrl: null };

/** An automatic award: a flat bonus is its own award with no payout; multipliers are in the amount. */
function awardParts(a: { payoutTypeId: number | null; label: string | null }, bonuses: Parameters<typeof bonusFor>[0]["bonuses"] | null, idx: number | null) {
  const label = a.label ?? "Award";
  if (label.startsWith(BONUS)) return { type: label.slice(BONUS.length), source: "bonus" as const, multiplier: null };
  const b = bonuses && idx !== null ? bonusFor({ bonuses }, idx) : null;
  return { type: label, source: "attendance" as const, multiplier: b?.kind === "multiplier" ? b.value : null };
}

/** The automatic awards a member is due from events not archived yet. */
async function pendingAwards(db: Tx, settings: Pick<GuildSettings, "events">, memberId: string): Promise<Transaction[]> {
  const attended = db
    .select({ one: sql`1` })
    .from(tickAttendance)
    .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
    .where(and(eq(eventTicks.eventId, events.id), eq(tickAttendance.memberId, memberId)));
  const evs = await db
    .select()
    .from(events)
    .where(and(inArray(events.status, [...PENDING]), exists(attended)));
  if (!evs.length) return [];
  const ticks = new Map((await db.select().from(eventTicks).where(inArray(eventTicks.eventId, evs.map((e) => e.id)))).map((t) => [t.id, t]));
  const names = new Map((await db.select({ id: characters.id, name: characters.name }).from(characters).where(eq(characters.memberId, memberId))).map((c) => [c.id, c.name]));
  const out: Transaction[] = [];
  for (const ev of evs) {
    const snap = snapshotOf(ev) ?? (await currentValues(db, ev.templateId));
    for (const a of await computeAwards(db, ev, snap, memberId)) {
      const tick = a.tickId !== null ? ticks.get(a.tickId) : undefined;
      out.push({
        key: `p${ev.id}-${a.payoutTypeId ?? "bonus"}-${a.tickId ?? ""}`,
        at: tick?.takenAt ?? ev.startAt,
        ...awardParts(a, ev.bonuses, tick?.idx ?? null),
        note: null,
        amount: a.amount,
        characterName: a.characterId !== null ? (names.get(a.characterId) ?? null) : null,
        event: { id: ev.id, title: ev.title, testMode: ev.testMode, createdBy: ev.createdBy },
        ...NO_ITEM,
        pendingUntil: archiveTime(ev, settings),
      });
    }
  }
  return out;
}

/**
 * A member's transactions, newest first. Without `page`: everything from the
 * last 14 days and everything still pending (and at least the latest few).
 * With `page` (from 1): that page of the full history.
 */
export async function memberTransactions(db: Tx, settings: Pick<GuildSettings, "events">, memberId: string, { page, now = new Date() }: { page?: number; now?: Date } = {}) {
  const isPending = inArray(events.status, [...PENDING]);
  // While an event is pending its automatic awards come from pendingAwards, not the ledger.
  // Rows of events that started before DKP did never count, so they aren't part of the history.
  const mine = and(eq(dkpLedger.memberId, memberId), sql`(${isPending} and ${isAutomatic}) is not true`, sql`${events.beforeDkpStart} is not true`);
  const read = async (where: SQL | undefined, limit?: number): Promise<Transaction[]> => {
    const q = db
      .select({
        row: dkpLedger,
        at: happenedAt.mapWith(dkpLedger.createdAt),
        spend: sql<boolean>`${isSpend}`,
        characterName: characters.name,
        event: { id: events.id, title: events.title, testMode: events.testMode, createdBy: events.createdBy, status: events.status, startAt: events.startAt, bonuses: events.bonuses },
        tickIdx: eventTicks.idx,
        itemId: eventLoot.itemId,
        itemUrl: eventLoot.url,
      })
      .from(dkpLedger)
      .leftJoin(characters, eq(characters.id, dkpLedger.characterId))
      .leftJoin(events, eq(events.id, dkpLedger.eventId))
      .leftJoin(eventTicks, eq(eventTicks.id, dkpLedger.tickId))
      .leftJoin(eventLoot, eq(eventLoot.id, dkpLedger.lootId))
      .where(and(mine, where))
      .orderBy(desc(happenedAt), desc(dkpLedger.id))
      .$dynamic();
    return (await (limit === undefined ? q : q.limit(limit))).map(({ row, event, ...r }) => ({
      key: String(row.id),
      at: r.at,
      ...(row.reason === "payout"
        ? { ...awardParts(row, event?.bonuses ?? null, r.tickIdx), ...(row.note ? { source: "correction" as const, multiplier: null } : {}) }
        : {
            type: row.label ?? "Award",
            source: r.spend ? (row.reason === "reversal" ? ("refund" as const) : ("item_purchase" as const)) : row.reason === "reversal" ? ("correction" as const) : row.reason === "tracking" ? ("tracking" as const) : row.reason === "decay" ? ("decay" as const) : ("officer" as const),
            multiplier: null,
          }),
      note: row.note,
      amount: row.amount,
      characterName: r.characterName,
      event: event && { id: event.id, title: event.title, testMode: event.testMode, createdBy: event.createdBy },
      itemId: r.itemId,
      itemUrl: r.itemUrl,
      pendingUntil: event && (PENDING as readonly string[]).includes(event.status) ? archiveTime(event, settings) : null,
    }));
  };
  const due = await pendingAwards(db, settings, memberId);
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(dkpLedger)
    .leftJoin(events, eq(events.id, dkpLedger.eventId))
    .where(mine);
  const total = n + due.length;
  // Array sort is stable, so ledger rows at the same moment keep their order.
  const merge = (rows: Transaction[]) => [...due, ...rows].sort((x, y) => y.at.getTime() - x.at.getTime());

  if (page === undefined) {
    const since = new Date(now.getTime() - RECENT_DAYS * 86_400_000);
    let rows = await read(or(sql`${happenedAt} >= ${since.toISOString()}::timestamptz`, isPending));
    if (rows.length + due.length < RECENT_MIN) {
      const have = new Set(rows.map((r) => r.key));
      const more = (await read(undefined, RECENT_MIN)).filter((r) => !have.has(r.key));
      rows = [...rows, ...more.slice(0, RECENT_MIN - rows.length - due.length)];
    }
    return { rows: merge(rows), total, page: null, pages: Math.max(1, Math.ceil(total / TRANSACTIONS_PER_PAGE)) };
  }
  const pages = Math.max(1, Math.ceil(total / TRANSACTIONS_PER_PAGE));
  const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  // Pending awards are few and recent: merge them with the newest rows up to this page's end.
  const rows = merge(await read(undefined, p * TRANSACTIONS_PER_PAGE));
  return { rows: rows.slice((p - 1) * TRANSACTIONS_PER_PAGE, p * TRANSACTIONS_PER_PAGE), total, page: p, pages };
}
