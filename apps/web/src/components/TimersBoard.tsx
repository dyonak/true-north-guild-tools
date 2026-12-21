"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export interface TimerView {
  id: number;
  name: string;
  status: "popped" | "in_window" | "window_passed" | "upcoming" | "due" | "unknown";
  windowed: boolean;
  at: string | null;
  closesAt: string | null;
  upAt: string | null;
  lastDeathAt: string | null;
  trackers: { name: string; since: string }[];
}

export interface ActionState {
  ok?: string;
  error?: string;
  at?: number;
}
type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** A Date as the value of a datetime-local input, in the browser's time zone. */
function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * Edit timer: a modal with a date and time picker (the viewer's local time)
 * that sets the mob's last time of death.
 */
function EditTimer({ mobId, mob, lastDeathAt, action }: { mobId: number; mob: string; lastDeathAt: string | null; action: Action }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState("");
  const [state, formAction, pending] = useActionState(action, {});
  useEffect(() => {
    if (state.ok) dialog.current?.close();
  }, [state.at, state.ok]);
  const open = () => {
    setValue(toLocalInput(lastDeathAt ? new Date(lastDeathAt) : new Date()));
    dialog.current?.showModal();
  };
  // The picker's value is local time; the server gets it as an exact moment.
  const iso = value ? new Date(value).toISOString() : "";
  return (
    <>
      <button type="button" className="secondary small timer-edit" onClick={open}>
        Edit timer
      </button>
      <dialog ref={dialog} className="modal">
        <form action={formAction}>
          <h3 style={{ marginTop: 0 }}>{mob}: time of death</h3>
          <input type="hidden" name="mobId" value={mobId} />
          <input type="hidden" name="at" value={iso} />
          <label>
            Last time of death (your local time)
            <input type="datetime-local" value={value} max={value ? toLocalInput(new Date()) : undefined} onChange={(e) => setValue(e.target.value)} required />
          </label>
          <p className="muted small">Same as /tod: the timer restarts from this time, and anyone tracking it stops.</p>
          {state.error ? <p className="msg error">{state.error}</p> : null}
          <div className="modal-actions">
            <button type="button" className="secondary small" onClick={() => setValue(toLocalInput(new Date()))}>
              Now
            </button>
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button disabled={pending || !value}>{pending ? "Saving…" : "Save"}</button>
          </div>
        </form>
      </dialog>
    </>
  );
}

/**
 * Start Tracking (gold) for mobs in window: a modal with what tracking means
 * and how to call the spawn, then signs you in. Stop Tracking (red) signs you
 * out right away.
 */
function TrackButton({ mob, tracking, start, stop }: { mob: string; tracking: boolean; start: Action; stop: Action }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [startState, startAction, starting] = useActionState(start, {});
  const [stopState, stopAction, stopping] = useActionState(stop, {});
  useEffect(() => {
    if (startState.ok) dialog.current?.close();
  }, [startState.at, startState.ok]);
  if (tracking) {
    return (
      <form action={stopAction} className="track-form">
        <button className="danger small" disabled={stopping}>
          {stopping ? "Stopping…" : "Stop Tracking"}
        </button>
        {stopState.error ? <span className="msg error small">{stopState.error}</span> : null}
      </form>
    );
  }
  return (
    <>
      <button type="button" className="gold small" onClick={() => dialog.current?.showModal()}>
        Start Tracking
      </button>
      <dialog ref={dialog} className="modal">
        <form action={startAction}>
          <input type="hidden" name="mob" value={mob} />
          <h3 style={{ marginTop: 0 }}>Track {mob}</h3>
          <p>
            <strong>Be in place before you start.</strong> Only start tracking once you&apos;re at {mob}&apos;s spawn point with eyes on it. Tracking time
            counts from now.
          </p>
          <p style={{ marginBottom: "0.25rem" }}>When it spawns:</p>
          <ol className="track-steps">
            <li>
              In Discord, type <code>/pop mob:{mob} batphone:True</code>. That marks it up, sends the @everyone batphone, and opens the raid channel.
            </li>
            <li>Stay on it and post what you see in the raid channel until the raid arrives.</li>
            <li>
              When it dies, record it with <code>/tod mob:{mob}</code>.
            </li>
          </ol>
          <p className="muted small">
            Your tracking stops on its own when the mob pops, a time of death is recorded, or after 12 hours, and the bot DMs you. Stop it any time with
            Stop Tracking or <code>/track stop</code>.
          </p>
          {startState.error ? <p className="msg error">{startState.error}</p> : null}
          <div className="modal-actions">
            <span className="spacer" />
            <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
              Cancel
            </button>
            <button className="gold" disabled={starting}>
              {starting ? "Starting…" : "I'm in place, start tracking"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export interface BoardEventView {
  id: number;
  title: string;
  startAt: string;
  live: boolean;
  typeName: string | null;
  testMode: boolean;
  /** The viewer's own signup, if they have one. */
  rsvp: Rsvp | null;
}

export type Rsvp = "going" | "waitlist" | "tentative" | "declined";

/** The note beside an event on Next 7 days. */
const RSVP_NOTE: Record<Rsvp, string> = {
  going: "✅ You are marked as going",
  waitlist: "⏳ You are on the waitlist",
  tentative: "❔ You are marked as tentative",
  declined: "❌ You are marked as not going",
};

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
 * The Timers board on the Schedule tab. Countdowns tick every 15 seconds in the browser;
 * the page reloads its data every minute, and right away when a countdown
 * runs out (a window opening or closing changes the order).
 */
export function TimersBoard({
  timers,
  events,
  now: serverNow,
  setTod,
  myTrackingMobId,
  startTracking,
  stopTracking,
}: {
  timers: TimerView[];
  events: BoardEventView[];
  now: string;
  setTod: Action;
  /** The mob the viewer is tracking now, if any. */
  myTrackingMobId: number | null;
  startTracking: Action;
  stopTracking: Action;
}) {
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
                  <span className="timer-actions">
                    {myTrackingMobId === t.id ? (
                      <TrackButton mob={t.name} tracking start={startTracking} stop={stopTracking} />
                    ) : myTrackingMobId === null && t.status === "in_window" && t.windowed ? (
                      <TrackButton mob={t.name} tracking={false} start={startTracking} stop={stopTracking} />
                    ) : null}
                    <EditTimer mobId={t.id} mob={t.name} lastDeathAt={t.lastDeathAt} action={setTod} />
                  </span>
                </div>
                {t.trackers.length ? (
                  <div className="timer-sub small" suppressHydrationWarning>
                    👁️ Tracking: {t.trackers.map((x) => `${x.name} (${span(now - Date.parse(x.since))})`).join(", ")}
                  </div>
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
                  {e.rsvp ? <span className={`timer-rsvp small rsvp-${e.rsvp}`}>{RSVP_NOTE[e.rsvp]}</span> : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
