"use client";

import { useState } from "react";
import { useDraftType } from "./EventDraft";

type TypeOpt = { id: number; name: string; active: boolean; link: "none" | "optional" | "required"; dkp: boolean };
type MobOpt = { id: number; name: string; active: boolean };

/**
 * Event type and mob pickers. The mob box follows the type's Link to Mob:
 * hidden for "none", optional, or required.
 */
export function TypeMobFields({
  types,
  mobs,
  typeId,
  mobId,
  allowNone,
  children,
}: {
  /** Only the types this person may pick: their role allows them, and they match the event's kind when editing. */
  types: TypeOpt[];
  mobs: MobOpt[];
  typeId: number | null;
  mobId: number | null;
  /** Whether "(none)" is offered: officers, on events that award DKP. */
  allowNone: boolean;
  children?: React.ReactNode;
}) {
  const [type, setTypeState] = useState(typeId === null ? "" : String(typeId));
  const draft = useDraftType();
  const setType = (v: string) => {
    setTypeState(v);
    draft.setTypeId(v);
  };
  const link = types.find((t) => String(t.id) === type)?.link ?? "optional";
  return (
    <>
      <label>
        Event type
        <select name="typeId" value={type} onChange={(e) => setType(e.target.value)} required={!allowNone}>
          {allowNone ? <option value="">(none)</option> : null}
          {types
            .filter((t) => t.active || t.id === typeId)
            .map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {t.dkp ? "" : " (no DKP)"}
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
