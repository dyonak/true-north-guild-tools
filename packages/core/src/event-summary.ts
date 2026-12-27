import { rollingAttendance, type EventView, type SignupView } from "./events";
import { formatDateTime } from "./format";

/** Signups grouped by role, in role order, with the ungrouped ones last. */
export function signupsByRole(view: EventView) {
  const going = view.signups.filter((s) => s.status === "going" && !s.waitlisted);
  const roles = view.groups
    .filter((g) => g.active || going.some((s) => s.groupId === g.id))
    .map((g) => {
      const slot = view.slots.find((s) => s.groupId === g.id);
      return { group: g, slot, signups: going.filter((s) => s.groupId === g.id) };
    });
  const other = going.filter((s) => s.groupId === null || !view.groups.some((g) => g.id === s.groupId));
  return {
    roles,
    other,
    going,
    waitlist: view.signups.filter((s) => s.status === "going" && s.waitlisted),
    tentative: view.signups.filter((s) => s.status === "tentative"),
    declined: view.signups.filter((s) => s.status === "declined"),
  };
}

export function signupLabel(s: SignupView) {
  return s.characterName ? `${s.characterName}${s.className ? ` (${s.className})` : ""}` : s.memberName;
}

/**
 * The text record posted to the archive channel when an event's channel is
 * removed. Returned as chunks that each fit in one Discord message.
 */
export function eventSynopsis(view: EventView, timezone: string, opts: { cancelled?: boolean } = {}): string[] {
  const ev = view.event;
  const by = signupsByRole(view);
  const lines: string[] = [];
  lines.push(`## ${ev.title}${opts.cancelled ? " (cancelled)" : ""}`);
  lines.push(`${formatDateTime(ev.startAt, timezone)} (${timezone})${view.typeName ? ` · ${view.typeName}` : ""}`);
  if (ev.description) lines.push(ev.description);
  lines.push("");
  lines.push(`**Signups** (${by.going.length} going${by.tentative.length ? `, ${by.tentative.length} tentative` : ""})`);
  for (const r of by.roles) {
    if (!r.signups.length && !r.slot) continue;
    const need = r.slot ? ` ${r.signups.length}/${r.slot.allowed ?? r.slot.required}` : ` ${r.signups.length}`;
    lines.push(`- ${r.group.name}${need}: ${r.signups.map(signupLabel).join(", ") || "none"}`);
  }
  if (by.other.length) lines.push(`- No role: ${by.other.map(signupLabel).join(", ")}`);
  if (by.waitlist.length) lines.push(`- Waitlist: ${by.waitlist.map(signupLabel).join(", ")}`);
  if (by.tentative.length) lines.push(`- Tentative: ${by.tentative.map(signupLabel).join(", ")}`);
  if (!opts.cancelled) {
    lines.push("");
    lines.push("**Attendance**");
    if (!view.ticks.length) lines.push("No attendance was taken.");
    // A single award raid has one attendance list.
    const there = view.event.singleAward && view.ticks.length ? rollingAttendance(view.ticks) : null;
    if (there) lines.push(`- ${there.length}: ${there.map((a) => a.name).join(", ") || "nobody"}`);
    for (const t of there ? [] : view.ticks) {
      lines.push(`- ${t.label} (${formatDateTime(t.takenAt, timezone)}), ${t.attendees.length}: ${t.attendees.map((a) => a.name).join(", ") || "nobody"}`);
    }
    lines.push("");
    lines.push("**Loot**");
    if (!view.loot?.length) lines.push("No items recorded.");
    for (const l of view.loot ?? []) lines.push(`- ${l.url ? `[${l.name}](<${l.url}>)` : l.name}${l.characterName ? ` → ${l.characterName}` : ""}`);
  }
  return chunk(lines, 1900);
}

function chunk(lines: string[], max: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const raw of lines) {
    // A single very long line (a big attendance list) is split on commas.
    const pieces = raw.length > max ? raw.match(new RegExp(`.{1,${max}}(,|$)`, "g")) ?? [raw] : [raw];
    for (const line of pieces) {
      if (cur.length + line.length + 1 > max) {
        out.push(cur);
        cur = "";
      }
      cur += (cur ? "\n" : "") + line;
    }
  }
  if (cur.trim()) out.push(cur);
  return out;
}
