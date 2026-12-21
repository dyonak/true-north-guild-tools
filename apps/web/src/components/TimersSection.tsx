import { boardIncludesTests, loadTimerBoard, TIMER_EVENT_DAYS, TRACKING_MAX_HOURS } from "@tn/core";
import { TimersBoard, type BoardEventView, type TimerView } from "@/components/TimersBoard";
import { setTodAction, startTrackingAction, stopTrackingAction } from "@/app/timers/actions";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";

/** Mob timers and the next 7 days of events, shown at the top of the Schedule tab. */
export async function TimersSection({ viewer }: { viewer: Viewer }) {
  const board = await scoped((db) => loadTimerBoard(db, { includeTests: boardIncludesTests(viewer.access) }));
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
    trackers: board.trackers.filter((x) => x.mobId === t.mob.id).map((x) => ({ name: x.name, since: x.since.toISOString() })),
  }));
  const mine = board.trackers.find((x) => x.memberId === viewer.discordId);
  const events: BoardEventView[] = board.events.map((e) => ({ id: e.id, title: e.title, startAt: e.startAt.toISOString(), live: e.status === "live", typeName: e.typeName, testMode: e.testMode }));
  return (
    <section id="timers" className="schedule-section">
      <h2>Timers</h2>
      <p className="muted">
        World mob timers and the next {TIMER_EVENT_DAYS} days of events, in your own time zone. The same board is kept in the Discord timers channel and
        updated every minute. Use Edit timer to set a mob&apos;s last time of death. Track a mob&apos;s window with <code>/track start</code>; tracking stops
        when the mob pops, a time of death is recorded, or after {TRACKING_MAX_HOURS} hours.
      </p>
      <TimersBoard timers={timers} events={events} now={board.now.toISOString()} setTod={setTodAction} myTrackingMobId={mine?.mobId ?? null} startTracking={startTrackingAction} stopTracking={stopTrackingAction} />
    </section>
  );
}
