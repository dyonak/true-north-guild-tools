import "server-only";
import { UserError, type CustomRole, type RoleSlot } from "@tn/core";
import { str } from "./action";

/** Reads slot.<groupId>.required / .allowed fields. */
export function readRoleSlots(fd: FormData): RoleSlot[] {
  const out = new Map<number, RoleSlot>();
  for (const [key, raw] of fd.entries()) {
    const m = /^slot\.(\d+)\.(required|allowed)$/.exec(key);
    if (!m || typeof raw !== "string") continue;
    const groupId = Number(m[1]);
    const slot = out.get(groupId) ?? { groupId, required: 0, allowed: null };
    const v = raw.trim();
    if (v !== "") {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new UserError("Role counts must be whole numbers.");
      if (m[2] === "required") slot.required = n;
      else slot.allowed = n;
    }
    out.set(groupId, slot);
  }
  return [...out.values()];
}

/** Reads the optional mobId field (blank = no mob). */
export function readMobId(fd: FormData): number | null {
  const v = str(fd, "mobId");
  return v ? Number(v) : null;
}

export function readCap(fd: FormData): number | null {
  const v = str(fd, "signupCap");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UserError("The signup cap must be a whole number.");
  return n;
}

/** Reads the optional minLevel field (blank = no minimum). */
export function readMinLevel(fd: FormData): number | null {
  const v = str(fd, "minLevel");
  return v ? Number(v) : null;
}

/** Reads the optional maxLevel field: the top of a no-DKP event's level range. */
export function readMaxLevel(fd: FormData): number | null {
  const v = str(fd, "maxLevel");
  return v ? Number(v) : null;
}

/** Reads the optional reminderMinutes field (blank = the server's setting). */
export function readReminder(fd: FormData): number | null {
  const v = str(fd, "reminderMinutes");
  if (!v) return null;
  const n = Number(v);
  if (!Number.isInteger(n)) throw new UserError("The reminder must be a whole number of minutes.");
  return n;
}

/** Reads custom.<i>.* fields; undefined when the form had no custom roles section. */
export function readCustomRoles(fd: FormData): CustomRole[] | undefined {
  if (fd.get("customRoles") === null) return undefined;
  const rows = new Map<number, CustomRole>();
  for (const [key, raw] of fd.entries()) {
    const m = /^custom\.(\d+)\.(id|name|required|allowed|class)$/.exec(key);
    if (!m || typeof raw !== "string") continue;
    const i = Number(m[1]);
    const row = rows.get(i) ?? { id: null, name: "", classIds: [], required: 0, allowed: null };
    const v = raw.trim();
    if (m[2] === "id") row.id = v ? Number(v) : null;
    else if (m[2] === "name") row.name = v;
    else if (m[2] === "class") row.classIds.push(Number(v));
    else if (v !== "") {
      const n = Number(v);
      if (!Number.isInteger(n)) throw new UserError("Role counts must be whole numbers.");
      if (m[2] === "required") row.required = n;
      else row.allowed = n;
    }
    rows.set(i, row);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, r]) => r);
}

/** Reads override.<classId> = groupId fields (blank = use Taxonomy). */
export function readGroupOverrides(fd: FormData): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, raw] of fd.entries()) {
    const m = /^override\.(\d+)$/.exec(key);
    if (m && typeof raw === "string" && raw) out[m[1]!] = Number(raw);
  }
  return out;
}
