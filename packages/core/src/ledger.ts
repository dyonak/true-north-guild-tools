/**
 * Low-level helpers for the points ledger (dkp_ledger). The ledger is
 * append-only: a correction is always a new row, never an edit.
 */
import { and, eq, sql, type SQL } from "drizzle-orm";
import { dkpLedger, type Tx } from "@tn/db";

export type LedgerRow = typeof dkpLedger.$inferSelect;
export type LedgerInsert = typeof dkpLedger.$inferInsert;

/**
 * Writes rows that cancel the net of every ledger row matching `where`, one
 * row per member, character, payout type, checkpoint and item, so totals by
 * any of those come back to zero. Returns how many rows it wrote.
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
  if (rows.length) await tx.insert(dkpLedger).values(rows);
  return rows.length;
}

/** Rows that are spending: item costs, and refunds of them (which point at the cost they cancel). */
export const isSpend = sql`(${dkpLedger.reason} = 'item_purchase' or (${dkpLedger.reason} = 'reversal' and exists (select 1 from dkp_ledger p where p.id = ${dkpLedger.reversesId} and p.reason = 'item_purchase')))`;

/** Refunds item costs not refunded yet, each with a row pointing at the cost it cancels. Returns how many. */
export async function refundPurchases(tx: Tx, where: SQL, extra: { note: string; createdBy: string | null }) {
  const open = await tx
    .select()
    .from(dkpLedger)
    .where(and(where, eq(dkpLedger.reason, "item_purchase"), sql`not exists (select 1 from dkp_ledger r where r.reverses_id = ${dkpLedger.id})`));
  if (open.length) {
    await tx.insert(dkpLedger).values(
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
    );
  }
  return open.length;
}

/** Cancels everything an event awarded or charged (used when the event is deleted). */
export async function reverseEventLedger(tx: Tx, eventId: number, title: string, createdBy: string | null) {
  const note = `${title} was deleted`;
  const refunds = await refundPurchases(tx, eq(dkpLedger.eventId, eventId), { note, createdBy });
  const rest = await reverseNet(tx, and(eq(dkpLedger.eventId, eventId), sql`not ${isSpend}`)!, { note, createdBy });
  return refunds + rest;
}
