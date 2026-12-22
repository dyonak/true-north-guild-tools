import Link from "next/link";
import { and, desc, eq, gte, ilike, lt, type SQL } from "drizzle-orm";
import { AUDIT_TYPES, parseZonedDateTime, viewerTimeZone, type AuditType } from "@tn/core";
import { auditLog } from "@tn/db";
import { AuditLive } from "@/components/LiveRefresh";
import { LocalTime, LocalZoneName, TimeZoneField } from "@/components/LocalTime";
import { scoped } from "@/lib/site";
import { requireOfficer } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;
const PAGE = 100;
const TYPE_LABEL: Record<AuditType, string> = { roster: "Roster", event: "Event", dkp: "DKP", timers: "Timers", system: "System", admin: "Admin" };
const isType = (v: string): v is AuditType => (AUDIT_TYPES as readonly string[]).includes(v);

/** Reads a datetime-local value ("2026-12-17T19:30") as wall-clock time in timeZone. */
function parseLocal(value: string, timeZone: string): Date | null {
  const [date, time] = value.split("T");
  return date && time ? parseZonedDateTime(date, time.slice(0, 5), timeZone) : null;
}

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requireOfficer();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const source = typeof sp.source === "string" ? sp.source : "";
  const type = typeof sp.type === "string" ? sp.type : "";
  const from = typeof sp.from === "string" ? sp.from : "";
  const to = typeof sp.to === "string" ? sp.to : "";
  const before = typeof sp.before === "string" ? Number(sp.before) : undefined;
  const tz = viewer.guild.timezone;
  // From/To are typed in the person's local time; their browser sends its zone as "tz".
  const inputTz = viewerTimeZone(typeof sp.tz === "string" ? sp.tz : null, tz);
  const fromDate = from ? parseLocal(from, inputTz) : null;
  const toDate = to ? parseLocal(to, inputTz) : null;
  const conds: SQL[] = [];
  if (q) conds.push(ilike(auditLog.summary, `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
  if (source === "discord" || source === "web" || source === "system") conds.push(eq(auditLog.source, source));
  if (isType(type)) conds.push(eq(auditLog.type, type));
  if (fromDate) conds.push(gte(auditLog.createdAt, fromDate));
  // The end time includes its whole minute.
  if (toDate) conds.push(lt(auditLog.createdAt, new Date(toDate.getTime() + 60_000)));
  if (before) conds.push(lt(auditLog.id, before));
  const filtered = Boolean(q || source || type || from || to);
  // Live updates only on the newest page with no filters, so nothing moves under a search.
  const live = !filtered && !before;
  const rows = await scoped((db) =>
    db
      .select()
      .from(auditLog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(PAGE),
  );
  const last = rows.at(-1);
  return (
    <>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h1>Audit log</h1>
        {live ? (
          <AuditLive />
        ) : (
          <span className="small muted">
            Live updates paused while {before ? "viewing older entries" : "filters are applied"}. <Link href="/admin/audit">Show latest</Link>
          </span>
        )}
      </div>
      <form className="panel row" method="get">
        <label>
          Search
          <input name="q" defaultValue={q} />
        </label>
        <label>
          Type
          <select name="type" defaultValue={type}>
            <option value="">All</option>
            {AUDIT_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Source
          <select name="source" defaultValue={source}>
            <option value="">All</option>
            <option value="discord">Discord</option>
            <option value="web">Web</option>
            <option value="system">System</option>
          </select>
        </label>
        <label>
          From <LocalZoneName />
          <input type="datetime-local" name="from" defaultValue={from} />
        </label>
        <label>
          To <LocalZoneName />
          <input type="datetime-local" name="to" defaultValue={to} />
        </label>
        <TimeZoneField />
        <button>Filter</button>
        {filtered ? <Link href="/admin/audit">Clear</Link> : null}
      </form>
      {(from && !fromDate) || (to && !toDate) ? <p className="small" style={{ color: "var(--danger)" }}>Couldn&apos;t read that date and time, so it was ignored.</p> : null}
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Type</th>
              <th>Source</th>
              <th>What happened</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="small" style={{ whiteSpace: "nowrap" }}><LocalTime iso={r.createdAt.toISOString()} /></td>
                <td>
                  <span className="badge">{TYPE_LABEL[r.type]}</span>
                </td>
                <td className="muted small">{r.source}</td>
                <td>{r.summary}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === PAGE && last ? (
        <Link href={`/admin/audit?${new URLSearchParams({ q, type, source, from, to, before: String(last.id) })}`}>Older entries →</Link>
      ) : null}
    </>
  );
}
