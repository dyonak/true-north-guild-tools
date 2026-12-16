import Link from "next/link";
import { and, desc, eq, ilike, lt, type SQL } from "drizzle-orm";
import { formatDateTime } from "@tn/core";
import { auditLog } from "@tn/db";
import { scoped } from "@/lib/site";
import { requireOfficer } from "@/lib/viewer";

type SP = Record<string, string | string[] | undefined>;
const PAGE = 100;

export default async function AuditPage({ searchParams }: { searchParams: Promise<SP> }) {
  const viewer = await requireOfficer();
  const sp = await searchParams;
  const q = typeof sp.q === "string" ? sp.q : "";
  const source = typeof sp.source === "string" ? sp.source : "";
  const before = typeof sp.before === "string" ? Number(sp.before) : undefined;
  const conds: SQL[] = [];
  if (q) conds.push(ilike(auditLog.summary, `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`));
  if (source === "discord" || source === "web" || source === "system") conds.push(eq(auditLog.source, source));
  if (before) conds.push(lt(auditLog.id, before));
  const rows = await scoped((db) =>
    db
      .select()
      .from(auditLog)
      .where(conds.length ? and(...conds) : undefined)
      .orderBy(desc(auditLog.id))
      .limit(PAGE),
  );
  const tz = viewer.guild.timezone;
  const last = rows.at(-1);
  return (
    <>
      <h1>Audit log</h1>
      <form className="panel row" method="get">
        <label>
          Search
          <input name="q" defaultValue={q} />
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
        <button>Filter</button>
      </form>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Source</th>
              <th>What happened</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="small" style={{ whiteSpace: "nowrap" }}>{formatDateTime(r.createdAt, tz)}</td>
                <td className="muted small">{r.source}</td>
                <td>
                  {r.summary}
                  {r.before || r.after ? (
                    <details>
                      <summary className="small">Before and after</summary>
                      <pre className="small muted" style={{ whiteSpace: "pre-wrap" }}>
                        {JSON.stringify({ before: r.before, after: r.after }, null, 2)}
                      </pre>
                    </details>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.length === PAGE && last ? (
        <Link href={`/admin/audit?${new URLSearchParams({ q, source, before: String(last.id) })}`}>Older entries →</Link>
      ) : null}
    </>
  );
}
