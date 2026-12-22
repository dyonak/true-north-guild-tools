"use client";

import { useEffect, useRef, useState } from "react";

/** An item name box that suggests names from the item list as you type. Wiki links and unlisted names are fine too. */
export function ItemNameInput() {
  const [names, setNames] = useState<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  function suggest(text: string) {
    clearTimeout(timer.current);
    const n = ++latest.current;
    const q = text.trim();
    if (q.length < 2 || /^https?:/i.test(q)) return setNames([]);
    timer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/item-names?${new URLSearchParams({ q })}`);
        if (!res.ok) return;
        const body = (await res.json()) as { names: string[] };
        // A slower answer to earlier typing must not replace a newer one.
        if (n === latest.current) setNames(body.names);
      } catch {
        // Suggestions are optional; the box still takes any name.
      }
    }, 200);
  }

  return (
    <>
      <input name="item" list="event-item-names" placeholder="Name or wiki link" required autoComplete="off" maxLength={300} onChange={(e) => suggest(e.target.value)} />
      <datalist id="event-item-names">
        {names.map((n) => (
          <option key={n} value={n} />
        ))}
      </datalist>
    </>
  );
}
