"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { exitViewAsAction, viewAsAction } from "@/lib/view-as-actions";
import { Submit } from "./ActionForm";

/** Runs a view-as action and comes back to the page that's open. */
function HereForm({ action, className, onDone, children }: { action: (fd: FormData) => Promise<void>; className?: string; onDone?: () => void; children: ReactNode }) {
  return (
    <form
      className={className}
      action={async (fd) => {
        fd.set("path", window.location.pathname + window.location.search);
        await action(fd);
        onDone?.();
      }}
    >
      {children}
    </form>
  );
}

/** Gear beside the role in the header: pick a lower role to see the site as. */
export function ViewAsMenu({ options, current }: { options: { value: string; label: string }[]; current: string | null }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="view-as" ref={ref}>
      <button ref={button} type="button" className="view-as-gear" aria-label="View site as another role" title="View site as another role" aria-expanded={open} onClick={() => setOpen(!open)}>
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M10.3 2h3.4l.5 2.8 1.9.8 2.3-1.6 2.4 2.4-1.6 2.3.8 1.9 2.8.5v3.4l-2.8.5-.8 1.9 1.6 2.3-2.4 2.4-2.3-1.6-1.9.8-.5 2.8h-3.4l-.5-2.8-1.9-.8-2.3 1.6-2.4-2.4 1.6-2.3-.8-1.9-2.8-.5v-3.4l2.8-.5.8-1.9-1.6-2.3 2.4-2.4 2.3 1.6 1.9-.8Z" transform="translate(0 -.3)" />
          <circle cx="12" cy="12" r="3.2" />
        </svg>
      </button>
      {open ? (
        <HereForm action={viewAsAction} className="view-as-menu" onDone={() => setOpen(false)}>
          <div className="muted small">View site as</div>
          {options.map((o) => (
            <button key={o.value} name="role" value={o.value} disabled={o.value === current} aria-current={o.value === current || undefined}>
              {o.label}
            </button>
          ))}
        </HereForm>
      ) : null}
    </div>
  );
}

/** Yellow bar above the header while viewing as a lower role. */
export function ViewAsBar({ label }: { label: string }) {
  return (
    <div className="view-as-bar" role="status">
      <span>
        You are viewing the site as <strong>{label}</strong>
      </span>
      <HereForm action={exitViewAsAction}>
        <Submit className="small">Exit role</Submit>
      </HereForm>
    </div>
  );
}
