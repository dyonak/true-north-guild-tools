/**
 * The values shown on the DKP Guide page: what each event type and raid mob
 * pays right now, read from what officers set in Admin > DKP Values.
 */
import type { PayoutTrigger, Tx } from "@tn/db";
import { amountFor, currentValues, ensureFixedPayoutTypes, listPayoutTypes, SINGLE_AWARD_TRIGGERS } from "./dkp";
import { hasSpawnWindow, listHourlyRoleMobValues, listHourlyRoles, roleIcon } from "./hourly-roles";
import { listEventTypes } from "./event-taxonomy";
import { listMobs } from "./mobs";

export interface GuideColumn {
  id: number;
  name: string;
  trigger: PayoutTrigger;
}

/** One amount in a table. `own` = the mob's own value, not the event type's. */
export interface GuideAmount {
  amount: number;
  own: boolean;
}

export interface GuideEventType {
  id: number;
  name: string;
  description: string | null;
  /** Events of this type can be for a raid mob, whose own values then apply. */
  mobSpecific: boolean;
  /** Payout id → what the type pays (0 = it doesn't pay). */
  amounts: Record<number, number>;
}

export interface GuideMobTable {
  typeId: number;
  typeName: string;
  columns: GuideColumn[];
  /** Only mobs that pay something. Payout id → amount; a payout the mob can't earn is left out. */
  mobs: { id: number; name: string; amounts: Record<number, GuideAmount> }[];
}

export interface GuideHourlyRole {
  id: number;
  name: string;
  perHour: number;
  maxMinutes: number | null;
  maxCount: number | null;
  requiresMob: boolean;
  windowOnly: boolean;
  icon: string;
  /** Mobs whose own rate or limits differ from the role's: only the values that differ are set. */
  mobs: { id: number; name: string; perHour?: number; maxMinutes?: number; maxCount?: number }[];
}

export interface DkpGuideValues {
  columns: GuideColumn[];
  eventTypes: GuideEventType[];
  mobTables: GuideMobTable[];
  /** The hourly roles that are switched on, each with the mobs that have their own rate (roles that can be set per mob). */
  hourlyRoles: GuideHourlyRole[];
}

export async function dkpGuideValues(db: Tx): Promise<DkpGuideValues> {
  // Event types that don't award DKP have no values to show.
  // The payouts' current names and list (No Kill), also before anyone opens DKP Values.
  await ensureFixedPayoutTypes(db);
  const [payouts, types, raidMobs] = await Promise.all([listPayoutTypes(db), listEventTypes(db).then((all) => all.filter((t) => t.awardsDkp)), listMobs(db, { kind: "raid" })]);
  const [roles, roleValues] = [await listHourlyRoles(db, { enabledOnly: true }), await listHourlyRoleMobValues(db)];
  // The same reading an event takes when it starts, so the page can't disagree with what gets paid.
  const snaps = await Promise.all(
    types.map(async (type) => {
      const snap = await currentValues(db, type.id);
      // A single award raid pays Kill or No Kill only, whatever other values its type still holds.
      return { type, snap: type.singleAward ? { ...snap, payouts: snap.payouts.filter((p) => SINGLE_AWARD_TRIGGERS.includes(p.trigger)) } : snap };
    }),
  );
  const paying = new Set(snaps.flatMap(({ snap }) => snap.payouts.filter((p) => p.amount > 0).map((p) => p.id)));
  const column = (p: GuideColumn): GuideColumn => ({ id: p.id, name: p.name, trigger: p.trigger });

  const mobTables = snaps
    .filter(({ type, snap }) => type.mobSpecific && snap.payouts.length > 0)
    .map(({ type, snap }) => {
      const rows = raidMobs.map((mob) => ({
        id: mob.id,
        name: mob.name,
        amounts: Object.fromEntries(
          snap.payouts
            .map((p) => [p.id, { amount: amountFor(snap, p, mob.id), own: snap.mobs[String(mob.id)]?.[String(p.id)] !== undefined }]),
        ) as Record<number, GuideAmount>,
      })).filter((r) => Object.values(r.amounts).some((a) => a.amount > 0));
      const columns = snap.payouts.filter((p) => rows.some((r) => (r.amounts[p.id]?.amount ?? 0) > 0)).map(column);
      return { typeId: type.id, typeName: type.name, columns, mobs: rows };
    })
    .filter((t) => t.columns.length > 0);

  return {
    columns: payouts.filter((p) => paying.has(p.id)).map(column),
    eventTypes: snaps.map(({ type, snap }) => ({
      id: type.id,
      name: type.name,
      description: type.description,
      mobSpecific: type.mobSpecific,
      amounts: Object.fromEntries(snap.payouts.map((p) => [p.id, p.amount])),
    })),
    mobTables,
    hourlyRoles: roles.map((r) => ({
      id: r.id,
      name: r.name,
      perHour: r.perHour ?? 0,
      maxMinutes: r.maxMinutes,
      maxCount: r.maxCount,
      requiresMob: r.requiresMob,
      windowOnly: r.windowOnly,
      icon: roleIcon(r),
      mobs: r.mobOverride
        ? raidMobs.flatMap((m) => {
            const own = roleValues.find((v) => v.roleId === r.id && v.mobId === m.id);
            if (!own || own.disabled || (r.windowOnly && !hasSpawnWindow(m))) return [];
            const diff = {
              ...(own.perHour !== null && own.perHour !== (r.perHour ?? 0) ? { perHour: own.perHour } : {}),
              ...(own.maxMinutes !== null && own.maxMinutes !== r.maxMinutes ? { maxMinutes: own.maxMinutes } : {}),
              ...(own.maxCount !== null && own.maxCount !== r.maxCount ? { maxCount: own.maxCount } : {}),
            };
            return Object.keys(diff).length ? [{ id: m.id, name: m.name, ...diff }] : [];
          })
        : [],
    })),
  };
}
