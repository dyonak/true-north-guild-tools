"use client";

import { useMemo, useState, type DragEvent, type ReactNode } from "react";

export interface CustomRoleValue {
  id?: number | null;
  name: string;
  classIds: number[];
  required: number;
  allowed: number | null;
}

interface Box {
  key: string;
  /** Taxonomy role id; null for a custom role. */
  groupId: number | null;
  custom?: {
    id: number | null;
    name: string;
    required: number;
    allowed: number | null;
  };
}

let nextKey = 0;

/**
 * Which role each class fills at this event, as boxes of class chips. Drag a
 * class to another box (or click it, then click the box). Custom roles exist
 * for this event only. Sends override.<classId> for classes moved between
 * Taxonomy roles, and custom.<i>.* for the custom roles (with the customRoles
 * marker, so an empty list removes them all).
 */
export function EventRoles({
  groups,
  slots,
  classList,
  overrides,
  customRoles,
  max,
  side,
  help,
}: {
  groups: { id: number; name: string; isDefault: boolean }[];
  slots: { groupId: number; required: number; allowed: number | null }[];
  classList: { id: number; name: string; groupId?: number | null }[];
  overrides: Record<string, number>;
  customRoles: CustomRoleValue[];
  max: number;
  /** Shown beside the role table (cap, minimum level). */
  side: ReactNode;
  /** Shown under the role table. */
  help: ReactNode;
}) {
  const fallback = groups.find((g) => g.isDefault)?.id ?? groups[0]?.id ?? null;
  const usual = (c: { groupId?: number | null }) =>
    c.groupId && groups.some((g) => g.id === c.groupId) ? c.groupId : fallback;
  const boxKey = (groupId: number) => `g${groupId}`;

  const [boxes, setBoxes] = useState<Box[]>(() => [
    ...groups.map((g) => ({ key: boxKey(g.id), groupId: g.id })),
    ...customRoles.map((r) => ({
      key: `c${nextKey++}`,
      groupId: null,
      custom: {
        id: r.id ?? null,
        name: r.name,
        required: r.required,
        allowed: r.allowed,
      },
    })),
  ]);
  // class id → box key
  const [where, setWhere] = useState<Record<number, string>>(() => {
    const out: Record<number, string> = {};
    const customKeys = boxes.filter((b) => b.custom);
    for (const c of classList) {
      const ci = customRoles.findIndex((r) => r.classIds.includes(c.id));
      if (ci >= 0) out[c.id] = customKeys[ci]!.key;
      else {
        const o = overrides[String(c.id)];
        const g = o && groups.some((x) => x.id === o) ? o : usual(c);
        out[c.id] = g ? boxKey(g) : boxes[0]!.key;
      }
    }
    return out;
  });
  const [picked, setPicked] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);

  const move = (classId: number, key: string) => {
    setWhere((w) => ({ ...w, [classId]: key }));
    setPicked(null);
  };
  const addRole = () =>
    setBoxes((b) => [
      ...b,
      {
        key: `c${nextKey++}`,
        groupId: null,
        custom: { id: null, name: "", required: 0, allowed: null },
      },
    ]);
  const removeRole = (key: string) => {
    setBoxes((b) => b.filter((x) => x.key !== key));
    setWhere((w) => {
      const out = { ...w };
      for (const c of classList)
        if (out[c.id] === key)
          out[c.id] = usual(c) ? boxKey(usual(c)!) : boxes[0]!.key;
      return out;
    });
  };
  const setCustom = (key: string, patch: Partial<NonNullable<Box["custom"]>>) =>
    setBoxes((b) =>
      b.map((x) =>
        x.key === key && x.custom
          ? { ...x, custom: { ...x.custom, ...patch } }
          : x,
      ),
    );

  const customBoxes = boxes.filter((b) => b.custom);
  const hidden = useMemo(() => {
    const fields: { name: string; value: string }[] = [];
    for (const c of classList) {
      const box = boxes.find((b) => b.key === where[c.id]);
      if (box?.groupId && box.groupId !== usual(c))
        fields.push({ name: `override.${c.id}`, value: String(box.groupId) });
    }
    customBoxes.forEach((b, i) => {
      if (b.custom!.id)
        fields.push({ name: `custom.${i}.id`, value: String(b.custom!.id) });
      for (const c of classList)
        if (where[c.id] === b.key)
          fields.push({ name: `custom.${i}.class`, value: String(c.id) });
    });
    return fields;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes, where, classList]);

  const onDrop = (e: DragEvent, key: string) => {
    e.preventDefault();
    const id = Number(e.dataTransfer.getData("text/plain"));
    if (id) move(id, key);
    setOver(null);
  };

  const moved = classList.some((c) => {
    const box = boxes.find((x) => x.key === where[c.id]);
    return !box?.groupId || box.groupId !== usual(c);
  });
  return (
    <>
      <div className="row">
        <table className="slots">
          <thead>
            <tr>
              <th>Role</th>
              <th>Required</th>
              <th>Allowed</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const sl = slots.find((x) => x.groupId === g.id);
              return (
                <tr key={g.id}>
                  <td>{g.name}</td>
                  <td>
                    <input
                      name={`slot.${g.id}.required`}
                      type="number"
                      min={0}
                      max={100}
                      defaultValue={sl?.required || ""}
                      placeholder="0"
                      aria-label={`${g.name} required`}
                    />
                  </td>
                  <td>
                    <input
                      name={`slot.${g.id}.allowed`}
                      type="number"
                      min={0}
                      max={100}
                      defaultValue={sl?.allowed ?? ""}
                      placeholder="any"
                      aria-label={`${g.name} allowed`}
                    />
                  </td>
                </tr>
              );
            })}
            {customBoxes.map((b, i) => (
              <tr key={b.key} className="custom-row">
                <td>
                  {b.custom!.name || <span className="muted">(new role)</span>}{" "}
                  <span className="badge">this event</span>
                </td>
                <td>
                  <input
                    name={`custom.${i}.required`}
                    type="number"
                    min={0}
                    max={100}
                    value={b.custom!.required || ""}
                    placeholder="0"
                    onChange={(e) =>
                      setCustom(b.key, {
                        required: Number(e.target.value) || 0,
                      })
                    }
                    aria-label={`${b.custom!.name || "Custom role"} required`}
                  />
                </td>
                <td>
                  <input
                    name={`custom.${i}.allowed`}
                    type="number"
                    min={0}
                    max={100}
                    value={b.custom!.allowed ?? ""}
                    placeholder="any"
                    onChange={(e) =>
                      setCustom(b.key, {
                        allowed:
                          e.target.value === "" ? null : Number(e.target.value),
                      })
                    }
                    aria-label={`${b.custom!.name || "Custom role"} allowed`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {side}
      </div>
      {help}
      <details open={moved || customBoxes.length > 0}>
        <summary>
          Advanced: which role each class fills, and custom roles for this event
        </summary>
        <div className="role-board" style={{ marginTop: "0.5rem" }}>
          <input type="hidden" name="customRoles" value="1" />
          {hidden.map((f, i) => (
            <input
              key={`${f.name}-${f.value}-${i}`}
              type="hidden"
              name={f.name}
              value={f.value}
            />
          ))}
          <div className="row" style={{ marginBottom: "0.5rem" }}>
            <button
              type="button"
              className="secondary"
              onClick={addRole}
              disabled={customBoxes.length >= max}
            >
              + Add custom role
            </button>
            <span className="muted small">
              Drag a class to another role, or click a class and then the role.
              Custom roles are for this event only.
            </span>
          </div>
          <div className="role-boxes">
            {boxes.map((b) => {
              const ci = customBoxes.indexOf(b);
              const name = b.custom
                ? b.custom.name
                : groups.find((g) => g.id === b.groupId)?.name;
              return (
                <div
                  key={b.key}
                  className={`role-box${b.custom ? " custom" : ""}${over === b.key ? " over" : ""}${picked !== null ? " target" : ""}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setOver(b.key);
                  }}
                  onDragLeave={() => setOver((o) => (o === b.key ? null : o))}
                  onDrop={(e) => onDrop(e, b.key)}
                  onClick={() => picked !== null && move(picked, b.key)}
                >
                  <div className="role-box-head">
                    {b.custom ? (
                      <>
                        <input
                          name={`custom.${ci}.name`}
                          value={b.custom.name}
                          onChange={(e) =>
                            setCustom(b.key, { name: e.target.value })
                          }
                          onClick={(e) => e.stopPropagation()}
                          placeholder="Role name"
                          maxLength={40}
                          required
                          aria-label="Custom role name"
                        />
                        <button
                          type="button"
                          className="link small"
                          onClick={(e) => (
                            e.stopPropagation(),
                            removeRole(b.key)
                          )}
                          aria-label={`Remove ${name || "custom role"}`}
                        >
                          Remove
                        </button>
                      </>
                    ) : (
                      <strong>{name}</strong>
                    )}
                  </div>
                  <div className="role-chips">
                    {classList
                      .filter((c) => where[c.id] === b.key)
                      .map((c) => (
                        <span
                          key={c.id}
                          className={`role-chip${picked === c.id ? " picked" : ""}${b.groupId && b.groupId !== usual(c) ? " moved" : ""}`}
                          draggable
                          role="button"
                          tabIndex={0}
                          onDragStart={(e) =>
                            e.dataTransfer.setData("text/plain", String(c.id))
                          }
                          onClick={(e) => {
                            e.stopPropagation();
                            setPicked((p) => (p === c.id ? null : c.id));
                          }}
                          onKeyDown={(e) =>
                            (e.key === "Enter" || e.key === " ") &&
                            (e.preventDefault(),
                            setPicked((p) => (p === c.id ? null : c.id)))
                          }
                          title="Drag to another role, or click and then click a role"
                        >
                          {c.name}
                        </span>
                      ))}
                    {!classList.some((c) => where[c.id] === b.key) ? (
                      <span className="muted small">Drop classes here</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </details>
    </>
  );
}
