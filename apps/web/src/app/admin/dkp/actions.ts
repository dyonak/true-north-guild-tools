"use server";

import { savePayoutType, saveEventTypePayouts, saveMobPayoutValues, saveMobTracking, setPayoutTypeActive, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireDkpValues } from "@/lib/viewer";
import { scoped } from "@/lib/site";

/** "" → null (use the default); anything else must be a whole number. */
function amount(raw: string | undefined, what: string): number | null {
  if (raw === undefined || raw === "") return null;
  const n = Number(raw);
  if (!Number.isInteger(n)) throw new UserError(`${what} must be a whole number.`);
  return n;
}

export async function savePayoutTypeAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const id = str(fd, "id");
    const row = await scoped((db) =>
      savePayoutType(db, v.actor, v.guild, id ? Number(id) : null, {
        name: str(fd, "name") ?? "",
        trigger: str(fd, "trigger") ?? "",
        recipients: str(fd, "recipients") ?? "",
      }),
    );
    return id ? "Saved." : `Added ${row.name}.`;
  }, ["/admin"]);
}

export async function setPayoutTypeActiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const active = str(fd, "active") === "1";
    await scoped((db) => setPayoutTypeActive(db, v.actor, v.guild, Number(str(fd, "id")), active));
    return active ? "Restored." : "Retired.";
  }, ["/admin"]);
}

/** One event type's row in General: a checkbox per payout (applies) and an amount (blank = the payout's default). */
export async function saveEventTypePayoutsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const typeId = Number(str(fd, "typeId"));
    const entries = fd
      .getAll("applies")
      .map((x) => Number(x))
      .filter(Number.isInteger)
      .map((payoutTypeId) => ({ payoutTypeId, amount: amount(str(fd, `amount.${payoutTypeId}`), "Each amount") }));
    const r = await scoped((db) => saveEventTypePayouts(db, v.actor, v.guild, typeId, entries));
    return r.changed ? "Saved." : "No changes.";
  }, ["/admin"]);
}

/** One raid mob's grid: inputs named v.<eventTypeId>.<payoutTypeId> (blank = the event type's default), plus tracking (per hour, blank = 0). */
export async function saveMobValuesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const mobId = Number(str(fd, "mobId"));
    const entries: { eventTypeId: number; payoutTypeId: number; amount: number | null }[] = [];
    for (const [key, raw] of fd.entries()) {
      const m = /^v\.(\d+)\.(\d+)$/.exec(key);
      if (!m || typeof raw !== "string") continue;
      entries.push({ eventTypeId: Number(m[1]), payoutTypeId: Number(m[2]), amount: amount(raw.trim(), "Each value") });
    }
    const tracking = fd.has("tracking") ? amount((str(fd, "tracking") ?? "").trim(), "The tracking value") : undefined;
    const changed = await scoped(async (db) => {
      const r = entries.length ? await saveMobPayoutValues(db, v.actor, v.guild, mobId, entries) : { changed: 0 };
      const t = tracking !== undefined ? await saveMobTracking(db, v.actor, v.guild, mobId, tracking) : { changed: 0 };
      return r.changed + t.changed;
    });
    return changed ? "Saved." : "No changes.";
  }, ["/admin"]);
}
