"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Reloads the page's data every few seconds so changes flow in. Skips ticks
 * while the browser tab is hidden.
 */
export function LiveRefresh({ seconds, title }: { seconds: number; title: string }) {
  const router = useRouter();
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const id = setInterval(tick, seconds * 1000);
    // Catch up right away when the tab comes back into view.
    document.addEventListener("visibilitychange", tick);
    return () => {
      clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [router, seconds]);
  return (
    <span className="small muted" title={title}>
      <span className="live-dot" aria-hidden /> Live
    </span>
  );
}

/** The audit log's live updates. Only mounted when no filters are set. */
export function AuditLive() {
  return <LiveRefresh seconds={10} title="New entries appear every 10 seconds" />;
}
