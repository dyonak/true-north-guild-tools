"use client";

import { startTransition, useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { ActionState } from "@/components/ActionForm";
import { saveGuideBlockAction } from "./actions";

interface Raw {
  title: string;
  text: string;
}

/** One part of the guide with an Edit button that swaps it for a form in the same place. */
export function EditableBlock({
  id,
  raw,
  edited,
  placeholders,
  maxTitle,
  maxText,
  children,
}: {
  id: string;
  raw: Raw;
  /** Changed from the original text, so it can be put back. */
  edited: boolean;
  placeholders: Record<string, string>;
  maxTitle: number;
  maxText: number;
  children: ReactNode;
}) {
  // What the editor started from. Kept apart from `raw`, which the page's live refresh can change meanwhile.
  const [base, setBase] = useState<Raw | null>(null);
  const [state, act, pending] = useActionState<ActionState, FormData>(saveGuideBlockAction, {});
  const [seen, setSeen] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) setBase(null);
  }, [state.at, state.ok]);

  if (!base) {
    return (
      <div className="guide-editable">
        <button
          type="button"
          className="secondary small guide-edit"
          aria-label={`Edit ${raw.title}`}
          onClick={() => {
            setSeen(state.at ?? 0);
            setBase(raw);
          }}
        >
          ✎ Edit
        </button>
        {children}
      </div>
    );
  }

  const send = (reset: boolean) => {
    if (pending || !form.current) return;
    const fd = new FormData(form.current);
    if (reset) fd.set("reset", "1");
    startTransition(() => act(fd));
  };
  const dirty = () => {
    const fd = new FormData(form.current!);
    return fd.get("title") !== base.title || String(fd.get("text")).replace(/\r\n/g, "\n") !== base.text;
  };
  return (
    <form
      ref={form}
      className="panel guide-form"
      onSubmit={(e) => {
        e.preventDefault();
        send(false);
      }}
    >
      <input type="hidden" name="block" value={id} />
      <input type="hidden" name="base.title" value={base.title} />
      <textarea name="base.text" value={base.text} readOnly hidden />
      <label>
        Heading
        <input name="title" defaultValue={base.title} maxLength={maxTitle} required />
      </label>
      <label>
        Text
        <textarea name="text" defaultValue={base.text} maxLength={maxText} rows={Math.min(24, Math.max(4, base.text.split("\n").length + Math.ceil(base.text.length / 90)))} autoFocus />
      </label>
      <details className="muted small">
        <summary>Formatting help</summary>
        <p>
          <code>**bold**</code> <code>*italic*</code> <code>`command`</code> <code>[link text](https://…)</code>. Start a line with <code>- </code> for a bullet,{" "}
          <code>1. </code> for a numbered step, or <code>### </code> for a small heading. Leave a blank line between paragraphs.
        </p>
        <p>
          These fill in by themselves:{" "}
          {Object.entries(placeholders).map(([k, v], i) => (
            <span key={k}>
              {i ? ", " : ""}
              <code>{`{${k}}`}</code> ({v})
            </span>
          ))}
          .
        </p>
      </details>
      <div className="row">
        <button type="submit" disabled={pending}>
          {pending ? "Saving…" : "Save"}
        </button>
        <button type="button" className="secondary" disabled={pending} onClick={() => (!dirty() || window.confirm("Discard your changes?")) && setBase(null)}>
          Cancel
        </button>
        {edited ? (
          <button type="button" className="secondary" disabled={pending} onClick={() => window.confirm("Put the original text back? This part's edits are removed.") && send(true)}>
            Restore original
          </button>
        ) : null}
      </div>
      {state.error && (state.at ?? 0) > seen ? <p className="msg error">{state.error}</p> : null}
    </form>
  );
}
