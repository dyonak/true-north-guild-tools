"use client";

import { useState } from "react";

/**
 * A raid mob's value for one event type payout. Starts at the event type's
 * amount; a gold asterisk follows the box while it still matches that default
 * (saved as "use the default", so it keeps following the event type).
 */
export function MobValueInput({ name, def, own }: { name: string; def: number; own: number | null }) {
  const [value, setValue] = useState(String(own ?? def));
  const isDefault = value.trim() === "" || Number(value) === def;
  return (
    <span className="mob-value">
      <input name={name} type="number" min={0} max={100000} step={1} value={value} onChange={(e) => setValue(e.target.value)} className="num-input" />
      <span className="default-mark" aria-label={isDefault ? "Event type default" : undefined} title={isDefault ? "Event type default" : undefined}>
        {isDefault ? "*" : ""}
      </span>
    </span>
  );
}
