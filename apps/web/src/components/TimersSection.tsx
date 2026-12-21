import { and, eq, inArray } from "drizzle-orm";
import { boardIncludesTests, loadTimerBoard, TIMER_EVENT_DAYS, TRACKING_MAX_HOURS } from "@tn/core";
import { eventSignups } from "@tn/db";
import { TimersBoard, type BoardEventView, type Rsvp, type TimerView } from "@/components/TimersBoard";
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
  // The viewer's own signup on each listed event, shown as a note beside it.
  const ids = board.events.map((e) => e.id);
  const signups = ids.length
    ? await scoped((db) =>
        db
          .select({ eventId: eventSignups.eventId, status: eventSignups.status, waitlisted: eventSignups.waitlisted })
          .from(eventSignups)
          .where(and(eq(eventSignups.memberId, viewer.discordId), inArray(eventSignups.eventId, ids))),
      )
    : [];
  const rsvpOf = (id: number): Rsvp | null => {
    const s = signups.find((x) => x.eventId === id);
    if (!s) return null;
    return s.status === "going" && s.waitlisted ? "waitlist" : s.status;
  };
  const events: BoardEventView[] = board.events.map((e) => ({
    id: e.id,
    title: e.title,
    startAt: e.startAt.toISOString(),
    live: e.status === "live",
    typeName: e.typeName,
    testMode: e.testMode,
    rsvp: rsvpOf(e.id),
  }));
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
