"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ActionForm, type ActionState } from "./ActionForm";

export interface TimerView {
  id: number;
  name: string;
  status: "popped" | "in_window" | "window_passed" | "upcoming" | "due" | "unknown";
  windowed: boolean;
  at: string | null;
  closesAt: string | null;
  upAt: string | null;
  lastDeathAt: string | null;
  trackingPerHour: number | null;
  trackers: { name: string; since: string }[];
}

export interface BoardEventView {
  id: number;
  title: string;
  startAt: string;
  live: boolean;
  typeName: string | null;
  testMode: boolean;
}

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** "5h 20m", "45m", "2d 3h"; matches the Discord board. */
function span(ms: number) {
  const mins = Math.floor(Math.max(0, ms) / 60_000);
  if (mins < 1) return "<1m";
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d >= 2) return h ? `${d}d ${h}h` : `${d}d`;
  const hours = d * 24 + h;
  if (!hours) return `${m}m`;
  return m ? `${hours}h ${m}m` : `${hours}h`;
}

function local(iso: string, now: number, mounted: boolean) {
  // The server doesn't know the viewer's time zone: clock times appear once the page is in the browser.
  if (!mounted) return "…";
  const d = new Date(iso);
  const sameDay = Math.abs(d.getTime() - now) < 20 * 3_600_000;
  return sameDay
    ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

const LABEL: Record<TimerView["status"], string> = {
  popped: "Popped",
  in_window: "In window",
  window_passed: "Window passed",
  upcoming: "Not in window",
  due: "Due",
  unknown: "Unknown",
};

// Countdowns can tick over between the server's render and the browser's, so
// time text carries suppressHydrationWarning.

/**
 * The Timers page board. Countdowns tick every 15 seconds in the browser;
 * the page reloads its data every minute, and right away when a countdown
 * runs out (a window opening or closing changes the order).
 */
export function TimersBoard({ timers, events, now: serverNow, trackingAction }: { timers: TimerView[]; events: BoardEventView[]; now: string; trackingAction: Action | null }) {
  const router = useRouter();
  const [now, setNow] = useState(() => new Date(serverNow).getTime());
  const [mounted, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    const reload = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 60_000);
    return () => {
      clearInterval(tick);
      clearInterval(reload);
    };
  }, [router, serverNow]);
  // A countdown ran out: fetch the new order.
  const crossed = timers.some((t) => (t.status === "upcoming" && t.at && Date.parse(t.at) <= now) || (t.status === "in_window" && t.closesAt && Date.parse(t.closesAt) <= now));
  useEffect(() => {
    if (crossed) router.refresh();
  }, [crossed, router]);

  function detail(t: TimerView) {
    switch (t.status) {
      case "popped":
        return t.upAt ? `Called up ${span(now - Date.parse(t.upAt))} ago. Stays popped until a time of death is recorded.` : "Stays popped until a time of death is recorded.";
      case "in_window":
        return (
          <>
            <strong suppressHydrationWarning>{span(Date.parse(t.closesAt!) - now)}</strong> left in window (closes {local(t.closesAt!, now, mounted)})
          </>
        );
      case "window_passed":
        return `Window closed ${span(now - Date.parse(t.closesAt!))} ago with no pop or time of death recorded.`;
      case "due":
        return `Respawn was due ${span(now - Date.parse(t.at!))} ago (${local(t.at!, now, mounted)}); no pop or time of death recorded.`;
      case "upcoming":
        return (
          <>
            {t.windowed ? "Window opens" : "Respawns"} <strong suppressHydrationWarning>{local(t.at!, now, mounted)}</strong> · in {span(Date.parse(t.at!) - now)}
          </>
        );
      default:
        return "No time of death recorded.";
    }
  }

  return (
    <>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>World mob timers</h2>
        {timers.length === 0 ? (
          <p className="muted">No mobs have a respawn time yet. Officers set them in Admin &gt; Taxonomy &gt; Mobs.</p>
        ) : (
          <ul className="timer-list">
            {timers.map((t) => (
              <li key={t.id} className={`timer timer-${t.status}`}>
                <div className="timer-main">
                  <span className={`timer-status s-${t.status}`}>{LABEL[t.status]}</span>
                  <span className="timer-name">{t.name}</span>
                  <span className="timer-detail" suppressHydrationWarning>{detail(t)}</span>
                </div>
                {t.trackers.length ? (
                  <div className="timer-sub small" suppressHydrationWarning>
                    👁️ Tracking: {t.trackers.map((x) => `${x.name} (${span(now - Date.parse(x.since))})`).join(", ")}
                  </div>
                ) : null}
                {t.windowed && trackingAction ? (
                  <ActionForm action={trackingAction} className="timer-sub timer-tracking">
                    <input type="hidden" name="mobId" value={t.id} />
                    <label className="inline">
                      Tracking DKP per hour{" "}
                      <input name="tracking" type="number" min={0} max={100000} step={1} defaultValue={t.trackingPerHour ?? ""} placeholder="0" className="num-input" />
                    </label>
                    <button className="secondary small">Save</button>
                    <span className="muted small">Paid per tracking session, rounded down.</span>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Next 7 days</h2>
        {events.length === 0 ? (
          <p className="muted">Nothing scheduled.</p>
        ) : (
          <ul className="timer-list">
            {events.map((e) => (
              <li key={e.id} className="timer">
                <div className="timer-main">
                  <span className={`timer-status ${e.live ? "s-live" : "s-upcoming"}`} suppressHydrationWarning>{e.live ? "Running" : local(e.startAt, now, mounted)}</span>
                  <a className="timer-name" href={`/schedule/${e.id}`}>
                    {e.title}
                  </a>
                  <span className="timer-detail" suppressHydrationWarning>
                    {e.typeName ? `${e.typeName} · ` : ""}
                    {e.live ? "running now" : `starts in ${span(Date.parse(e.startAt) - now)}`}
                    {e.testMode ? " · test" : ""}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
