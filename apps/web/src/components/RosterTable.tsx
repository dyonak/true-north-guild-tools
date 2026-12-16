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
  memberUsername: string;
  memberDeparted: boolean;
  /** Only set when someone other than the current player owned it first. */
  originalOwner: string | null;
}

type Key = "memberName" | "name" | "level" | "className" | "raceName" | "skillValue";

/** Quotes a CSV cell when needed, and defuses values a spreadsheet would run as a formula. */
function csvCell(v: string | number | null): string {
  if (v === null) return "";
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

/**
 * Roster table: the search box filters it as you type, column headers sort it
 * (click again to reverse), and Export CSV downloads exactly what is shown.
 * The search box belongs to the filter form (by id), so pressing Filter keeps it.
 */
export function RosterTable({
  rows,
  skillName,
  initialQuery = "",
  formId,
  truncated = false,
}: {
  rows: RosterRow[];
  skillName?: string;
  initialQuery?: string;
  formId?: string;
  truncated?: boolean;
}) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 } | null>(null);
  const [query, setQuery] = useState(initialQuery);

  function onSearch(value: string) {
    setQuery(value);
    // Keep the address in step so a refresh or shared link shows the same list.
    const url = new URL(window.location.href);
    if (value.trim()) url.searchParams.set("q", value);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", url);
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((r) => [r.name, r.memberName, r.memberUsername].some((v) => v.toLowerCase().includes(q)));
  }, [rows, query]);

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const { key, dir } = sort;
    return [...filtered].sort((a, b) => {
      const x = a[key];
      const y = b[key];
      // Blanks always go last, whichever way the column is sorted.
      if (x === null && y === null) return 0;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
      return c * dir || a.name.localeCompare(b.name);
    });
  }, [filtered, sort]);

  function exportCsv() {
    const header = ["Player", "Discord handle", "Character", "Original owner", "Level", "Class", "Race"];
    if (skillName) header.push(skillName);
    header.push("Departed");
    const lines = [header.map(csvCell).join(",")];
    for (const r of sorted) {
      const cells: (string | number | null)[] = [r.memberName, r.memberUsername, r.name, r.originalOwner, r.level, r.className, r.raceName];
      if (skillName) cells.push(r.skillValue);
      cells.push(r.memberDeparted ? "yes" : "");
      lines.push(cells.map(csvCell).join(","));
    }
    // BOM so Excel reads accented names correctly.
    const blob = new Blob(["\uFEFF" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `true-north-roster-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
  }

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
    <>
      <div className="table-tools">
        <label>
          Search
          <input
            type="search"
            name="q"
            form={formId}
            value={query}
            onChange={(e) => onSearch(e.target.value)}
            placeholder="Character or player"
            autoComplete="off"
          />
        </label>
        <span className="muted small" aria-live="polite">
          {sorted.length === rows.length ? rows.length : `${sorted.length} of ${rows.length}`} character
          {rows.length === 1 ? "" : "s"}
          {truncated ? " (first 1000 loaded)" : ""}
        </span>
        <span className="spacer" />
        <button type="button" className="secondary small" onClick={exportCsv} disabled={!sorted.length}>
          Export CSV
        </button>
      </div>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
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
        {!sorted.length ? <p className="muted center" style={{ padding: "2rem 1rem" }}>No characters match.</p> : null}
      </div>
    </>
  );
}
