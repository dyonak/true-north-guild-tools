"use client";

import Link from "next/link";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import type { ItemRow } from "@tn/core";
import { ItemCard } from "./ItemLink";

export interface StatColumn {
  key: string;
  label: string;
  title?: string;
}

type SortKey = "name" | "slot" | string;
interface Sort {
  key: SortKey;
  dir: 1 | -1;
}

const PAGE = 100;

/** Reads the filters from the address, so a filtered list can be shared or reloaded. */
function initial() {
  if (typeof window === "undefined") return { q: "", cls: "", race: "", slot: "", sort: null as Sort | null };
  const p = new URLSearchParams(window.location.search);
  const s = p.get("sort");
  const sort = s ? { key: s.replace(/^-/, ""), dir: (s.startsWith("-") ? -1 : 1) as 1 | -1 } : null;
  return { q: p.get("q") ?? "", cls: p.get("class") ?? "", race: p.get("race") ?? "", slot: p.get("slot") ?? "", sort };
}

function usable(codes: string[] | "all", want: string) {
  return !want || codes === "all" || codes.includes(want);
}

/**
 * The Items tab: every item, searched as you type, filtered by class, race and
 * slot, sortable by any stat. Names link to the item's page; hovering a name
 * shows its stat card.
 */
export function ItemTable({
  rows,
  columns,
  classes,
  races,
}: {
  rows: ItemRow[];
  columns: StatColumn[];
  classes: [string, string][];
  races: [string, string][];
}) {
  const [query, setQuery] = useState("");
  const [cls, setCls] = useState("");
  const [race, setRace] = useState("");
  const [slot, setSlot] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const [shown, setShown] = useState(PAGE);
  const [hover, setHover] = useState<{ row: ItemRow; top: number; left: number } | null>(null);

  // Filters from the address are applied after the first render (the server can't see them).
  useEffect(() => {
    const i = initial();
    setQuery(i.q);
    setCls(i.cls);
    setRace(i.race);
    setSlot(i.slot);
    setSort(i.sort);
  }, []);

  // Keep the address in step, without adding history entries.
  useEffect(() => {
    const p = new URLSearchParams();
    if (query.trim()) p.set("q", query.trim());
    if (cls) p.set("class", cls);
    if (race) p.set("race", race);
    if (slot) p.set("slot", slot);
    if (sort) p.set("sort", `${sort.dir === -1 ? "-" : ""}${sort.key}`);
    const qs = p.toString();
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
    setShown(PAGE);
  }, [query, cls, race, slot, sort]);

  const slots = useMemo(() => {
    const set = new Set<string>();
    for (const r of rows) for (const s of (r.slot ?? "").split(/[\s,]+/)) if (s) set.add(s.toUpperCase());
    return [...set].sort();
  }, [rows]);

  const q = useDeferredValue(query.trim().toLowerCase());
  const filtered = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!q || r.name.toLowerCase().includes(q)) &&
          usable(r.classes, cls) &&
          usable(r.races, race) &&
          (!slot || (r.slot ?? "").toUpperCase().split(/[\s,]+/).includes(slot)),
      ),
    [rows, q, cls, race, slot],
  );

  const sorted = useMemo(() => {
    if (!sort) return filtered;
    const { key, dir } = sort;
    const val = (r: ItemRow): string | number | null =>
      key === "name" ? r.name : key === "slot" ? r.slot : ((r.n as Record<string, number | undefined>)[key] ?? null);
    return [...filtered].sort((a, b) => {
      const x = val(a);
      const y = val(b);
      // Items without the stat always go last, whichever way the column is sorted.
      if (x === null && y === null) return a.name.localeCompare(b.name);
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), undefined, { sensitivity: "base" });
      return c * dir || a.name.localeCompare(b.name);
    });
  }, [filtered, sort]);

  function Th({ k, children, title, num }: { k: SortKey; children: React.ReactNode; title?: string; num?: boolean }) {
    const active = sort?.key === k;
    return (
      <th className={num ? "num" : undefined} aria-sort={active ? (sort!.dir === 1 ? "ascending" : "descending") : "none"} title={title}>
        <button
          type="button"
          className="sort"
          // Stats sort highest first; names and slots A to Z.
          onClick={() => setSort(active ? { key: k, dir: sort!.dir === 1 ? -1 : 1 } : { key: k, dir: num ? -1 : 1 })}
        >
          {children}
          <span className="arrow">{active ? (sort!.dir === 1 ? "▲" : "▼") : "↕"}</span>
        </button>
      </th>
    );
  }

  function showCard(row: ItemRow, el: HTMLElement) {
    const r = el.getBoundingClientRect();
    const left = Math.max(8, Math.min(r.left, window.innerWidth - 290));
    const below = r.bottom + 6;
    // Open upward near the bottom of the window.
    const top = below + 260 > window.innerHeight ? Math.max(8, r.top - 6 - 260) : below;
    setHover({ row, top, left });
  }

  const reset = () => {
    setQuery("");
    setCls("");
    setRace("");
    setSlot("");
    setSort(null);
  };

  return (
    <>
      <div className="panel row items-filters">
        <label>
          Search
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Item name" autoComplete="off" autoFocus />
        </label>
        <label>
          Class
          <select value={cls} onChange={(e) => setCls(e.target.value)}>
            <option value="">Any</option>
            {classes.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Race
          <select value={race} onChange={(e) => setRace(e.target.value)}>
            <option value="">Any</option>
            {races.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Slot
          <select value={slot} onChange={(e) => setSlot(e.target.value)}>
            <option value="">Any</option>
            {slots.map((s) => (
              <option key={s} value={s}>
                {s.charAt(0) + s.slice(1).toLowerCase()}
              </option>
            ))}
          </select>
        </label>
        {query || cls || race || slot || sort ? (
          <button type="button" className="secondary small" onClick={reset}>
            Clear
          </button>
        ) : null}
      </div>
      <p className="muted small" aria-live="polite">
        {sorted.length === rows.length ? `${rows.length} items` : `${sorted.length} of ${rows.length} items`}
        {cls || race ? " (items the wiki lists for that class or race; items with no class or race info are left out)" : ""}
      </p>
      <div className="items-table-wrap" onScroll={() => setHover(null)}>
        <table className="items-table">
          <thead>
            <tr>
              <th colSpan={2} />
              <th colSpan={columns.length} className="stat-head">
                Stats
              </th>
            </tr>
            <tr>
              <Th k="name">Name</Th>
              <Th k="slot">Slot</Th>
              {columns.map((c) => (
                <Th key={c.key} k={c.key} title={c.title ?? c.label} num>
                  {c.label}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.slice(0, shown).map((r) => (
              <tr key={r.id}>
                <td className="item-name">
                  <Link
                    href={`/items/${r.id}`}
                    onMouseEnter={(e) => showCard(r, e.currentTarget)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={(e) => showCard(r, e.currentTarget)}
                    onBlur={() => setHover(null)}
                  >
                    {r.name}
                  </Link>
                </td>
                <td>{r.slot ?? ""}</td>
                {columns.map((c) => {
                  const v = (r.n as Record<string, number | undefined>)[c.key];
                  return (
                    <td key={c.key} className={v === undefined ? "num zero" : "num"}>
                      {v === undefined ? "·" : v}
                    </td>
                  );
                })}
              </tr>
            ))}
            {!sorted.length ? (
              <tr>
                <td colSpan={columns.length + 2} className="muted">
                  No items match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
      {sorted.length > shown ? (
        <p>
          <button type="button" className="secondary" onClick={() => setShown((n) => n + PAGE * 2)}>
            Show more ({sorted.length - shown} left)
          </button>
        </p>
      ) : null}
      {hover ? (
        <div className="item-float" style={{ top: hover.top, left: hover.left }}>
          <ItemCard item={hover.row} />
        </div>
      ) : null}
    </>
  );
}
