/**
 * Low-level helpers for the points ledger (dkp_ledger). The ledger is
 * append-only: a correction is always a new row, never an edit.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { characters, dkpLedger, members, type Tx } from "@tn/db";
import { recordAudit, type Actor } from "./audit";

export type LedgerRow = typeof dkpLedger.$inferSelect;
export type LedgerInsert = typeof dkpLedger.$inferInsert;

/**
 * Writes rows that cancel the net of every ledger row matching `where`, one
 * row per member, character, payout type, checkpoint and item, so totals by
 * any of those come back to zero. Returns the rows it wrote.
 */
export async function reverseNet(tx: Tx, where: SQL, extra: { note: string; createdBy: string | null; label?: string }) {
  const groups = await tx
    .select({
      memberId: dkpLedger.memberId,
      characterId: dkpLedger.characterId,
      eventId: dkpLedger.eventId,
      payoutTypeId: dkpLedger.payoutTypeId,
      tickId: dkpLedger.tickId,
      lootId: dkpLedger.lootId,
      label: sql<string | null>`max(${dkpLedger.label})`,
      total: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int`,
    })
    .from(dkpLedger)
    .where(where)
    .groupBy(dkpLedger.memberId, dkpLedger.characterId, dkpLedger.eventId, dkpLedger.payoutTypeId, dkpLedger.tickId, dkpLedger.lootId);
  const rows: LedgerInsert[] = groups
    .filter((g) => g.total !== 0)
    .map((g) => ({
      memberId: g.memberId,
      characterId: g.characterId,
      eventId: g.eventId,
      payoutTypeId: g.payoutTypeId,
      tickId: g.tickId,
      lootId: g.lootId,
      amount: -g.total,
      reason: "reversal" as const,
      label: extra.label ?? g.label,
      note: extra.note,
      createdBy: extra.createdBy,
    }));
  return rows.length ? tx.insert(dkpLedger).values(rows).returning() : [];
}

/** Rows that are spending: item costs, and refunds of them (which point at the cost they cancel). */
export const isSpend = sql`(${dkpLedger.reason} = 'item_purchase' or (${dkpLedger.reason} = 'reversal' and exists (select 1 from dkp_ledger p where p.id = ${dkpLedger.reversesId} and p.reason = 'item_purchase')))`;

/**
 * Rows that count toward balances: points from archived events, and points
 * given outside an event (/dkp adjust). An event's awards, hand awards and
 * item costs start counting when it is archived. Nothing from an event that
 * started before DKP did ever counts.
 */
export const isCounted = sql`(${dkpLedger.eventId} is null or exists (select 1 from events ce where ce.id = ${dkpLedger.eventId} and ce.status = 'archived' and not ce.before_dkp_start))`;

/** Refunds item costs not refunded yet, each with a row pointing at the cost it cancels. Returns the rows written. */
export async function refundPurchases(tx: Tx, where: SQL, extra: { note: string; createdBy: string | null }) {
  const open = await tx
    .select()
    .from(dkpLedger)
    .where(and(where, eq(dkpLedger.reason, "item_purchase"), sql`not exists (select 1 from dkp_ledger r where r.reverses_id = ${dkpLedger.id})`));
  if (!open.length) return [];
  return tx
    .insert(dkpLedger)
    .values(
      open.map((p) => ({
        memberId: p.memberId,
        characterId: p.characterId,
        eventId: p.eventId,
        lootId: p.lootId,
        amount: -p.amount,
        reason: "reversal" as const,
        reversesId: p.id,
        label: p.label,
        note: extra.note,
        createdBy: extra.createdBy,
      })),
    )
    .returning();
}

/** Cancels everything an event awarded or charged (used when the event is deleted), one audit entry per row. */
export async function reverseEventLedger(tx: Tx, eventId: number, title: string, actor: Actor) {
  const note = `${title} was deleted`;
  const refunds = await refundPurchases(tx, eq(dkpLedger.eventId, eventId), { note, createdBy: actor.discordId });
  const rest = await reverseNet(tx, and(eq(dkpLedger.eventId, eventId), sql`not ${isSpend}`)!, { note, createdBy: actor.discordId });
  await auditLedgerRows(tx, actor, [...refunds, ...rest], { action: "dkp.reversed", context: title });
  return refunds.length + rest.length;
}

/** Looks up display names for audit lines: the character's name, else the member's. */
export async function ledgerNames(tx: Tx, rows: Pick<LedgerRow, "memberId" | "characterId">[]) {
  const memberIds = [...new Set(rows.map((r) => r.memberId))];
  const characterIds = [...new Set(rows.map((r) => r.characterId).filter((c): c is number => c !== null))];
  const ms = memberIds.length ? await tx.select({ id: members.discordId, name: members.displayName }).from(members).where(inArray(members.discordId, memberIds)) : [];
  const cs = characterIds.length ? await tx.select({ id: characters.id, name: characters.name }).from(characters).where(inArray(characters.id, characterIds)) : [];
  const m = new Map(ms.map((r) => [r.id, r.name]));
  const c = new Map(cs.map((r) => [r.id, r.name]));
  return (r: Pick<LedgerRow, "memberId" | "characterId">) => (r.characterId !== null && c.get(r.characterId)) || m.get(r.memberId) || r.memberId;
}

/** One audit entry (type dkp) per ledger row: "<context>: +5 to Thorn (On time) · note". */
export async function auditLedgerRows(tx: Tx, actor: Actor, rows: LedgerRow[], opts: { action: string; context: string }) {
  if (!rows.length) return;
  const name = await ledgerNames(tx, rows);
  for (const r of rows) {
    await recordAudit(tx, actor, {
      type: "dkp",
      action: opts.action,
      summary: `${opts.context}: ${r.amount > 0 ? `+${r.amount} to` : `${r.amount} from`} ${name(r)} (${r.label ?? "points"})${r.note ? ` · ${r.note}` : ""}`,
      entityType: "dkp_ledger",
      entityId: r.id,
      after: { eventId: r.eventId, memberId: r.memberId, characterId: r.characterId, amount: r.amount, reason: r.reason, label: r.label, payoutTypeId: r.payoutTypeId, tickId: r.tickId, lootId: r.lootId, reversesId: r.reversesId },
    });
  }
}

/**
 * One audit entry (type dkp) per character for an event's automatic awards:
 * "<event> (<date>): +25 to Thorn". The ledger keeps a row per checkpoint; the feed
 * only says each character's total, so an archived raid isn't a line per checkpoint.
 */
export async function auditEventAwards(tx: Tx, actor: Actor, rows: LedgerRow[], opts: { eventId: number; context: string }) {
  if (!rows.length) return;
  const name = await ledgerNames(tx, rows);
  const groups = new Map<string, { first: LedgerRow; amount: number; ledgerIds: number[] }>();
  for (const r of rows) {
    const k = `${r.memberId}|${r.characterId ?? "-"}`;
    const g = groups.get(k) ?? { first: r, amount: 0, ledgerIds: [] };
    g.amount += r.amount;
    g.ledgerIds.push(r.id);
    groups.set(k, g);
  }
  for (const g of groups.values()) {
    // Changes that cancel out leave the character's total as it was: nothing to say.
    if (!g.amount) continue;
    await recordAudit(tx, actor, {
      type: "dkp",
      action: "dkp.award",
      summary: `${opts.context}: ${g.amount > 0 ? `+${g.amount} to` : `${g.amount} from`} ${name(g.first)}`,
      entityType: "event",
      entityId: opts.eventId,
      after: { eventId: opts.eventId, memberId: g.first.memberId, characterId: g.first.characterId, amount: g.amount, ledgerIds: g.ledgerIds },
    });
  }
}
