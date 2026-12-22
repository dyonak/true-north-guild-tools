"use client";

import { startTransition, useActionState, useEffect, useRef, type ReactNode } from "react";
import { useFormStatus } from "react-dom";

export interface ActionState {
  ok?: string;
  error?: string;
  at?: number;
}

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** A form bound to a server action that shows the action's result inline. */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess = false,
  confirm,
  keepValues = false,
}: {
  action: Action;
  children: ReactNode;
  className?: string;
  resetOnSuccess?: boolean;
  confirm?: string;
  /** Keep what was typed after submitting (React otherwise resets the form), for long forms like Settings. */
  keepValues?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (resetOnSuccess && state.ok) ref.current?.reset();
  }, [state.at, state.ok, resetOnSuccess]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) {
          e.preventDefault();
          return;
        }
        if (keepValues) {
          e.preventDefault();
          if (pending) return; // A second click while saving must not submit twice.
          const fd = new FormData(e.currentTarget);
          startTransition(() => formAction(fd));
        }
      }}
    >
      {children}
      {keepValues && pending ? <p className="muted small">Saving…</p> : null}
      {state.error ? <p className="msg error">{state.error}</p> : null}
      {state.ok ? <p className="msg ok">{state.ok}</p> : null}
    </form>
  );
}

export function Submit({ children, className }: { children: ReactNode; className?: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={pending} className={className}>
      {pending ? "Working…" : children}
    </button>
  );
}
