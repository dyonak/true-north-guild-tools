"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { EventRsvp, type RsvpCharacter, type RsvpView } from "@/components/EventRsvp";

export interface CalendarRole {
  name: string;
  going: number;
  required: number;
  allowed: number | null;
}

export interface CalendarItem {
  key: string;
  kind: "event" | "discord";
  title: string;
  start: string;
  /** End time, when known (Discord events, and hourly raids, which grow with each attendance check). Our other events show as one hour. */
  end?: string | null;
  /** No specific time: shown in the lane above the hours. */
  allDay?: boolean;
  /** "View in Discord": the Discord event, or our event's channel. Null until the channel exists. */
  href: string | null;
  /** Shown to the event's creator and officers. */
  editHref?: string;
  /** The event's page, for people who can see RSVPs, fix their attendance and add items there but not edit the event. */
  itemsHref?: string;
  started?: boolean;
  /** Our events: whether it awards DKP (gold outline) or not (purple outline). */
  dkp?: boolean;
  /** Running now and not stopped: its outline glows. */
  active?: boolean;
  /** When set, the glow stops at this time even if the event is still running. */
  activeUntil?: string;
  status?: string;
  test?: boolean;
  repeats?: boolean;
  /** A coming week of a repeating event: shown on the calendar, not made yet. */
  upcoming?: boolean;
  typeName?: string | null;
  mobName?: string | null;
  description?: string | null;
  location?: string | null;
  imageUrl?: string | null;
  interested?: number | null;
  going?: number;
  tentative?: number;
  waitlist?: number;
  cap?: number | null;
  /** The event's level limit, ready to show: "50+" or "20 to 30". */
  levels?: string | null;
  roles?: CalendarRole[];
  /** Our events: the viewer's own RSVP, for the popup. */
  rsvp?: RsvpView;
}

const HOUR_PX = 48;
/** Hours visible at once (scroll for the rest); opens centered on now. */
const VISIBLE_HOURS = 10;
const DEFAULT_MINUTES = 60;
const MIN_BLOCK_MINUTES = 30;

function localDayKey(d: Date) {
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function minutesIntoDay(d: Date) {
  return d.getHours() * 60 + d.getMinutes();
}

/** The part of an item that falls on one day, in minutes from that day's midnight. */
interface DayPart {
  item: CalendarItem;
  startMin: number;
  endMin: number;
  /** Carried over from the day before: no title bar clipping needed, it just continues. */
  continued: boolean;
}

/** Splits an item into one part per local day it covers, so a raid that runs past midnight carries on into the next column. */
export function dayParts(item: CalendarItem): { day: Date; part: DayPart }[] {
  const s = new Date(item.start);
  const minutes = item.end ? (new Date(item.end).getTime() - s.getTime()) / 60_000 : DEFAULT_MINUTES;
  let left = Math.max(MIN_BLOCK_MINUTES, minutes);
  let startMin = minutesIntoDay(s);
  let day = new Date(s.getFullYear(), s.getMonth(), s.getDate());
  const out: { day: Date; part: DayPart }[] = [];
  // At most a week of columns; the first part always shows, later ones only if there's something worth drawing.
  for (let i = 0; i < 7 && left > 0; i++) {
    const endMin = Math.min(24 * 60, startMin + left);
    if (i === 0 || endMin - startMin >= 1) out.push({ day, part: { item, startMin, endMin: i === 0 ? endMin : Math.max(endMin, MIN_BLOCK_MINUTES), continued: i > 0 } });
    left -= endMin - startMin;
    startMin = 0;
    day = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  }
  return out;
}

/** Places a day's timed items side by side where they overlap. */
function layoutDay(parts: DayPart[]) {
  const sorted = [...parts].sort((a, b) => a.startMin - b.startMin || a.item.start.localeCompare(b.item.start));
  const placed: { item: CalendarItem; continued: boolean; top: number; height: number; col: number; cols: number }[] = [];
  let cluster: typeof placed = [];
  let clusterEnd = -1;
  const ends: number[] = [];
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((p) => p.col + 1));
    for (const p of cluster) p.cols = cols;
    cluster = [];
    ends.length = 0;
  };
  for (const { item, startMin, endMin, continued } of sorted) {
    if (startMin >= clusterEnd) flush();
    let col = ends.findIndex((e) => e <= startMin);
    if (col === -1) col = ends.length;
    ends[col] = endMin;
    clusterEnd = Math.max(clusterEnd, endMin);
    const p = { item, continued, top: (startMin / 60) * HOUR_PX, height: ((endMin - startMin) / 60) * HOUR_PX, col, cols: 1 };
    cluster.push(p);
    placed.push(p);
  }
  flush();
  return placed;
}

/**
 * One week, Sunday to Saturday, with an hour grid in the viewer's own time
 * zone. Untimed items sit in a lane above the hours. Clicking an item opens
 * its details.
 */
export function WeekCalendar({ weekOf, items, characters = [] }: { weekOf: string; items: CalendarItem[]; characters?: RsvpCharacter[] }) {
  // Drawn in the browser only: the server doesn't know the viewer's time zone.
  const [mounted, setMounted] = useState(false);
  // Kept by key, so the popup shows fresh numbers and the viewer's new RSVP when the page reloads its data.
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = openKey ? (items.find((it) => it.key === openKey) ?? null) : null;
  const setOpen = (it: CalendarItem | null) => setOpenKey(it?.key ?? null);
  const [now, setNow] = useState(() => new Date());
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => setMounted(true), []);
  // Keep the current-time line moving.
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  const { days, tz } = useMemo(() => {
    const [y, m, d] = weekOf.split("-").map(Number);
    const anchor = new Date(y!, m! - 1, d!);
    const sunday = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay());
    const list = Array.from({ length: 7 }, (_, i) => new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + i));
    return { days: list, tz: Intl.DateTimeFormat().resolvedOptions().timeZone };
  }, [weekOf]);

  const { timed, untimed } = useMemo(() => {
    const t = new Map<string, DayPart[]>();
    const u = new Map<string, CalendarItem[]>();
    const inWeek = new Set(days.map(localDayKey));
    for (const it of items) {
      if (it.allDay) {
        const k = localDayKey(new Date(it.start));
        if (inWeek.has(k)) u.set(k, [...(u.get(k) ?? []), it]);
        continue;
      }
      for (const { day, part } of dayParts(it)) {
        const k = localDayKey(day);
        if (inWeek.has(k)) t.set(k, [...(t.get(k) ?? []), part]);
      }
    }
    return { timed: t, untimed: u };
  }, [items, days]);

  // Open the view centered on the current time.
  useEffect(() => {
    const el = scroller.current;
    if (!mounted || !el) return;
    const n = new Date();
    el.scrollTop = Math.max(0, (minutesIntoDay(n) / 60) * HOUR_PX - el.clientHeight / 2);
  }, [mounted, weekOf]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (!mounted) return <div className="week-loading muted">Loading the calendar…</div>;
  const today = localDayKey(new Date());
  const time = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const hourLabel = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: "short" });
  const dayNum = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
  const hasUntimed = untimed.size > 0;
  const showNow = days.some((d) => localDayKey(d) === today);
  // HH:MM, without AM/PM: the line's place on the grid already says which.
  const nowLabel = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" })
    .formatToParts(now)
    .filter((p) => p.type !== "dayPeriod")
    .map((p) => p.value)
    .join("")
    .trim();

  return (
    <>
      <div className="cal">
        <div className="cal-row cal-head">
          <div className="cal-gutter" />
          {days.map((d) => (
            <div key={localDayKey(d)} className={`cal-dayhead${localDayKey(d) === today ? " today" : ""}`}>
              <strong>{dayName.format(d)}</strong> <span className="muted">{dayNum.format(d)}</span>
            </div>
          ))}
        </div>
        {hasUntimed ? (
          <div className="cal-row cal-lane">
            <div className="cal-gutter muted small">No set time</div>
            {days.map((d) => (
              <div key={localDayKey(d)} className="cal-lane-day">
                {(untimed.get(localDayKey(d)) ?? []).map((it) => (
                  <button key={it.key} type="button" className={`cal-chip ${it.kind}`} onClick={() => setOpen(it)} title={it.title}>
                    {it.title}
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : null}
        <div className="cal-scroll" ref={scroller} style={{ maxHeight: VISIBLE_HOURS * HOUR_PX }}>
          <div className="cal-row cal-body" style={{ height: 24 * HOUR_PX }}>
            <div className="cal-gutter cal-hours">
              {Array.from({ length: 24 }, (_, h) => (
                <span key={h} style={{ top: h * HOUR_PX }}>
                  {h === 0 ? "" : hourLabel.format(new Date(2000, 0, 1, h))}
                </span>
              ))}
            </div>
            {showNow ? (
              <div className="cal-now" style={{ top: (minutesIntoDay(now) / 60) * HOUR_PX }} aria-label={`Now, ${nowLabel}`}>
                <span className="cal-now-time">{nowLabel}</span>
              </div>
            ) : null}
            {days.map((d) => {
              const k = localDayKey(d);
              return (
                <div key={k} className={`cal-col${k === today ? " today" : ""}`} style={{ backgroundSize: `100% ${HOUR_PX}px` }}>
                  {layoutDay(timed.get(k) ?? []).map(({ item: it, continued, top, height, col, cols }) => (
                    <div
                      key={it.key}
                      role="button"
                      tabIndex={0}
                      className={`cal-item ${it.kind}${it.dkp === undefined ? "" : it.dkp ? " dkp" : " nodkp"}${it.active && (!it.activeUntil || now.getTime() < new Date(it.activeUntil).getTime()) ? " active" : ""}${it.upcoming ? " upcoming" : ""}${it.test ? " test" : ""}${it.editHref ? " has-edit" : ""}`}
                      style={{ top, height: height - 2, left: `calc(${(col / cols) * 100}% + 2px)`, width: `calc(${100 / cols}% - 4px)` }}
                      onClick={() => setOpen(it)}
                      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setOpen(it)}
                      title={it.title}
                    >
                      {continued ? null : <span className="cal-time">{time.format(new Date(it.start))}</span>}
                      <span className="cal-title">{it.title}</span>
                      {height >= 40 && it.going !== undefined ? <span className="cal-meta">{it.going} going</span> : null}
                      {it.editHref ? (
                        <a className="cal-edit" href={it.editHref} onClick={(e) => e.stopPropagation()}>
                          Edit
                        </a>
                      ) : null}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="cal-foot">
        <p className="muted small">Times are in your time zone ({tz}). Click an event for details.</p>
        <ul className="cal-legend" aria-label="Calendar colors">
          <li>
            <span className="cal-swatch dkp" /> DKP raid
          </li>
          <li>
            <span className="cal-swatch nodkp" /> No DKP
          </li>
        </ul>
      </div>
      {open ? <EventDetail item={open} characters={characters} onClose={() => setOpen(null)} /> : null}
    </>
  );
}

function EventDetail({ item: it, characters, onClose }: { item: CalendarItem; characters: RsvpCharacter[]; onClose: () => void }) {
  const when = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const endFmt = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const start = new Date(it.start);
  const end = it.end ? new Date(it.end) : null;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={it.title} onClick={(e) => e.stopPropagation()}>
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          ×
        </button>
        {it.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={it.imageUrl} alt="" className="modal-image" />
        ) : null}
        <h2 style={{ margin: "0 0 0.25rem" }}>{it.title}</h2>
        <p className="modal-badges">
          {it.kind === "discord" ? <span className="badge">Discord event</span> : null}
          {it.dkp === false ? <span className="badge nodkp">no DKP</span> : null}
          {it.status ? <span className="badge">{it.status}</span> : null}
          {it.test ? <span className="badge">test</span> : null}
          {it.repeats ? <span className="badge">weekly</span> : null}
          {it.upcoming ? <span className="badge">coming week</span> : null}
        </p>
        <dl className="modal-facts">
          <dt>When</dt>
          <dd>
            {it.allDay ? new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(start) : when.format(start)}
            {/* A running raid has no end yet: its block only reaches an hour past the latest attendance check. */}
            {end && !it.allDay && !it.active ? ` to ${endFmt.format(end)}` : null}
          </dd>
          {it.typeName ? (
            <>
              <dt>Type</dt>
              <dd>{it.typeName}</dd>
            </>
          ) : null}
          {it.mobName ? (
            <>
              <dt>Mob</dt>
              <dd>{it.mobName}</dd>
            </>
          ) : null}
          {it.levels ? (
            <>
              <dt>Level</dt>
              <dd>{it.levels}</dd>
            </>
          ) : null}
          {it.location ? (
            <>
              <dt>Where</dt>
              <dd>{it.location}</dd>
            </>
          ) : null}
          {it.going !== undefined ? (
            <>
              <dt>Signups</dt>
              <dd>
                {it.going} going{it.cap ? ` of ${it.cap}` : ""}
                {it.tentative ? ` · ${it.tentative} tentative` : ""}
                {it.waitlist ? ` · ${it.waitlist} waitlisted` : ""}
              </dd>
            </>
          ) : null}
          {it.interested !== null && it.interested !== undefined ? (
            <>
              <dt>Interested</dt>
              <dd>{it.interested}</dd>
            </>
          ) : null}
        </dl>
        {it.roles && it.roles.length ? (
          <table className="modal-roles">
            <thead>
              <tr>
                <th>Role</th>
                <th>Going</th>
                <th>Needed</th>
              </tr>
            </thead>
            <tbody>
              {it.roles.map((r) => (
                <tr key={r.name}>
                  <td>{r.name}</td>
                  <td>
                    {r.going}
                    {r.allowed !== null ? ` / ${r.allowed}` : ""}
                  </td>
                  <td>{r.going < r.required ? `${r.required - r.going} more` : r.required ? "✓" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
        {it.description ? <p className="modal-description">{it.description}</p> : null}
        {it.rsvp && (it.rsvp.open || it.rsvp.mine) ? (
          <div className="modal-rsvp">
            <strong className="small">Your RSVP</strong>
            <EventRsvp rsvp={it.rsvp} characters={characters} />
          </div>
        ) : null}
        <div className="modal-actions">
          {it.editHref ? (
            <a className="button secondary" href={it.editHref}>
              Edit
            </a>
          ) : it.itemsHref ? (
            <a className="button secondary" href={it.itemsHref}>
              {it.started && it.dkp !== false ? "Attendance & items" : "RSVPs"}
            </a>
          ) : null}
          {it.href ? (
            <a className="button" href={it.href} target="_blank" rel="noreferrer">
              View in Discord
            </a>
          ) : it.upcoming ? (
            <span className="muted small">This week&apos;s event, its signups and Discord channel are made when the week before starts.</span>
          ) : (
            <span className="muted small">The Discord channel isn&apos;t made yet.</span>
          )}
        </div>
      </div>
    </div>
  );
}
