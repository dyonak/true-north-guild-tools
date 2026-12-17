"use client";

import { useEffect, useMemo, useState } from "react";

export interface CalendarItem {
  key: string;
  title: string;
  start: string;
  /** Where clicking goes: the event's Discord channel, or the Discord event. */
  href: string | null;
  kind: "event" | "discord";
  status?: string;
  editHref?: string;
  signups?: number;
}

const DAY_MS = 86_400_000;

function localDayKey(d: Date) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

/**
 * One week, Sunday to Saturday, in the viewer's own time zone. weekOf is any
 * date in the week (YYYY-MM-DD); items outside the week are ignored.
 */
export function WeekCalendar({ weekOf, items }: { weekOf: string; items: CalendarItem[] }) {
  // Drawn in the browser only: the server doesn't know the viewer's time zone.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const { days, tz } = useMemo(() => {
    const [y, m, d] = weekOf.split("-").map(Number);
    const anchor = new Date(y!, m! - 1, d!);
    const sunday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
    const list = Array.from({ length: 7 }, (_, i) => new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + i));
    return { days: list, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }, [weekOf]);

  if (!mounted) return <div className="week-loading muted">Loading the calendar…</div>;
  const byDay = new Map<string, CalendarItem[]>();
  for (const it of items) {
    const k = localDayKey(new Date(it.start));
    byDay.set(k, [...(byDay.get(k) ?? []), it]);
  }
  const today = localDayKey(new Date());
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const dayNum = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

  return (
    <>
      <div className="week">
        {days.map((d) => {
          const k = localDayKey(d);
          const list = (byDay.get(k) ?? []).sort((a, b) => a.start.localeCompare(b.start));
          return (
            <div key={k} className={`week-day${k === today ? " today" : ""}`}>
              <div className="week-head">
                <strong>{dayName.format(d)}</strong> <span className="muted">{dayNum.format(d)}</span>
              </div>
              {list.map((it) => {
                const body = (
                  <>
                    <span className="week-time">{time.format(new Date(it.start))}</span>
                    <span className="week-title">{it.title}</span>
                    {it.kind === "discord" ? <span className="badge">Discord event</span> : null}
                    {it.status && it.status !== "Scheduled" ? <span className="badge">{it.status}</span> : null}
                    {it.signups !== undefined ? <span className="muted small">{it.signups} going</span> : null}
                  </>
                );
                return (
                  <div key={it.key} className={`week-item ${it.kind}`}>
                    {it.href ? (
                      <a href={it.href} target="_blank" rel="noreferrer">
                        {body}
                      </a>
                    ) : (
                      <div>{body}</div>
                    )}
                    {it.editHref ? (
                      <a className="small" href={it.editHref}>
                        Edit
                      </a>
                    ) : null}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <p className="muted small">Times are in your time zone ({tz}).</p>
    </>
  );
}

export { DAY_MS };
