"use client";

import { useState } from "react";

type TypeOpt = { id: number; name: string; active: boolean; link: "none" | "optional" | "required" };
type MobOpt = { id: number; name: string; active: boolean };

/**
 * Event type and mob pickers. The mob box follows the type's Link to Mob:
 * hidden for "none", optional, or required.
 */
export function TypeMobFields({ types, mobs, typeId, mobId, children }: { types: TypeOpt[]; mobs: MobOpt[]; typeId: number | null; mobId: number | null; children?: React.ReactNode }) {
  const [type, setType] = useState(typeId === null ? "" : String(typeId));
  const link = types.find((t) => String(t.id) === type)?.link ?? "optional";
  return (
    <>
      <label>
        Event type
        <select name="typeId" value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">(none)</option>
          {types
            .filter((t) => t.active || t.id === typeId)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
        </select>
      </label>
      {children}
      {link === "none" ? (
        <label>
          Mob
          <select name="mobId" value="" disabled>
            <option value="">This event type has no mob</option>
          </select>
        </label>
      ) : (
        <label>
          {link === "required" ? "Mob (required)" : "Mob (optional)"}
          <select name="mobId" defaultValue={mobId ?? ""} required={link === "required"}>
            <option value="">(none)</option>
            {mobs
              .filter((m) => m.active || m.id === mobId)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
      )}
    </>
  );
}
