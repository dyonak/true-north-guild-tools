"use client";

import Link from "next/link";
import { startTransition, useActionState, useEffect, useOptimistic, useRef, useState } from "react";
import { deleteCheckpointAction, setAttendanceAction } from "@/app/schedule/actions";
import { HandIcon, TrashIcon } from "./icons";

interface Row {
  memberId: string;
  name: string;
  /** Checkpoints they're on. */
  ticks: number[];
  /** Awards given by hand. */
  hand: number;
  /** Checkpoints changed by hand instead of read from voice, and by whom (officers only). */
  manual: Record<string, "self" | "officer">;
  /** Archived events: the DKP written for them, by checkpoint id, or "p" and the payout's id. */
  recorded: Record<string, number> | null;
}

interface Check {
  id: number;
  label: string;
  worth: number;
  people: number;
  kill: boolean;
}

/** One row per attendee, one column per checkpoint. Members tick their own row and officers anyone's; totals follow as they do. */
export function AttendanceGrid({
  eventId,
  me,
  edit,
  checks,
  everyone,
  showWorth,
  rows,
  roster = [],
  single = false,
}: {
  eventId: number;
  me: string;
  /** Whose rows can be changed. "all" also allows deleting checkpoints and adding people from the roster. */
  edit: "none" | "own" | "all";
  checks: Check[];
  /** Paid once to everyone who attended. */
  everyone: { payoutTypeId: number | null; label: string; amount: number }[];
  /** Show what each checkpoint pays, and totals. */
  showWorth: boolean;
  rows: Row[];
  roster?: { id: string; name: string }[];
  /** A single award raid: `checks` is its one attendance list, which can't be deleted and pays through `everyone`. */
  single?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Check | null>(null);
  // People an officer picked to add; they're saved with their first checkpoint.
  const [added, setAdded] = useState<{ id: string; name: string }[]>([]);
  const all = [...rows, ...added.filter((a) => !rows.some((r) => r.memberId === a.id)).map((a): Row => ({ memberId: a.id, name: a.name, ticks: [], hand: 0, manual: {}, recorded: null }))];
  // Clicks show at once; the page's own data takes over when the save finishes, so a failed one springs back.
  const [shown, toggle] = useOptimistic(all, (current, { memberId, tickId, on }: { memberId: string; tickId: number; on: boolean }) =>
    current.map((r) => (r.memberId === memberId ? { ...r, ticks: on ? [...r.ticks.filter((t) => t !== tickId), tickId] : r.ticks.filter((t) => t !== tickId) } : r)),
  );
  const change = (row: Row, tickId: number, on: boolean) => {
    // Keep their row on the page even when their last checkpoint is unticked.
    if (row.memberId !== me) setAdded((a) => (a.some((x) => x.id === row.memberId) ? a : [...a, { id: row.memberId, name: row.name }]));
    startTransition(async () => {
      toggle({ memberId: row.memberId, tickId, on });
      const r = await setAttendanceAction(eventId, row.memberId, tickId, on).catch(() => ({ error: "Couldn't save. Check your connection and try again." }));
      startTransition(() => setError(r.error ?? null));
    });
  };
  const showHand = showWorth && rows.some((r) => r.hand);
  // Once archived, cells and totals are what was written, not what the checkpoints would pay.
  const total = (r: Row) =>
    r.recorded
      ? Object.values(r.recorded).reduce((n, a) => n + a, 0) + r.hand
      : checks.reduce((n, c) => n + (r.ticks.includes(c.id) ? c.worth : 0), 0) + (r.ticks.length ? everyone.reduce((n, e) => n + e.amount, 0) : 0) + r.hand;
  const others = roster.filter((m) => !all.some((r) => r.memberId === m.id));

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
                  {edit === "all" && !single ? (
                    <button type="button" className="icon-button trash" aria-label={`Delete ${c.label}`} title={`Delete ${c.label}`} onClick={() => setDeleting(c)}>
                      <TrashIcon />
                    </button>
                  ) : null}
                  {showWorth && !single ? <span className="worth">{c.worth} DKP</span> : null}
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
              const editable = !r.recorded && (edit === "all" || (edit === "own" && mine));
              return (
                <tr key={r.memberId} className={mine ? "mine" : undefined}>
                  <td>
                    <Link href={`/members/${r.memberId}`}>{r.name}</Link>
                    {mine ? <span className="muted small"> (you)</span> : null}
                  </td>
                  {checks.map((c) => {
                    const on = r.ticks.includes(c.id);
                    const manual = r.manual[c.id];
                    return (
                      <td key={c.id}>
                        <span className="check-cell">
                          {editable ? (
                            <input type="checkbox" aria-label={mine ? c.label : `${r.name}: ${c.label}`} checked={on} onChange={(e) => change(r, c.id, e.target.checked)} />
                          ) : r.recorded ? (
                            single ? (on ? "✓" : "") : (r.recorded[c.id] ?? (on ? 0 : ""))
                          ) : on ? (
                            "✓"
                          ) : (
                            ""
                          )}
                          {manual ? <HandIcon label={manual === "self" ? "Member manually input" : "Officer manually input"} /> : null}
                        </span>
                      </td>
                    );
                  })}
                  {everyone.map((e) => (
                    <td key={e.label}>{r.recorded ? (r.recorded[`p${e.payoutTypeId ?? "bonus"}`] ?? "") : r.ticks.length ? "✓" : ""}</td>
                  ))}
                  {showHand ? <td>{r.hand || ""}</td> : null}
                  {showWorth ? <td className="total">{total(r)}</td> : null}
                </tr>
              );
            })}
          </tbody>
          {shown.length ? (
            <tfoot>
              <tr>
                <th scope="row">Total members</th>
                {checks.map((c) => (
                  <td key={c.id}>{shown.filter((r) => r.ticks.includes(c.id) || r.recorded?.[c.id] != null).length}</td>
                ))}
                {everyone.map((e) => (
                  <td key={e.label}>{shown.filter((r) => (r.recorded ? r.recorded[`p${e.payoutTypeId ?? "bonus"}`] != null : r.ticks.length > 0)).length}</td>
                ))}
                {showHand ? <td>{shown.filter((r) => r.hand).length}</td> : null}
                {showWorth ? (
                  <td className="total" title="DKP earned by everyone at this event">
                    {shown.reduce((n, r) => n + total(r), 0)}
                  </td>
                ) : null}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {error ? <p className="msg error">{error}</p> : null}
      {edit === "all" ? (
        <label className="add-attendee">
          Add someone
          <select
            value=""
            onChange={(e) => {
              const m = others.find((x) => x.id === e.target.value);
              if (m) setAdded((a) => [...a, m]);
            }}
          >
            <option value="">{single ? "Pick a member, then tick them" : "Pick a member, then tick their checkpoints"}</option>
            {others.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {deleting ? <DeleteCheckpoint key={deleting.id} check={deleting} showWorth={showWorth} close={() => setDeleting(null)} /> : null}
    </>
  );
}

function DeleteCheckpoint({ check, showWorth, close }: { check: Check; showWorth: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, action, pending] = useActionState(deleteCheckpointAction, {});
  useEffect(() => dialog.current?.showModal(), []);
  useEffect(() => {
    if (state.ok) dialog.current?.close();
  }, [state.at, state.ok]);
  return (
    <dialog ref={dialog} className="modal" onClose={close}>
      <form action={action}>
        <input type="hidden" name="tickId" value={check.id} />
        <h3 style={{ marginTop: 0 }}>Delete {check.label}?</h3>
        <p>
          This removes the whole checkpoint, with the attendance of {check.people} {check.people === 1 ? "person" : "people"}
          {showWorth ? " and the DKP it pays" : ""}.{check.kill ? "" : " The bot won't take it again."} <strong>This can&apos;t be undone.</strong>
        </p>
        {state.error ? <p className="msg error">{state.error}</p> : null}
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            Cancel
          </button>
          <button className="danger" disabled={pending}>
            {pending ? "Deleting…" : "Delete checkpoint"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
