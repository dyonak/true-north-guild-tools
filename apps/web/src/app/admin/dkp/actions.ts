"use server";

import { removeHourlyRole, saveEventTypePayouts, saveHourlyRole, saveMobHourlyRoleValues, saveMobPayoutValues, setHourlyRoleEnabled, UserError, type MobRoleValuesInput } from "@tn/core";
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

/**
 * The General grid: for each event type (typeId, repeated), checkboxes
 * applies.<typeId> = payout id, and amounts amount.<typeId>.<payoutId> (blank = 0).
 */
export async function saveEventTypePayoutsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const typeIds = fd.getAll("typeId").map((x) => Number(x)).filter(Number.isInteger);
    const changed = await scoped(async (db) => {
      let n = 0;
      for (const typeId of typeIds) {
        const entries = fd
          .getAll(`applies.${typeId}`)
          .map((x) => Number(x))
          .filter(Number.isInteger)
          .map((payoutTypeId) => ({ payoutTypeId, amount: amount(str(fd, `amount.${typeId}.${payoutTypeId}`), "Each amount") }));
        n += (await saveEventTypePayouts(db, v.actor, v.guild, typeId, entries)).changed;
      }
      return n;
    });
    return changed ? "Saved." : "No changes.";
  }, ["/admin"]);
}

/** "" → null; anything else must be a number (halves are fine: max time in hours). */
function decimal(raw: string | undefined, what: string): number | null {
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new UserError(`${what} must be a number.`);
  return n;
}

/**
 * One raid mob's grid: inputs named v.<eventTypeId>.<payoutTypeId> (blank = the event type's default), plus, for each
 * hourly role that can be set per mob (hrRole = its id, repeated): hr.<roleId>.perHour, .maxHours, .maxCount,
 * .instructions (blank = the role's) and .off (the role is switched off for this mob).
 */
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
    const roles: MobRoleValuesInput[] = fd
      .getAll("hrRole")
      .map((x) => Number(x))
      .filter(Number.isInteger)
      .map((roleId) => ({
        roleId,
        perHour: amount((str(fd, `hr.${roleId}.perHour`) ?? "").trim(), "DKP per hour"),
        maxHours: decimal(str(fd, `hr.${roleId}.maxHours`), "Max time"),
        maxCount: amount((str(fd, `hr.${roleId}.maxCount`) ?? "").trim(), "Max in role"),
        instructions: str(fd, `hr.${roleId}.instructions`) ?? null,
        disabled: fd.has(`hr.${roleId}.off`),
      }));
    const changed = await scoped(async (db) => {
      const r = entries.length ? await saveMobPayoutValues(db, v.actor, v.guild, mobId, entries) : { changed: 0 };
      const t = roles.length ? await saveMobHourlyRoleValues(db, v.actor, v.guild, mobId, roles) : { changed: 0 };
      return r.changed + t.changed;
    });
    return changed ? "Saved." : "No changes.";
  }, ["/admin", "/schedule", "/dkp"]);
}

/** Hourly Roles: adds a role (no roleId) or saves one's settings. */
export async function saveHourlyRoleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const id = str(fd, "roleId");
    const r = await scoped((db) =>
      saveHourlyRole(db, v.actor, v.guild, {
        id: id ? Number(id) : undefined,
        name: str(fd, "name") ?? "",
        icon: str(fd, "icon") ?? null,
        perHour: amount((str(fd, "perHour") ?? "").trim(), "DKP per hour"),
        maxHours: decimal(str(fd, "maxHours"), "Max time"),
        maxCount: amount((str(fd, "maxCount") ?? "").trim(), "Max in role"),
        mobOverride: fd.has("mobOverride"),
        requiresMob: fd.has("requiresMob"),
        windowOnly: fd.has("windowOnly"),
        instructions: str(fd, "instructions") ?? null,
      }),
    );
    return r.created ? `Added ${r.role.name}.` : r.changed ? "Saved." : "No changes.";
  }, ["/admin", "/schedule", "/dkp"]);
}

/** Hourly Roles: the on/off switch. Switching off signs out everyone in the role. */
export async function toggleHourlyRoleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const on = str(fd, "enabled") === "1";
    const r = await scoped((db) => setHourlyRoleEnabled(db, v.actor, v.guild, Number(str(fd, "roleId")), on));
    return `${r.role.name} is switched ${on ? "on" : "off"}.${r.closed.length ? ` Signed out: ${r.closed.map((c) => c.memberName).join(", ")}.` : ""}`;
  }, ["/admin", "/schedule", "/dkp"]);
}

export async function removeHourlyRoleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpValues();
    const r = await scoped((db) => removeHourlyRole(db, v.actor, v.guild, Number(str(fd, "roleId"))));
    return `Removed ${r.role.name}.`;
  }, ["/admin", "/schedule", "/dkp"]);
}
