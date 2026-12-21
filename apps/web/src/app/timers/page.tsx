import { boardIncludesTests, canEditDkpValues, loadTimerBoard, TIMER_EVENT_DAYS, TRACKING_MAX_HOURS } from "@tn/core";
import { TimersBoard, type BoardEventView, type TimerView } from "@/components/TimersBoard";
import { scoped } from "@/lib/site";
import { requireTimers } from "@/lib/viewer";
import { saveTrackingValueAction } from "./actions";

export const metadata = { title: "Timers" };

export default async function TimersPage() {
  const v = await requireTimers();
  const board = await scoped((db) => loadTimerBoard(db, { includeTests: boardIncludesTests(v.access) }));
  const editTracking = canEditDkpValues(v.guild, v.access);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const timers: TimerView[] = board.timers.map((t) => ({
    id: t.mob.id,
    name: t.mob.name,
    status: t.status,
    windowed: t.windowed,
    at: iso(t.at),
    closesAt: iso(t.closesAt),
    upAt: iso(t.mob.upAt),
    lastDeathAt: iso(t.mob.lastDeathAt),
    trackingPerHour: t.mob.trackingPerHour,
    trackers: board.trackers.filter((x) => x.mobId === t.mob.id).map((x) => ({ name: x.name, since: x.since.toISOString() })),
  }));
  const events: BoardEventView[] = board.events.map((e) => ({ id: e.id, title: e.title, startAt: e.startAt.toISOString(), live: e.status === "live", typeName: e.typeName, testMode: e.testMode }));
  return (
    <>
      <h1>Timers</h1>
      <p className="muted">
        World mob timers and the next {TIMER_EVENT_DAYS} days of events, in your own time zone. The same board is kept in the
        Discord timers channel and updated every minute. Track a mob&apos;s window with <code>/track start</code>; tracking stops
        when the mob pops, a time of death is recorded, or after {TRACKING_MAX_HOURS} hours.
      </p>
      <TimersBoard timers={timers} events={events} now={board.now.toISOString()} trackingAction={editTracking ? saveTrackingValueAction : null} />
    </>
  );
}
