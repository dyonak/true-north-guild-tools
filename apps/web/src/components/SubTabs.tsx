"use client";

import { useState, type ReactNode } from "react";

/** Tabs inside a panel. Opens on `initial` until someone picks one, so the default can move on while the page is open. */
export function SubTabs({ label, tabs, initial }: { label: string; tabs: { key: string; label: string; content: ReactNode }[]; initial: string }) {
  const [picked, setPicked] = useState<string | null>(null);
  const current = tabs.find((t) => t.key === picked) ?? tabs.find((t) => t.key === initial) ?? tabs[0];
  return (
    <>
      <div className="subtabs inner" role="tablist" aria-label={label}>
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={t === current} onClick={() => setPicked(t.key)}>
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={current?.label}>
        {current?.content}
      </div>
    </>
  );
}
