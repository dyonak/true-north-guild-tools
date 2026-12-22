"use client";

import Link from "next/link";
import { Fragment, useEffect, useMemo, useState } from "react";
import { groupRoster } from "@/lib/roster-groups";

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
  /** Points: this character's balance, and its member's total (null when points aren't shown). */
  dkp?: number | null;
  memberDkp?: number | null;
  /** What the DKP column shows and sorts by: the member's total (pooled) or the character's own. */
  dkpShown?: number | null;
  /** The member's 30-day attendance: percent (null when no events were held) and events attended. Pooled only. */
  attendance?: number | null;
  attended?: number;
}

type Key = "memberName" | "name" | "level" | "className" | "raceName" | "skillValue" | "dkpShown" | "attendance";

const NUMERIC = new Set<Key>(["level", "skillValue", "dkpShown", "attendance"]);

/** Quotes a CSV cell when needed, and defuses values a spreadsheet would run as a formula. */
function csvCell(v: string | number | null): string {
  if (v === null) return "";
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

const EXPAND_ALL_KEY = "roster.expandAll";

/**
 * Roster table: one row per member (their highest-level character), which
 * opens to list every character. The search box filters it as you type and
 * opens a member when it matches an alt; column headers sort it (click again
 * to reverse); Export CSV downloads every character in the shown groups.
 * With pooled points the collapsed row is the member (points and attendance)
 * and the character columns appear only while some member is open.
 * The search box belongs to the filter form (by id), so pressing Filter keeps it.
 */
export function RosterTable({
  rows,
  skillName,
  initialQuery = "",
  formId,
  truncated = false,
  dkpMode = null,
  attendanceEvents = 0,
  filtered = false,
}: {
  /** Show the DKP column: pooled = one line per member with their total; character = each character's own. */
  dkpMode?: "pooled" | "character" | null;
  /** How many events the attendance percentages are out of. */
  attendanceEvents?: number;
  /** True when the page is filtered by something about the characters. */
  filtered?: boolean;
  rows: RosterRow[];
  skillName?: string;
  initialQuery?: string;
  formId?: string;
  truncated?: boolean;
}) {
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 } | null>(null);
  const [query, setQuery] = useState(initialQuery);
  const [expandAll, setExpandAll] = useState(false);
  // Members opened or closed by hand, as exceptions to the Expand All switch.
  const [flipped, setFlipped] = useState<Set<string>>(new Set());

  const pooled = dkpMode === "pooled";
  // A character filter opens every member line, so the matches are in view.
  const openForFilter = pooled && filtered;

  useEffect(() => {
    setExpandAll(openForFilter || localStorage.getItem(EXPAND_ALL_KEY) === "1");
    setFlipped(new Set());
  }, [openForFilter]);

  function onExpandAll(on: boolean) {
    setExpandAll(on);
    setFlipped(new Set());
    localStorage.setItem(EXPAND_ALL_KEY, on ? "1" : "0");
  }

  function toggle(memberId: string) {
    setFlipped((prev) => {
      const next = new Set(prev);
      if (!next.delete(memberId)) next.add(memberId);
      return next;
    });
  }

  function onSearch(value: string) {
    setQuery(value);
    // Keep the address in step so a refresh or shared link shows the same list.
    const url = new URL(window.location.href);
    if (value.trim()) url.searchParams.set("q", value);
    else url.searchParams.delete("q");
    window.history.replaceState(null, "", url);
  }

  const sorted = useMemo(() => {
    if (!sort) return rows;
    const { key, dir } = sort;
    return [...rows].sort((a, b) => {
      const x = a[key];
      const y = b[key];
      // Blanks always go last, whichever way the column is sorted.
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
      return c * dir || a.name.localeCompare(b.name);
    });
  }, [rows, sort]);

  const groups = useMemo(
    () => groupRoster(sorted, query, (id) => expandAll !== flipped.has(id), pooled),
    [sorted, query, expandAll, flipped, pooled],
  );
  const anyOpen = groups.some((g) => g.open);
  const q = query.trim().toLowerCase();
  // What a search matched, for the count and the CSV: every character of a
  // member matched by player name, else the matching characters.
  const matched = useMemo(
    () =>
      groups.flatMap((g) =>
        !q || [g.lead.memberName, g.lead.memberUsername].some((v) => v.toLowerCase().includes(q))
          ? g.chars
          : g.chars.filter((r) => r.name.toLowerCase().includes(q)),
      ),
    [groups, q],
  );

  function exportCsv() {
    const header = ["Player", "Discord handle", "Character", "Original owner", "Level", "Class", "Race"];
    if (skillName) header.push(skillName);
    if (dkpMode) header.push("Character DKP", "Member DKP");
    if (pooled) header.push("30 Day RA %");
    header.push("Departed");
    const lines = [header.map(csvCell).join(",")];
    for (const r of matched) {
      const cells: (string | number | null)[] = [r.memberName, r.memberUsername, r.name, r.originalOwner, r.level, r.className, r.raceName];
      if (skillName) cells.push(r.skillValue);
      if (dkpMode) cells.push(r.dkp ?? 0, r.memberDkp ?? 0);
      if (pooled) cells.push(r.attendance ?? null);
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

  function Th({ k, className, title, children }: { k: Key; className?: string; title?: string; children: React.ReactNode }) {
    const active = sort?.key === k;
    return (
      <th className={className} title={title} aria-sort={active ? (sort!.dir === 1 ? "ascending" : "descending") : "none"}>
        <button
          type="button"
          className="sort"
          onClick={() => setSort(active ? { key: k, dir: sort!.dir === 1 ? -1 : 1 } : { key: k, dir: NUMERIC.has(k) ? -1 : 1 })}
        >
          {children}
          <span className="arrow">{active ? (sort!.dir === 1 ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  }

  const characterHeads = (
    <>
      <Th k="name">Character</Th>
      <Th k="level">Level</Th>
      <Th k="className">Class</Th>
      <Th k="raceName">Race</Th>
      {skillName ? <Th k="skillValue">{skillName}</Th> : null}
    </>
  );
  const characterCells = (r: RosterRow) => (
    <>
      <td>
        {r.name}
        {r.originalOwner ? <span className="muted small"> · orig. {r.originalOwner}</span> : null}
      </td>
      <td>{r.level ?? "—"}</td>
      <td>{r.className ?? "—"}</td>
      <td>{r.raceName ?? "—"}</td>
      {skillName ? <td>{r.skillValue ?? "—"}</td> : null}
    </>
  );

  /** One line per member, with their characters on lines of their own below it. */
  const memberTable = (
    <table className="member-lines">
      <thead>
        <tr>
          <Th k="memberName" className="ml-player">Player</Th>
          <Th k="dkpShown" className="ml-num">DKP</Th>
          <Th k="attendance" className="ml-num" title={`Share of the guild's ${attendanceEvents} event${attendanceEvents === 1 ? "" : "s"} in the last 30 days that they attended`}>
            30 Day RA %
          </Th>
          {anyOpen ? characterHeads : <td />}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => {
          const m = g.lead;
          const full = g.shown.length === g.chars.length;
          return (
            <Fragment key={g.memberId}>
              <tr className={`group-head expandable${g.open ? " open" : ""}`} onClick={() => toggle(g.memberId)}>
                <td>
                  <button
                    type="button"
                    className="expander"
                    aria-expanded={full}
                    aria-label={`${full ? "Hide" : "Show all"} ${m.memberName}'s characters`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(g.memberId);
                    }}
                  >
                    {full ? "▾" : "▸"}
                  </button>
                  <Link href={`/members/${m.memberId}`} onClick={(e) => e.stopPropagation()}>
                    {m.memberName}
                  </Link>
                  {m.memberDeparted ? <span className="badge departed">departed</span> : null}
                </td>
                <td className={`dkp-amount${(m.memberDkp ?? 0) < 0 ? " dkp-neg" : ""}`}>{m.memberDkp ?? 0}</td>
                <td className="dkp-amount" title={m.attendance == null ? "No events in the last 30 days" : `${m.attended ?? 0} of ${attendanceEvents} events`}>
                  {m.attendance == null ? "—" : `${m.attendance}%`}
                </td>
                <td colSpan={anyOpen ? (skillName ? 5 : 4) : 1} />
              </tr>
              {g.shown.map((r) => (
                <tr key={r.id} className="group-alt">
                  <td colSpan={3} />
                  {characterCells(r)}
                </tr>
              ))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );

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
          {groups.length} player{groups.length === 1 ? "" : "s"} ·{" "}
          {matched.length === rows.length ? rows.length : `${matched.length} of ${rows.length}`} character
          {rows.length === 1 ? "" : "s"}
          {truncated ? " (first 1000 loaded)" : ""}
        </span>
        <span className="spacer" />
        <label className="switch">
          <input type="checkbox" role="switch" checked={expandAll} onChange={(e) => onExpandAll(e.target.checked)} />
          <span className="track" aria-hidden="true" />
          Expand All Characters
        </label>
        <button type="button" className="secondary small" onClick={exportCsv} disabled={!matched.length}>
          Export CSV
        </button>
      </div>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
    {pooled ? memberTable : <table>
      <thead>
        <tr>
          <Th k="memberName">Player</Th>
          {characterHeads}
          {dkpMode ? <Th k="dkpShown">DKP</Th> : null}
        </tr>
      </thead>
      <tbody>
        {groups.map((g) => {
          const more = g.chars.length - 1;
          const hidden = g.chars.length - g.shown.length;
          const full = hidden === 0;
          return (
            <Fragment key={g.memberId}>
              {g.shown.map((r, i) => {
                const head = i === 0;
                const canToggle = head && more > 0;
                return (
                  <tr
                    key={r.id}
                    className={`${head ? "group-head" : "group-alt"}${canToggle ? " expandable" : ""}${g.open ? " open" : ""}`}
                    onClick={canToggle ? () => toggle(g.memberId) : undefined}
                  >
                    <td>
                      {head ? (
                        <>
                          {canToggle ? (
                            <button
                              type="button"
                              className="expander"
                              aria-expanded={full}
                              aria-label={`${full ? "Hide" : "Show all"} ${r.memberName}'s characters`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggle(g.memberId);
                              }}
                            >
                              {full ? "▾" : "▸"}
                            </button>
                          ) : (
                            <span className="expander-gap" />
                          )}
                          <Link href={`/members/${r.memberId}`} onClick={(e) => e.stopPropagation()}>
                            {r.memberName}
                          </Link>
                          {r.memberDeparted ? <span className="badge departed">departed</span> : null}
                          {hidden > 0 ? (
                            <span className="badge" title={`${hidden} more character${hidden === 1 ? "" : "s"}`}>+{hidden}</span>
                          ) : null}
                        </>
                      ) : null}
                    </td>
                    {characterCells(r)}
                    {dkpMode ? (
                      <td className={`dkp-amount${(r.dkpShown ?? 0) < 0 ? " dkp-neg" : ""}`}>
                        {r.dkpShown ?? 0}
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </Fragment>
          );
        })}
      </tbody>
    </table>}
        {!groups.length ? <p className="muted center" style={{ padding: "2rem 1rem" }}>No characters match.</p> : null}
      </div>
    </>
  );
}
