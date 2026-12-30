/** Searching and sorting for the roster's two views, kept apart from the table so it can be tested. */

export type RosterView = "members" | "characters";

const has = (v: string | null | undefined, q: string) => !!v && v.toLowerCase().includes(q);

/** Characters whose own name or player matches the search. */
export function searchCharacters<C extends { name: string; memberName: string; memberUsername: string }>(chars: C[], query: string): C[] {
  const q = query.trim().toLowerCase();
  if (!q) return chars;
  return chars.filter((c) => has(c.name, q) || has(c.memberName, q) || has(c.memberUsername, q));
}

/** Members whose name, handle or any character's name matches the search. */
export function searchMembers<M extends { name: string; username: string; characterNames: string[] }>(list: M[], query: string): M[] {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter((m) => has(m.name, q) || has(m.username, q) || m.characterNames.some((n) => has(n, q)));
}

/**
 * Sorts by one value per row. Numbers compare as numbers, text without regard
 * to case. Blanks always go last, whichever way the column is sorted; ties
 * keep the order the rows came in.
 */
export function sortBy<R>(rows: R[], value: (r: R) => string | number | null | undefined, dir: 1 | -1): R[] {
  return rows
    .map((r, i) => ({ r, i, v: value(r) }))
    .sort((a, b) => {
      if (a.v == null && b.v == null) return a.i - b.i;
      if (a.v == null) return 1;
      if (b.v == null) return -1;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { sensitivity: "base" });
      return c * dir || a.i - b.i;
    })
    .map((x) => x.r);
}
