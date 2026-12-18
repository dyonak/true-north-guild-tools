"use client";

import { useState } from "react";

export interface CustomRoleValue {
  id?: number | null;
  name: string;
  classIds: number[];
  required: number;
  allowed: number | null;
}

let nextKey = 0;

/**
 * Roles for this event only (they never show in Taxonomy). Fields:
 * custom.<i>.id / .name / .required / .allowed and one custom.<i>.class per
 * ticked class. The hidden customRoles field says the list was sent, so an
 * empty list removes them all.
 */
export function CustomRolesFields({ roles, classList, max }: { roles: CustomRoleValue[]; classList: { id: number; name: string }[]; max: number }) {
  const [rows, setRows] = useState(() => roles.map((r) => ({ ...r, key: nextKey++ })));
  const add = () => setRows((r) => [...r, { id: null, name: "", classIds: [], required: 0, allowed: null, key: nextKey++ }]);
  return (
    <div className="custom-roles">
      <input type="hidden" name="customRoles" value="1" />
      {rows.map((r, i) => (
        <fieldset key={r.key} className="custom-role">
          {r.id ? <input type="hidden" name={`custom.${i}.id`} value={r.id} /> : null}
          <div className="row">
            <label>
              Role name
              <input name={`custom.${i}.name`} defaultValue={r.name} maxLength={40} placeholder="e.g. Pullers" required />
            </label>
            <label>
              Required
              <input name={`custom.${i}.required`} type="number" min={0} max={100} defaultValue={r.required || ""} placeholder="0" />
            </label>
            <label>
              Allowed
              <input name={`custom.${i}.allowed`} type="number" min={0} max={100} defaultValue={r.allowed ?? ""} placeholder="any" />
            </label>
            <button type="button" className="secondary" onClick={() => setRows((all) => all.filter((x) => x.key !== r.key))}>
              Remove role
            </button>
          </div>
          <div className="class-checks">
            {classList.map((c) => (
              <label key={c.id} className="check">
                <input type="checkbox" name={`custom.${i}.class`} value={c.id} defaultChecked={r.classIds.includes(c.id)} /> {c.name}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      {rows.length < max ? (
        <button type="button" className="secondary" onClick={add}>
          + Add a custom role
        </button>
      ) : null}
    </div>
  );
}
