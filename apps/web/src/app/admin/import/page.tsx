import Link from "next/link";
import { loadConfig } from "@tn/config";
import { formatDateTime, listImportBatches } from "@tn/core";
import { getDb } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { requireOfficer } from "@/lib/viewer";
import { uploadImportAction } from "./actions";

export default async function ImportPage() {
  await requireOfficer();
  const batches = await listImportBatches(getDb());
  const tz = loadConfig().timezone;
  return (
    <>
      <h1>Import the sign-up sheet</h1>
      <div className="panel">
        <p>
          In Google Sheets, open the sign-up responses and choose <strong>File → Download → Comma-separated values
          (.csv)</strong>. Upload that file here. Nothing is added to the roster until you review the matches and press
          Import.
        </p>
        <p className="muted small">
          Columns are found by their headers: the Discord handle, the character name, class, original owner, and the
          form timestamp. Handles are matched to people the bot has seen with a guild role, so let the bot run its first
          sync before importing.
        </p>
        <ActionForm action={uploadImportAction}>
          <div className="row">
            <label>
              CSV file
              <input type="file" name="file" accept=".csv,text/csv" />
            </label>
          </div>
          <details>
            <summary>Or paste the CSV text</summary>
            <textarea name="csv" rows={6} />
          </details>
          <div className="row" style={{ marginTop: "0.5rem" }}>
            <Submit>Upload for review</Submit>
          </div>
        </ActionForm>
      </div>
      {batches.length ? (
        <div className="panel" style={{ padding: 0 }}>
          <table>
            <thead>
              <tr>
                <th>Uploaded</th>
                <th>Rows</th>
                <th>Ready</th>
                <th>Unmatched</th>
                <th>Imported</th>
                <th>Skipped</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.batchId}>
                  <td>
                    <Link href={`/admin/import/${b.batchId}`}>{formatDateTime(new Date(b.createdAt), tz)}</Link>
                  </td>
                  <td>{b.total}</td>
                  <td>{b.pending}</td>
                  <td>{b.unmatched}</td>
                  <td>{b.imported}</td>
                  <td>{b.skipped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
