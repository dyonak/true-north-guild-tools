"use client";

import { useEffect, useState } from "react";

const pad = (n: number) => String(n).padStart(2, "0");

/** The browser's IANA time zone, such as "America/New_York". */
function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Short zone name such as "EST" for the browser's zone. */
function browserZoneName(): string {
  return new Intl.DateTimeFormat(undefined, { timeZoneName: "short" }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? browserZone();
}

/**
 * A hidden "tz" field with the browser's time zone, so the server reads the
 * dates and times typed into the same form as the person's local time.
 */
export function TimeZoneField() {
  const [tz, setTz] = useState("");
  useEffect(() => setTz(browserZone()), []);
  return <input type="hidden" name="tz" value={tz} />;
}

/** "(EST)": the browser's zone, for labels. Blank until the page runs in the browser. */
export function LocalZoneName({ parens = true }: { parens?: boolean }) {
  const [name, setName] = useState("");
  useEffect(() => setName(browserZoneName()), []);
  if (!name) return null;
  return <>{parens ? `(${name})` : name}</>;
}

/**
 * Date and time inputs ("date" and "time") in the person's local time, plus the
 * hidden "tz" field. With no startAt, defaults to tomorrow at defaultTime.
 */
export function LocalDateTimeFields({
  startAt,
  defaultTime = "20:00",
  readOnly = false,
  onChange,
}: {
  startAt: string | null;
  defaultTime?: string;
  readOnly?: boolean;
  /** Told the picked instant (null while incomplete) whenever it changes. */
  onChange?: (start: Date | null) => void;
}) {
  const [date, setDate] = useState("");
  const [time, setTime] = useState("");
  useEffect(() => {
    if (!onChange) return;
    const d = date && time ? new Date(`${date}T${time}`) : null;
    onChange(d && !Number.isNaN(d.getTime()) ? d : null);
  }, [date, time, onChange]);
  // Filled in the browser, since the server doesn't know the person's zone.
  useEffect(() => {
    if (startAt) {
      const d = new Date(startAt);
      setDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
      setTime(`${pad(d.getHours())}:${pad(d.getMinutes())}`);
    } else {
      const d = new Date(Date.now() + 86_400_000);
      setDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
      setTime(defaultTime);
    }
  }, [startAt, defaultTime]);
  return (
    <>
      <label>
        Date
        <input name="date" type="date" value={date} onChange={(e) => setDate(e.target.value)} required readOnly={readOnly} />
      </label>
      <label>
        Start time <LocalZoneName />
        <input name="time" type="time" value={time} onChange={(e) => setTime(e.target.value)} required readOnly={readOnly} />
      </label>
      <TimeZoneField />
    </>
  );
}

/** An instant shown in the person's local time, with its zone name. */
export function LocalTime({ iso, short = false }: { iso: string; /** "Dec 22, 7:42 PM", with the year only when it isn't this one. */ short?: boolean }) {
  const [text, setText] = useState("");
  useEffect(() => {
    const d = new Date(iso);
    const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    setText(
      short
        ? d.toLocaleString(undefined, { month: "short", day: "numeric", year, hour: "numeric", minute: "2-digit" })
        : d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
    );
  }, [iso, short]);
  return <time dateTime={iso}>{text || "\u00a0"}</time>;
}
