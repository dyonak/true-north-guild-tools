"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

const INTERVAL_MS = 10_000;

/**
 * Reloads the audit log every 10 seconds so new entries flow in. Only mounted
 * when no filters are set; skips ticks while the browser tab is hidden.
 */
export function AuditLive() {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = setInterval(tick, INTERVAL_MS);
    // Catch up right away when the tab comes back into view.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router]);
  return (
    <span className="small muted" title="New entries appear every 10 seconds">
      <span className="live-dot" aria-hidden /> Live
    </span>
  );
}
