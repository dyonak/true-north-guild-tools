"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { LocalDateTimeFields } from "./LocalTime";

/** A DKP raid and the time around it that no-DKP events must keep clear of (ISO instants). */
export type DraftRaid = { title: string; start: string; from: string; to: string };
/** A no-DKP event already on the calendar. */
export type DraftGroupEvent = { title: string; start: string };

type Draft = {
  /** Whether the picked event type awards DKP (no type = it does). */
  dkp: boolean;
  setTypeId: (id: string) => void;
  setStart: (start: Date | null) => void;
  /** The DKP raid a no-DKP event at the picked time would clash with: it can't be saved. */
  blockedBy: DraftRaid | null;
  /** No-DKP events a DKP raid at the picked time would land on: a warning only. */
  overlaps: DraftGroupEvent[];
};

const Ctx = createContext<Draft | null>(null);

function useDraft() {
  const d = useContext(Ctx);
  if (!d) throw new Error("EventDraft parts must sit inside EventDraftProvider");
  return d;
}

/**
 * What the event form knows as it's filled in: the picked type and start time,
 * checked against the DKP raids (and no-DKP events) already on the calendar so
 * a clash shows at once instead of after everything is set up.
 */
export function EventDraftProvider({
  types,
  typeId,
  originalStart,
  raids,
  groupEvents,
  beforeMinutes,
  afterMinutes,
  children,
}: {
  types: { id: number; dkp: boolean }[];
  typeId: number | null;
  /** The saved start of an event being edited: a clash only matters once the time is moved. */
  originalStart: string | null;
  raids: DraftRaid[];
  groupEvents: DraftGroupEvent[];
  beforeMinutes: number;
  afterMinutes: number;
  children: ReactNode;
}) {
  const [type, setType] = useState(typeId === null ? "" : String(typeId));
  const [start, setStartState] = useState<Date | null>(null);
  const setStart = useCallback((d: Date | null) => setStartState((prev) => (prev?.getTime() === d?.getTime() ? prev : d)), []);
  const value = useMemo<Draft>(() => {
    const dkp = types.find((t) => String(t.id) === type)?.dkp ?? true;
    const t = start?.getTime();
    const moved = t !== undefined && (!originalStart || new Date(originalStart).getTime() !== t);
    const blockedBy = !dkp && moved ? (raids.find((r) => t! >= new Date(r.from).getTime() && t! <= new Date(r.to).getTime()) ?? null) : null;
    const overlaps = dkp && moved ? groupEvents.filter((g) => new Date(g.start).getTime() >= t! - beforeMinutes * 60_000 && new Date(g.start).getTime() <= t! + afterMinutes * 60_000) : [];
    return { dkp, setTypeId: setType, setStart, blockedBy, overlaps };
  }, [type, start, types, raids, groupEvents, originalStart, beforeMinutes, afterMinutes, setStart]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDraftType() {
  const d = useDraft();
  return { dkp: d.dkp, setTypeId: d.setTypeId };
}

/** Shown only while the picked event type awards DKP (voice channel, Discord event image). */
export function DkpOnly({ children, otherwise = null }: { children: ReactNode; otherwise?: ReactNode }) {
  return <>{useDraft().dkp ? children : otherwise}</>;
}

/** The date and time fields, reporting the picked start to the draft. */
export function DraftDateTime({ startAt, readOnly }: { startAt: string | null; readOnly?: boolean }) {
  const { setStart } = useDraft();
  return <LocalDateTimeFields startAt={startAt} readOnly={readOnly} onChange={setStart} />;
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const span = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);

/** The clash, shown as soon as the type and time are picked. */
export function RaidConflictWarning({ beforeMinutes, afterMinutes }: { beforeMinutes: number; afterMinutes: number }) {
  const { blockedBy, overlaps } = useDraft();
  if (blockedBy) {
    return (
      <div className="msg error conflict-warning" role="alert">
        <strong>⚠️ This time conflicts with a DKP raid.</strong> {blockedBy.title} starts {when(blockedBy.start)}. Events that don&apos;t award DKP can&apos;t start from{" "}
        {span(beforeMinutes)} before a DKP raid until {span(afterMinutes)} after it starts, so this event can&apos;t be saved at this time. Pick another time.
      </div>
    );
  }
  if (overlaps.length) {
    return (
      <div className="msg warn conflict-warning" role="alert">
        <strong>⚠️ This raid overlaps {overlaps.length === 1 ? "an event" : `${overlaps.length} events`} that {overlaps.length === 1 ? "doesn't" : "don't"} award DKP:</strong>{" "}
        {overlaps.map((g) => `${g.title} (${when(g.start)})`).join(", ")}. You can still save it; the bot tells {overlaps.length === 1 ? "that event's creator" : "their creators"} in{" "}
        {overlaps.length === 1 ? "its channel" : "their channels"}.
      </div>
    );
  }
  return null;
}

/** The form's save button: off while the picked time clashes with a DKP raid. */
export function DraftSubmit({ children }: { children: ReactNode }) {
  const { pending } = useFormStatus();
  const { blockedBy } = useDraft();
  return (
    <button type="submit" disabled={pending || !!blockedBy} title={blockedBy ? "This time conflicts with a DKP raid" : undefined}>
      {pending ? "Working…" : children}
    </button>
  );
}
