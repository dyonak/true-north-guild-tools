import { archiveTime, attendanceWorth, dkpVisible, type EventView } from "@tn/core";
import { AttendanceGrid } from "@/components/AttendanceGrid";
import { LocalTime } from "@/components/LocalTime";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";

/** Who was at each checkpoint of an event. The viewer's own row is first, and theirs to change until the event is archived. */
export async function MemberAttendance({ view, viewer }: { view: EventView; viewer: Viewer }) {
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
  const rows = [...people]
    .map(([memberId, p]) => ({ memberId, ...p, hand: worth?.hand[memberId] ?? 0 }))
    .sort((a, b) => Number(b.memberId === discordId) - Number(a.memberId === discordId) || a.name.localeCompare(b.name));

  return (
    <>
      <h2>Attendance</h2>
      <div className="panel">
        {ticks.length ? (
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
        )}
      </div>
    </>
  );
}
