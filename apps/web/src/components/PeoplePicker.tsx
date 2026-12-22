"use client";

import { useState } from "react";

/** Pick several members from a searchable list; sends each as a "memberId" field. */
export function PeoplePicker({ people }: { people: { id: string; name: string; attended: boolean }[] }) {
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const attended = people.filter((p) => p.attended);
  return (
    <div className="people-picker">
      {picked.map((id) => (
        <input key={id} type="hidden" name="memberId" value={id} />
      ))}
      <div className="row">
        <label className="grow">
          People{picked.length ? ` (${picked.length} picked)` : ""}
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Find a member" />
        </label>
        {attended.length ? (
          <button type="button" className="secondary" onClick={() => setPicked([...new Set([...picked, ...attended.map((p) => p.id)])])}>
            Pick everyone who attended
          </button>
        ) : null}
        <button type="button" className="secondary" disabled={!picked.length} onClick={() => setPicked([])}>
          Clear
        </button>
      </div>
      <div className="people-list">
        {people
          .filter((p) => !q || p.name.toLowerCase().includes(q) || picked.includes(p.id))
          .map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={picked.includes(p.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, p.id] : picked.filter((x) => x !== p.id))} />
              {p.name}
            </label>
          ))}
      </div>
    </div>
  );
}
