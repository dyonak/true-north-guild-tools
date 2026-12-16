"use client";

import Link from "next/link";
import { useMemo, useState } from "react";

export interface RosterRow {
  id: number;
  name: string;
  level: number | null;
  className: string | null;
  raceName: string | null;
  skillValue: number | null;
  memberId: string;
  memberName: string;
  memberDeparted: boolean;
  /** Only set when someone other than the current player owned it first. */
  originalOwner: string | null;
}

type Key = "memberName" | "name" | "level" | "className" | "raceName" | "skillValue";

/** Roster table whose column headers sort it (click again to reverse). */
export function RosterTable({ rows, skillName }: { rows: RosterRow[]; skillName?: string }) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 } | null>(null);

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const { key, dir } = sort;
    return [...rows].sort((a, b) => {
      const x = a[key];
      const y = b[key];
      // Blanks always go last, whichever way the column is sorted.
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
      return c * dir || a.name.localeCompare(b.name);
    });
  }, [rows, sort]);

  function Th({ k, children }: { k: Key; children: React.ReactNode }) {
    const active = sort?.key === k;
    return (
      <th aria-sort={active ? (sort!.dir === 1 ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          className="sort"
          onClick={() => setSort(active ? { key: k, dir: sort!.dir === 1 ? -1 : 1 } : { key: k, dir: k === "level" || k === "skillValue" ? -1 : 1 })}
        >
          {children}
          <span className="arrow">{active ? (sort!.dir === 1 ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  }

  return (
    <table>
      <thead>
        <tr>
          <Th k="memberName">Player</Th>
          <Th k="name">Character</Th>
          <Th k="level">Level</Th>
          <Th k="className">Class</Th>
          <Th k="raceName">Race</Th>
          {skillName ? <Th k="skillValue">{skillName}</Th> : null}
        </tr>
      </thead>
      <tbody>
        {sorted.map((r) => (
          <tr key={r.id}>
            <td>
              <Link href={`/members/${r.memberId}`}>{r.memberName}</Link>
              {r.memberDeparted ? <span className="badge departed">departed</span> : null}
            </td>
            <td>
              {r.name}
              {r.originalOwner ? <span className="muted small"> · orig. {r.originalOwner}</span> : null}
            </td>
            <td>{r.level ?? "—"}</td>
            <td>{r.className ?? "—"}</td>
            <td>{r.raceName ?? "—"}</td>
            {skillName ? <td>{r.skillValue ?? "—"}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
