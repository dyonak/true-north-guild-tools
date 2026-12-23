import { archiveTime, attendanceWorth, dkpVisible, type EventView } from "@tn/core";
import { AttendanceGrid } from "@/components/AttendanceGrid";
import { SubTabs } from "@/components/SubTabs";
import { LocalTime } from "@/components/LocalTime";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";
import { EventRsvps } from "./EventRsvps";

type Props = {
  view: EventView;
  viewer: Viewer;
  /** Members an officer can add to the attendance. */
  roster: { id: string; name: string }[];
};

/**
 * Who was at each checkpoint, the viewer's own row first. Until the event is
 * archived members change their own row and officers anyone's. After that, a
 * plain table of the DKP recorded.
 */
async function CheckpointGrid({ view, viewer, roster }: Props) {
  const { event: ev, ticks } = view;
  const { discordId, guild, access } = viewer;
  const open = ev.status === "live" || ev.status === "closed";
  const officer = access.isOfficer;
  const worth = dkpVisible(guild, access) ? await scoped((db) => attendanceWorth(db, ev)) : null;

  type Person = { name: string; ticks: number[]; manual: Record<string, "self" | "officer"> };
  const people = new Map<string, Person>([[discordId, { name: viewer.name, ticks: [], manual: {} }]]);
  for (const t of ticks) {
    for (const a of t.attendees) {
      const p: Person = people.get(a.memberId) ?? { name: a.name, ticks: [], manual: {} };
      p.ticks.push(t.id);
      if (officer && (a.source === "self" || a.source === "officer")) p.manual[t.id] = a.source;
      people.set(a.memberId, p);
    }
  }
  if (officer) {
    // Officers also see where someone the bot found in voice was taken off.
    for (const t of ticks) {
      for (const [memberId, by] of Object.entries(t.takenOff)) {
        const name = people.get(memberId)?.name ?? roster.find((r) => r.id === memberId)?.name;
        if (!name) continue;
        const p: Person = people.get(memberId) ?? { name, ticks: [], manual: {} };
        p.manual[t.id] = by;
        people.set(memberId, p);
      }
    }
  }
  // The final record lists only people who were there.
  if (ev.status === "archived") for (const [id, p] of people) if (!p.ticks.length) people.delete(id);
  const rows = [...people]
    .map(([memberId, p]) => ({ memberId, ...p, hand: worth?.hand[memberId] ?? 0, recorded: worth?.recorded ? (worth.recorded[memberId] ?? {}) : null }))
    .sort((a, b) => Number(b.memberId === discordId) - Number(a.memberId === discordId) || a.name.localeCompare(b.name));

  return ticks.length ? (
    <>
      <AttendanceGrid
        eventId={ev.id}
        me={discordId}
        edit={!open ? "none" : officer ? "all" : "own"}
        checks={ticks.map((t) => ({ id: t.id, label: t.label, worth: worth?.ticks[t.id] ?? 0, people: t.attendees.length, kill: t.kind === "kill" }))}
        everyone={worth?.everyone ?? []}
        showWorth={!!worth}
        rows={rows}
        roster={officer && open ? roster : []}
      />
      {open ? (
        <p className="muted small">
          {officer ? "Tick who was at each checkpoint. Attendance can change" : "Tick each checkpoint you were at. You can change yours"} until the event is archived,{" "}
          <LocalTime iso={archiveTime(ev, guild.settings).toISOString()} />.{worth ? " DKP counts once it's archived." : ""}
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
export function EventAttendance(props: Props) {
  const started = props.view.event.status !== "scheduled";
  // No attendance is taken at an event that doesn't award DKP: just who signed up.
  if (!props.view.event.awardsDkp) {
    return (
      <>
        <h2>Signups</h2>
        <div className="panel">
          <EventRsvps view={props.view} viewer={props.viewer} />
        </div>
      </>
    );
  }
  return (
    <>
      <h2>Attendance</h2>
      <div className="panel">
        <SubTabs
          label="Attendance"
          initial={started ? "dkp" : "rsvp"}
          tabs={[
            { key: "rsvp", label: "RSVP", content: <EventRsvps view={props.view} viewer={props.viewer} /> },
            ...(started ? [{ key: "dkp", label: "DKP", content: <CheckpointGrid {...props} /> }] : []),
          ]}
        />
      </div>
    </>
  );
}
