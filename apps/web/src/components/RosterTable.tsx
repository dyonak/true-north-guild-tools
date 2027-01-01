"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { RaidIcon } from "@/components/RaidIcon";
import { searchCharacters, searchMembers, sortBy, type RosterView } from "@/lib/roster-views";

export interface RosterMember {
  id: string;
  name: string;
  username: string;
  departed: boolean;
  /** Applicant, Member, Recruiter, Officer, Guild Leader, Guild Admin; null when they hold no guild role. */
  role: string | null;
  /** Higher = more senior, for sorting the Role column. */
  roleRank: number;
  /** Their characters' names, so a search for an alt finds its member. */
  characterNames: string[];
  /** Only sent when the viewer can see DKP. */
  dkp?: number;
  /** 30-day attendance percent (null when no events were held) and events attended. */
  attendance?: number | null;
  attended?: number;
  lastPurchase?: { name: string; href: string | null; external: boolean; cost: number | null; date: string; at: number } | null;
  /** Only sent to officers: the later of their last Discord message and last attendance check ("Never" when neither). */
  lastSeen?: { label: string; at: number | null };
  /** Outside the page's character filters: listed only by an officer report, which covers the whole roster. */
  reportOnly?: boolean;
}

export type RosterReportKey = "zero" | "missing";
/** Officer Roster Reports: the members each report lists, and the line that says what it looked for. */
export type RosterReports = Record<RosterReportKey, { ids: string[]; description: string }>;
const REPORT_TITLE: Record<RosterReportKey, string> = { zero: "Zero Character Report", missing: "Missing Members Report" };

export interface RosterCharacter {
  id: number;
  name: string;
  /** Only set when someone other than the current player owned it first. */
  originalOwner: string | null;
  level: number | null;
  raceName: string | null;
  className: string | null;
  memberId: string;
  memberName: string;
  memberUsername: string;
  memberDeparted: boolean;
  keys: { id: number; name: string; wikiUrl: string | null; description: string; isRaid: boolean }[];
  skills: { id: number; name: string; value: number }[];
  /** Only sent when the viewer can use gear sets. */
  gearSets?: { id: number | null; name: string; isDefault: boolean; itemCount: number }[];
}

type MemberKey = "name" | "dkp" | "attendance" | "role" | "lastPurchase" | "lastSeen";
type CharKey = "name" | "level" | "race" | "class" | "keys" | "skills" | "gear";
type Sort<K> = { key: K; dir: 1 | -1 } | null;

const MEMBER_VALUE: Record<MemberKey, (m: RosterMember) => string | number | null | undefined> = {
  name: (m) => m.name,
  dkp: (m) => m.dkp ?? 0,
  attendance: (m) => m.attendance,
  role: (m) => (m.role ? m.roleRank : null),
  lastPurchase: (m) => m.lastPurchase?.at,
  lastSeen: (m) => m.lastSeen?.at,
};
/** Columns that start highest first on the first click. */
const MEMBER_DESC = new Set<MemberKey>(["dkp", "attendance", "role", "lastPurchase", "lastSeen"]);
const CHAR_DESC = new Set<CharKey>(["level", "keys", "skills", "gear"]);

/** Quotes a CSV cell when needed, and defuses values a spreadsheet would run as a formula. */
function csvCell(v: string | number | null | undefined): string {
  if (v == null) return "";
  let t = String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`;
  return /[",\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

function download(name: string, header: string[], lines: (string | number | null | undefined)[][]) {
  const text = [header, ...lines].map((l) => l.map(csvCell).join(",")).join("\r\n");
  // BOM so Excel reads accented names correctly.
  const blob = new Blob(["\uFEFF" + text + "\r\n"], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `true-north-${name}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(a.href);
}

/**
 * The roster as two tables behind a Members | Characters button set: one row
 * per member, or one row per character. The search box filters the table in
 * view as you type (a member also matches by a character's name); column
 * headers sort it (click again to reverse); Export CSV downloads the rows
 * shown. The search box and the view belong to the filter form (by id), so
 * pressing Filter keeps them.
 */
export function RosterTable({
  members,
  characters,
  initialView,
  showDkp = false,
  attendanceEvents = 0,
  skillId,
  initialQuery = "",
  formId,
  truncated = false,
  reports,
  initialReport = null,
}: {
  members: RosterMember[];
  characters: RosterCharacter[];
  initialView: RosterView;
  /** Show the DKP, 30 Day RA% and Last Purchase columns. */
  showDkp?: boolean;
  /** How many events the attendance percentages are out of. */
  attendanceEvents?: number;
  /** The tradeskill the page is filtered by: it leads each character's list, and Tradeskills sorts by it. */
  skillId?: number;
  initialQuery?: string;
  formId?: string;
  truncated?: boolean;
  /** Only sent to officers: shows the Officer Roster Reports panel. */
  reports?: RosterReports;
  initialReport?: RosterReportKey | null;
}) {
  const [view, setView] = useState<RosterView>(reports && initialReport ? "members" : initialView);
  const [report, setReport] = useState<RosterReportKey | null>(reports ? initialReport : null);
  // Picked by hand: then Filter keeps the view instead of choosing one.
  const [picked, setPicked] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [memberSort, setMemberSort] = useState<Sort<MemberKey>>(null);
  const [charSort, setCharSort] = useState<Sort<CharKey>>(null);
  const showGear = characters.some((c) => c.gearSets);

  function replaceParam(name: string, value: string) {
    // Keep the address in step so a refresh or shared link shows the same list.
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value);
    else url.searchParams.delete(name);
    window.history.replaceState(null, "", url);
  }

  /** Runs a report (it shows in the Members table), or closes it when pressed again. */
  function onReport(r: RosterReportKey | null) {
    const next = r === report ? null : r;
    setReport(next);
    replaceParam("report", next ?? "");
    if (next) {
      setView("members");
      setPicked(true);
      replaceParam("view", "members");
    }
  }

  function onView(v: RosterView) {
    if (v === "characters" && report) {
      setReport(null);
      replaceParam("report", "");
    }
    setView(v);
    setPicked(true);
    replaceParam("view", v);
  }

  function onSearch(value: string) {
    setQuery(value);
    replaceParam("q", value.trim() ? value : "");
  }

  const charValue = useMemo<Record<CharKey, (c: RosterCharacter) => string | number | null | undefined>>(
    () => ({
      name: (c) => c.name,
      level: (c) => c.level,
      race: (c) => c.raceName,
      class: (c) => c.className,
      keys: (c) => c.keys.length || null,
      skills: (c) => (skillId ? c.skills.find((s) => s.id === skillId)?.value : c.skills.length || null),
      gear: (c) => c.gearSets?.filter((g) => g.itemCount > 0).length || null,
    }),
    [skillId],
  );

  const active = report && reports ? reports[report] : null;
  const listedMembers = useMemo(() => {
    if (!active) return members.filter((m) => !m.reportOnly);
    const ids = new Set(active.ids);
    return members.filter((m) => ids.has(m.id));
  }, [members, active]);
  const showLastSeen = report === "missing";

  const shownMembers = useMemo(() => {
    const found = searchMembers(listedMembers, query);
    return memberSort ? sortBy(found, MEMBER_VALUE[memberSort.key], memberSort.dir) : found;
  }, [listedMembers, query, memberSort]);

  const shownChars = useMemo(() => {
    const found = searchCharacters(characters, query);
    return charSort ? sortBy(found, charValue[charSort.key], charSort.dir) : found;
  }, [characters, query, charSort, charValue]);

  function exportCsv() {
    if (view === "members") {
      const header = ["Discord name", "Discord handle"];
      if (showDkp) header.push("DKP", "30 Day RA %");
      header.push("Role");
      if (showDkp) header.push("Last purchase", "Last purchase DKP", "Last purchase date");
      if (showLastSeen) header.push("Last seen");
      header.push("Characters", "Departed");
      download(
        report === "zero" ? "zero-character-report" : report === "missing" ? "missing-members-report" : "members",
        header,
        shownMembers.map((m) => [
          m.name,
          m.username,
          ...(showDkp ? [m.dkp ?? 0, m.attendance] : []),
          m.role,
          ...(showDkp ? [m.lastPurchase?.name, m.lastPurchase?.cost, m.lastPurchase?.date] : []),
          ...(showLastSeen ? [m.lastSeen?.label] : []),
          m.characterNames.join(", "),
          m.departed ? "yes" : "",
        ]),
      );
      return;
    }
    const header = ["Name", "Original owner", "Level", "Race", "Class", "Keys", "Tradeskills"];
    if (showGear) header.push("Gear sets");
    header.push("Player", "Discord handle", "Departed");
    download(
      "characters",
      header,
      shownChars.map((c) => [
        c.name,
        c.originalOwner,
        c.level,
        c.raceName,
        c.className,
        c.keys.map((k) => k.name).join(", "),
        c.skills.map((s) => `${s.name} ${s.value}`).join(", "),
        ...(showGear ? [(c.gearSets ?? []).filter((g) => g.itemCount > 0).map((g) => g.name).join(", ")] : []),
        c.memberName,
        c.memberUsername,
        c.memberDeparted ? "yes" : "",
      ]),
    );
  }

  function head<K extends string>(sort: Sort<K>, set: (s: Sort<K>) => void, desc: Set<K>) {
    return function Th({ k, className, title, children }: { k: K; className?: string; title?: string; children: React.ReactNode }) {
      const active = sort?.key === k;
      return (
        <th className={className} title={title} aria-sort={active ? (sort!.dir === 1 ? "ascending" : "descending") : "none"}>
          <button type="button" className="sort" onClick={() => set(active ? { key: k, dir: sort!.dir === 1 ? -1 : 1 } : { key: k, dir: desc.has(k) ? -1 : 1 })}>
            {children}
            <span className="arrow">{active ? (sort!.dir === 1 ? "▲" : "▼") : "↕"}</span>
          </button>
        </th>
      );
    };
  }
  const MTh = head(memberSort, setMemberSort, MEMBER_DESC);
  const CTh = head(charSort, setCharSort, CHAR_DESC);

  const memberTable = (
    <table className="roster-members">
      <thead>
        <tr>
          <MTh k="name">Discord Name</MTh>
          {showDkp ? (
            <>
              <MTh k="dkp" className="num">DKP</MTh>
              <MTh k="attendance" className="num" title={`Share of the guild's ${attendanceEvents} event${attendanceEvents === 1 ? "" : "s"} in the last 30 days that they attended`}>
                30 Day RA%
              </MTh>
            </>
          ) : null}
          <MTh k="role">Role</MTh>
          {showDkp ? <MTh k="lastPurchase">Last Purchase</MTh> : null}
          {showLastSeen ? <MTh k="lastSeen" title="The later of their last Discord message and last attendance check">Last Seen</MTh> : null}
        </tr>
      </thead>
      <tbody>
        {shownMembers.map((m) => (
          <tr key={m.id}>
            <td>
              <Link href={`/members/${m.id}`}>{m.name}</Link>
              {m.departed ? <span className="badge departed">departed</span> : null}
            </td>
            {showDkp ? (
              <>
                <td className={`dkp-amount${(m.dkp ?? 0) < 0 ? " dkp-neg" : ""}`}>{m.dkp ?? 0}</td>
                <td className="dkp-amount" title={m.attendance == null ? "No events in the last 30 days" : `${m.attended ?? 0} of ${attendanceEvents} events`}>
                  {m.attendance == null ? "—" : `${m.attendance}%`}
                </td>
              </>
            ) : null}
            <td>{m.role ?? <span className="muted">—</span>}</td>
            {showDkp ? (
              <td>
                {m.lastPurchase ? (
                  <>
                    {m.lastPurchase.href ? (
                      m.lastPurchase.external ? (
                        <a href={m.lastPurchase.href} target="_blank" rel="noopener noreferrer">{m.lastPurchase.name}</a>
                      ) : (
                        <Link href={m.lastPurchase.href}>{m.lastPurchase.name}</Link>
                      )
                    ) : (
                      m.lastPurchase.name
                    )}
                    <span className="muted small">
                      {" "}· {m.lastPurchase.cost !== null ? `${m.lastPurchase.cost} DKP · ` : ""}
                      {m.lastPurchase.date}
                    </span>
                  </>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
            ) : null}
            {showLastSeen ? <td>{m.lastSeen?.at != null ? m.lastSeen.label : <span className="muted">Never</span>}</td> : null}
          </tr>
        ))}
      </tbody>
    </table>
  );

  const characterTable = (
    <table className="roster-characters">
      <thead>
        <tr>
          <CTh k="name">Name</CTh>
          <CTh k="level">Level</CTh>
          <CTh k="race">Race</CTh>
          <CTh k="class">Class</CTh>
          <CTh k="keys">Keys</CTh>
          <CTh k="skills">Tradeskills</CTh>
          {showGear ? <CTh k="gear">Gear Sets</CTh> : null}
        </tr>
      </thead>
      <tbody>
        {shownChars.map((c) => {
          const skills = skillId ? [...c.skills.filter((s) => s.id === skillId), ...c.skills.filter((s) => s.id !== skillId)] : c.skills;
          return (
            <tr key={c.id}>
              <td>
                <Link href={`/members/${c.memberId}`} title={`Played by ${c.memberName}`}>{c.name}</Link>
                {c.memberDeparted ? <span className="badge departed">departed</span> : null}
                {c.originalOwner ? <span className="muted small"> · orig. {c.originalOwner}</span> : null}
              </td>
              <td>{c.level ?? "—"}</td>
              <td>{c.raceName ?? "—"}</td>
              <td>{c.className ?? "—"}</td>
              <td>
                {c.keys.length ? (
                  <ul className="skills">
                    {c.keys.map((k) => (
                      <li key={k.id} className={k.isRaid ? "raid" : undefined}>
                        {k.isRaid ? <RaidIcon /> : null}
                        {k.wikiUrl ? (
                          <a href={k.wikiUrl} target="_blank" rel="noopener noreferrer" title={k.description || `${k.name} on the wiki`}>{k.name}</a>
                        ) : (
                          <span title={k.description || undefined}>{k.name}</span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              <td>
                {skills.length ? (
                  <ul className="skills">
                    {skills.map((s) => (
                      <li key={s.id} className={s.id === skillId ? "current" : undefined}>
                        {s.name} <strong>{s.value}</strong>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted">—</span>
                )}
              </td>
              {showGear ? (
                <td>
                  <ul className="skills gear-tags">
                    {(c.gearSets ?? []).map((g) => {
                      const empty = g.itemCount === 0;
                      return (
                        <li key={g.id ?? "default"} className={empty ? "empty" : undefined}>
                          <Link
                            href={g.isDefault || g.id === null ? `/gear/${c.id}` : `/gear/${c.id}?set=${g.id}`}
                            title={empty ? `${g.name}: nothing in it yet` : `${g.name}: ${g.itemCount} item${g.itemCount === 1 ? "" : "s"}`}
                          >
                            {g.name}
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </td>
              ) : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  const isMembers = view === "members";
  const shown = isMembers ? shownMembers.length : shownChars.length;
  const total = isMembers ? listedMembers.length : characters.length;
  const noun = isMembers ? "member" : "character";

  return (
    <>
      {reports ? (
        <div className="panel officer-reports">
          <h2>
            <svg className="lock officer" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M12 1a5 5 0 0 0-5 5v4H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5zm-3 9V6a3 3 0 0 1 6 0v4H9z" />
            </svg>
            Officer Roster Reports
          </h2>
          <div className="row">
            {(Object.keys(REPORT_TITLE) as RosterReportKey[]).map((r) => (
              <button key={r} type="button" className={report === r ? undefined : "secondary"} aria-pressed={report === r} onClick={() => onReport(r)}>
                {REPORT_TITLE[r]}
              </button>
            ))}
            {report ? (
              <button type="button" className="secondary small" onClick={() => onReport(null)}>
                Close report
              </button>
            ) : null}
          </div>
          {active && report ? (
            <p className="report-note" aria-live="polite">
              <strong>{REPORT_TITLE[report]}:</strong> {active.description}{" "}
              <span className="muted">
                {active.ids.length} member{active.ids.length === 1 ? "" : "s"} found.
              </span>
            </p>
          ) : null}
          {report ? <input type="hidden" name="report" form={formId} value={report} /> : null}
        </div>
      ) : null}
      <div className="table-tools">
        <div className="button-set" role="group" aria-label="Roster view">
          <button type="button" aria-pressed={isMembers} onClick={() => onView("members")}>Members</button>
          <button type="button" aria-pressed={!isMembers} onClick={() => onView("characters")}>Characters</button>
        </div>
        {picked ? <input type="hidden" name="view" form={formId} value={view} /> : null}
        <label>
          Search
          <input
            type="search"
            name="q"
            form={formId}
            value={query}
            onChange={(e) => onSearch(e.target.value)}
            placeholder={isMembers ? "Member or character" : "Character or player"}
            autoComplete="off"
          />
        </label>
        <span className="muted small" aria-live="polite">
          {shown === total ? total : `${shown} of ${total}`} {noun}
          {total === 1 ? "" : "s"}
          {truncated && !isMembers ? " (first 1000 loaded)" : ""}
        </span>
        <span className="spacer" />
        <button type="button" className="secondary small" onClick={exportCsv} disabled={!shown}>
          Export CSV
        </button>
      </div>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        {isMembers ? memberTable : characterTable}
        {!shown ? (
          <p className="muted center" style={{ padding: "2rem 1rem" }}>
            {active && !active.ids.length ? "Nobody fits this report." : `No ${noun}s match.`}
          </p>
        ) : null}
      </div>
    </>
  );
}
