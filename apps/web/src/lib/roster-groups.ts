/** Grouping of roster rows by member, kept apart from the table so it can be tested. */

export interface GroupableRow {
  name: string;
  level: number | null;
  memberId: string;
  memberName: string;
  memberUsername: string;
}

export interface RosterGroup<R extends GroupableRow> {
  memberId: string;
  /** Every character of the member that the page loaded; the lead comes first. */
  chars: R[];
  /** The character shown when the group is collapsed. */
  lead: R;
  /** The characters to show right now: every one when expanded, else just the lead (none with `memberLine`). */
  shown: R[];
  /** True when the search matched only characters the collapsed row would hide. */
  forced: boolean;
  /** True when the group shows more than its collapsed row. */
  open: boolean;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

/** The member's character to show collapsed: highest level, else first by name. */
export function pickLead<R extends GroupableRow>(chars: R[]): R {
  return [...chars].sort((a, b) => {
    if (a.level !== b.level) {
      if (a.level === null) return 1;
      if (b.level === null) return -1;
      return b.level - a.level;
    }
    return byName(a, b);
  })[0]!;
}

/**
 * Groups rows (already in display order) by member. Groups keep the order of
 * their lead in `ordered`, and alts follow in the same order.
 *
 * Search: a group whose player name matches behaves as usual. A group that
 * matches only by character names shows just those characters, opened up,
 * so an alt hidden by the collapsed row still turns up.
 *
 * `memberLine`: the collapsed row is the member, not a character, so no
 * character shows until the group is opened, even when there is only one.
 */
export function groupRoster<R extends GroupableRow>(
  ordered: R[],
  query: string,
  isExpanded: (memberId: string) => boolean,
  memberLine = false,
): RosterGroup<R>[] {
  const byMember = new Map<string, R[]>();
  for (const r of ordered) {
    const list = byMember.get(r.memberId);
    if (list) list.push(r);
    else byMember.set(r.memberId, [r]);
  }
  const q = query.trim().toLowerCase();
  const pos = new Map(ordered.map((r, i) => [r, i]));
  const groups: (RosterGroup<R> & { at: number })[] = [];
  for (const [memberId, list] of byMember) {
    const lead = pickLead(list);
    const chars = [lead, ...list.filter((r) => r !== lead)];
    let shown: R[];
    let forced = false;
    const expanded = (memberLine || chars.length > 1) && isExpanded(memberId);
    if (!q || [lead.memberName, lead.memberUsername].some((v) => v.toLowerCase().includes(q))) {
      shown = expanded ? chars : memberLine ? [] : [lead];
    } else {
      const hits = chars.filter((r) => r.name.toLowerCase().includes(q));
      if (!hits.length) continue;
      forced = memberLine || hits.some((r) => r !== lead);
      shown = expanded ? chars : hits;
    }
    groups.push({ memberId, chars, lead, shown, forced, open: memberLine ? shown.length > 0 : shown.length > 1 || shown[0] !== lead, at: pos.get(lead)! });
  }
  groups.sort((a, b) => a.at - b.at);
  return groups.map(({ at: _at, ...g }) => g);
}
