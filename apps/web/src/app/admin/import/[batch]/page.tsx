import Link from "next/link";
import { notFound } from "next/navigation";
import { listImportRows, listMembers } from "@tn/core";
import { scoped } from "@/lib/site";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireSystemAdmin } from "@/lib/viewer";
import { applyImportAction, resolveRowAction } from "../actions";

const STATUS_LABEL = { pending: "Ready", unmatched: "Needs a member", imported: "Imported", skipped: "Skipped" } as const;

export default async function ImportBatch({ params }: { params: Promise<{ batch: string }> }) {
  await requireSystemAdmin();
  const { batch } = await params;
  if (!/^[0-9a-f-]{36}$/.test(batch)) notFound();
  const [rows, memberList] = await scoped((db) => Promise.all([listImportRows(db, batch), listMembers(db, { includeDeparted: true })]));
  if (!rows.length) notFound();
  const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.row.status]: (acc[r.row.status] ?? 0) + 1 }), {});
  const order = { unmatched: 0, pending: 1, skipped: 2, imported: 3 } as const;
  const sorted = [...rows].sort((a, b) => order[a.row.status] - order[b.row.status] || a.row.rowNumber - b.row.rowNumber);

  return (
    <>
      <h1>Review import</h1>
      <p>
        <Link href="/admin/import">← All uploads</Link>
      </p>
      <div className="panel row">
        <span>
          <strong>{counts.pending ?? 0}</strong> ready · <strong>{counts.unmatched ?? 0}</strong> need a member ·{" "}
          {counts.imported ?? 0} imported · {counts.skipped ?? 0} skipped
        </span>
        <ActionForm action={applyImportAction}>
          <input type="hidden" name="batchId" value={batch} />
          <Submit>Import {counts.pending ?? 0} ready rows</Submit>
        </ActionForm>
      </div>
      <p className="muted small">
        Unmatched rows are left out until you pick the member they belong to. When the submitter isn&apos;t the
        original owner, the original owner is kept on the character as an informational note.
      </p>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Row</th>
              <th>Handle</th>
              <th>Character</th>
              <th>Class</th>
              <th>Original owner</th>
              <th>Status</th>
              <th>Member</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map(({ row, memberName }) => (
              <tr key={row.id}>
                <td className="muted">{row.rowNumber}</td>
                <td>{row.discordHandle}</td>
                <td>{row.characterName}</td>
                <td>{row.className}</td>
                <td>{row.originalOwner}</td>
                <td>
                  {STATUS_LABEL[row.status]}
                  {row.note ? <div className="muted small">{row.note}</div> : null}
                </td>
                <td>
                  {row.status === "imported" ? (
                    memberName
                  ) : (
                    <ActionForm action={resolveRowAction}>
                      <input type="hidden" name="rowId" value={row.id} />
                      <div className="row">
                        <select name="memberId" defaultValue={row.matchedMemberId ?? ""}>
                          <option value="">Pick a member…</option>
                          {memberList.map((m) => (
                            <option key={m.discordId} value={m.discordId}>
                              {m.displayName} (@{m.username})
                            </option>
                          ))}
                        </select>
                        <button name="op" value="match" className="secondary small">Use</button>
                        {row.status === "skipped" ? (
                          <button name="op" value="reset" className="secondary small">Unskip</button>
                        ) : (
                          <button name="op" value="skip" className="secondary small">Skip</button>
                        )}
                      </div>
                    </ActionForm>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
