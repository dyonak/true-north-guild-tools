/**
 * The start of DKP (Dustin, 2026-12-28): "Nothing should be earned and all
 * pending dkp should be zero'd out at launch time. Only events scheduled after
 * the switch is flipped should pay anything."
 *
 * Saving Settings stamps dkp.startAt the first time the DKP feature goes to
 * Everyone. applyDkpStart then does the one-time work, in the guild's own data:
 * - every event that awards DKP and starts before that moment is marked
 *   beforeDkpStart: it pays nothing when it archives, shows nothing pending,
 *   and none of its ledger rows (awards, hand awards, item costs) count;
 * - everything earned outside events before then (hourly roles, /dkp adjust,
 *   decay) is cancelled with one row per character, so every balance is zero.
 * An event that starts at or after the moment pays as usual when it archives,
 * also one that was already on the calendar. Hourly role time counts from the
 * moment on (hourly-roles.ts closeSession).
 *
 * Which events pay hangs on one condition, `startedBefore` below.
 */
import { and, eq, isNull, lt, sql } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { dkpLedger, events, settings as settingsTable, type Tx } from "@tn/db";
import { recordAudit, SYSTEM_ACTOR } from "./audit";
import { formatDateTime } from "./format";

export const DKP_START_STATE_KEY = "dkp_start.state";
export const DKP_START_LABEL = "DKP start";
interface DkpStartState {
  /** The dkp.startAt this guild's data was last brought in line with. */
  appliedFor?: string;
}
type StartGuild = { settings: { dkp: Pick<GuildSettings["dkp"], "startAt"> }; timezone: string };

/** The events that don't pay: the ones that start before DKP does. */
const startedBefore = (at: Date) => lt(events.startAt, at);

/**
 * Zeroes DKP as of the guild's dkp.startAt, once. Safe to call as often as you
 * like, from any process: the database remembers that it was done. Returns
 * what it did, or null when there was nothing to do.
 */
export async function applyDkpStart(db: Tx, guild: StartGuild) {
  const startAt = guild.settings.dkp.startAt;
  if (!startAt) return null;
  const [seen] = await db.select().from(settingsTable).where(eq(settingsTable.key, DKP_START_STATE_KEY));
  if ((seen?.value as DkpStartState | undefined)?.appliedFor === startAt) return null;
  return db.transaction(async (tx) => {
    // Make sure the row exists, then lock it: two runners can't both zero the balances.
    await tx.insert(settingsTable).values({ key: DKP_START_STATE_KEY, value: {} }).onConflictDoNothing();
    const [row] = await tx.select().from(settingsTable).where(eq(settingsTable.key, DKP_START_STATE_KEY)).for("update");
    if ((row?.value as DkpStartState | undefined)?.appliedFor === startAt) return null;
    const at = new Date(startAt);

    const marked = await tx
      .update(events)
      .set({ beforeDkpStart: true, panelDirtyAt: new Date() })
      .where(and(eq(events.awardsDkp, true), eq(events.beforeDkpStart, false), startedBefore(at)))
      .returning({ id: events.id });

    // What's left counting is everything outside events: cancel it per member and character.
    const earlier = await tx
      .select({ memberId: dkpLedger.memberId, characterId: dkpLedger.characterId, total: sql<number>`coalesce(sum(${dkpLedger.amount}), 0)::int` })
      .from(dkpLedger)
      .where(and(isNull(dkpLedger.eventId), lt(dkpLedger.createdAt, at)))
      .groupBy(dkpLedger.memberId, dkpLedger.characterId);
    const writes = earlier
      .filter((e) => e.total !== 0)
      .map((e) => ({ memberId: e.memberId, characterId: e.characterId, amount: -e.total, reason: "manual" as const, label: DKP_START_LABEL, note: "Balance from before DKP started", createdAt: at }));
    if (writes.length) await tx.insert(dkpLedger).values(writes);

    await tx.update(settingsTable).set({ value: { appliedFor: startAt } satisfies DkpStartState, updatedAt: new Date() }).where(eq(settingsTable.key, DKP_START_STATE_KEY));
    const members = new Set(writes.map((w) => w.memberId)).size;
    await recordAudit(tx, SYSTEM_ACTOR, {
      type: "dkp",
      action: "dkp.started",
      summary: `DKP started ${formatDateTime(at, guild.timezone)}: ${members} ${members === 1 ? "balance" : "balances"} set to zero, and ${marked.length} earlier ${marked.length === 1 ? "event pays" : "events pay"} nothing. Events that start from then on pay as usual.`,
      entityType: "guild",
      after: { startAt, events: marked.length, members },
    });
    return { at, events: marked.length, members };
  });
}
