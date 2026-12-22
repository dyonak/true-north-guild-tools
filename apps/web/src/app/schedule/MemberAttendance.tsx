import { archiveTime, attendanceWorth, dkpVisible, type EventView } from "@tn/core";
import { AttendanceGrid } from "@/components/AttendanceGrid";
import { SubTabs } from "@/components/SubTabs";
import { LocalTime } from "@/components/LocalTime";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";
import { MemberRsvps } from "./MemberRsvps";

/**
 * Who was at each checkpoint, the viewer's own row first and theirs to change
 * until the event is archived. After that, a plain table of the DKP recorded.
 */
export async function CheckpointGrid({ view, viewer }: { view: EventView; viewer: Viewer }) {
  const { event: ev, ticks } = view;
  const { discordId, guild, access } = viewer;
  const editable = ev.status === "live" || ev.status === "closed";
  const worth = dkpVisible(guild, access) ? await scoped((db) => attendanceWorth(db, ev)) : null;

  const people = new Map<string, { name: string; ticks: number[] }>([[discordId, { name: viewer.name, ticks: [] }]]);
  for (const t of ticks) {
    for (const a of t.attendees) {
      const p = people.get(a.memberId) ?? { name: a.name, ticks: [] };
      p.ticks.push(t.id);
      people.set(a.memberId, p);
    }
  }
  // The final record lists only people who were there.
  if (ev.status === "archived" && !people.get(discordId)?.ticks.length) people.delete(discordId);
  const rows = [...people]
    .map(([memberId, p]) => ({ memberId, ...p, hand: worth?.hand[memberId] ?? 0, recorded: worth?.recorded ? (worth.recorded[memberId] ?? {}) : null }))
    .sort((a, b) => Number(b.memberId === discordId) - Number(a.memberId === discordId) || a.name.localeCompare(b.name));

  return ticks.length ? (
    <>
      <AttendanceGrid
        eventId={ev.id}
        me={discordId}
        editable={editable}
        checks={ticks.map((t) => ({ id: t.id, label: t.label, worth: worth?.ticks[t.id] ?? 0 }))}
        everyone={worth?.everyone ?? []}
        showWorth={!!worth}
        rows={rows}
      />
      {editable ? (
        <p className="muted small">
          Tick each checkpoint you were at. You can change yours until the event is archived, <LocalTime iso={archiveTime(ev, guild.settings).toISOString()} />.
          {worth ? " DKP counts once it's archived." : ""}
        </p>
      ) : (
        <p className="muted small">The event is archived, so its attendance is final.</p>
      )}
    </>
  ) : (
    <p className="muted">{ev.status === "archived" ? "No attendance was taken." : "Attendance is taken from voice when the event starts, then every hour."}</p>
  );
}

/** RSVPs, and once the event starts, its checkpoints. */
export function MemberAttendance({ view, viewer }: { view: EventView; viewer: Viewer }) {
  const started = view.event.status !== "scheduled";
  const dkpOn = dkpVisible(viewer.guild, viewer.access);
  return (
    <>
      <h2>Attendance</h2>
      <div className="panel">
        <SubTabs
          label="Attendance"
          initial={started ? "checks" : "rsvp"}
          tabs={[
            { key: "rsvp", label: "RSVP", content: <MemberRsvps view={view} /> },
            // No points wording for people who can't see points yet.
            ...(started ? [{ key: "checks", label: dkpOn ? "DKP" : "Checkpoints", content: <CheckpointGrid view={view} viewer={viewer} /> }] : []),
          ]}
        />
      </div>
    </>
  );
}
