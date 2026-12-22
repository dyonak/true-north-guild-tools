"use client";

import Link from "next/link";
import { startTransition, useOptimistic, useState } from "react";
import { ownAttendanceAction } from "@/app/schedule/actions";

interface Row {
  memberId: string;
  name: string;
  /** Checkpoints they're on. */
  ticks: number[];
  /** Awards given by hand. */
  hand: number;
  /** Archived events: the DKP written for them, by checkpoint id, or "p" and the payout's id. */
  recorded: Record<string, number> | null;
}

/** One row per attendee, one column per checkpoint. The viewer ticks their own; their total follows as they do. */
export function AttendanceGrid({
  eventId,
  me,
  editable,
  checks,
  everyone,
  showWorth,
  rows,
}: {
  eventId: number;
  me: string;
  editable: boolean;
  checks: { id: number; label: string; worth: number }[];
  /** Paid once to everyone who attended. */
  everyone: { payoutTypeId: number; label: string; amount: number }[];
  /** Show what each checkpoint pays, and totals. */
  showWorth: boolean;
  rows: Row[];
}) {
  const [error, setError] = useState<string | null>(null);
  // Clicks show at once; the page's own data takes over when the save finishes, so a failed one springs back.
  const [shown, toggle] = useOptimistic(rows, (current, { tickId, on }: { tickId: number; on: boolean }) =>
    current.map((r) => (r.memberId === me ? { ...r, ticks: on ? [...r.ticks.filter((t) => t !== tickId), tickId] : r.ticks.filter((t) => t !== tickId) } : r)),
  );
  const change = (tickId: number, on: boolean) =>
    startTransition(async () => {
      toggle({ tickId, on });
      const r = await ownAttendanceAction(eventId, tickId, on).catch(() => ({ error: "Couldn't save. Check your connection and try again." }));
      startTransition(() => setError(r.error ?? null));
    });
  const showHand = showWorth && rows.some((r) => r.hand);
  // Once archived, cells and totals are what was written, not what the checkpoints would pay.
  const total = (r: Row) =>
    r.recorded
      ? Object.values(r.recorded).reduce((n, a) => n + a, 0) + r.hand
      : checks.reduce((n, c) => n + (r.ticks.includes(c.id) ? c.worth : 0), 0) + (r.ticks.length ? everyone.reduce((n, e) => n + e.amount, 0) : 0) + r.hand;

  return (
    <>
      <div className="attendance-wrap">
        <table className="attendance">
          <thead>
            <tr>
              <th>Member</th>
              {checks.map((c) => (
                <th key={c.id}>
                  {c.label}
                  {showWorth ? <span className="worth">{c.worth} DKP</span> : null}
                </th>
              ))}
              {everyone.map((e) => (
                <th key={e.label} title="Paid to everyone who attended">
                  {e.label}
                  <span className="worth">{e.amount} DKP</span>
                </th>
              ))}
              {showHand ? <th title="Given by an officer">Other awards</th> : null}
              {showWorth ? <th className="total">Total Earned</th> : null}
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const mine = r.memberId === me;
              return (
                <tr key={r.memberId} className={mine ? "mine" : undefined}>
                  <td>
                    <Link href={`/members/${r.memberId}`}>{r.name}</Link>
                    {mine ? <span className="muted small"> (you)</span> : null}
                  </td>
                  {checks.map((c) => {
                    const on = r.ticks.includes(c.id);
                    return (
                      <td key={c.id}>
                        {r.recorded ? (r.recorded[c.id] ?? (on ? 0 : "")) : mine && editable ? <input type="checkbox" aria-label={c.label} checked={on} onChange={(e) => change(c.id, e.target.checked)} /> : on ? "✓" : ""}
                      </td>
                    );
                  })}
                  {everyone.map((e) => (
                    <td key={e.label}>{r.recorded ? (r.recorded[`p${e.payoutTypeId}`] ?? "") : r.ticks.length ? "✓" : ""}</td>
                  ))}
                  {showHand ? <td>{r.hand || ""}</td> : null}
                  {showWorth ? <td className="total">{total(r)}</td> : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {error ? <p className="msg error">{error}</p> : null}
    </>
  );
}
