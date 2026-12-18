import { loadConfig } from "@tn/config";
import { DRIVE_STATE_KEY, formatDateTime, getState, googleCredentials, listBackups, listJobs, RESTORE_PHRASE, type DriveState } from "@tn/core";
import { platformDb } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { driveCallbackUrl } from "@/lib/drive";
import { requireBackupAdmin } from "@/lib/viewer";
import { DriveSetup, type DriveStage } from "@/components/DriveSetup";
import { backupNowAction, restoreAction, uploadBackupAction } from "./actions";

function size(n: number | null) {
  if (!n) return "—";
  if (n > 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1000))} KB`;
}

export default async function BackupsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  await requireBackupAdmin();
  const sp = await searchParams;
  // Backups cover the whole database, so they live on the platform connection.
  const db = platformDb();
  const config = loadConfig();
  const tz = config.timezone;
  const [files, jobs, drive, creds] = await Promise.all([
    listBackups(db),
    listJobs(db, 10),
    getState<DriveState>(db, DRIVE_STATE_KEY),
    googleCredentials(db, config),
  ]);
  const stage: DriveStage = !creds ? "unconfigured" : !drive ? "signin" : drive.verifiedAt && drive.folderId ? "done" : "verify";
  const busy = jobs.some((j) => j.status === "queued" || j.status === "running");

  return (
    <>
      <h1>Backups</h1>
      {sp.drive ? <p className="panel msg error">{sp.drive}</p> : null}

      <div className="grid">
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Schedule</h2>
          <p>
            Daily at <strong>{config.backups.time}</strong> ({tz}), keeping the newest <strong>{config.backups.retention}</strong>{" "}
            backups on the server. Change these in <code>config.yml</code>.
          </p>
          <ActionForm action={backupNowAction}>
            <Submit>{busy ? "A job is running…" : "Back up now"}</Submit>
          </ActionForm>
        </div>

        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Google Drive</h2>
          <DriveSetup
            stage={stage}
            callbackUrl={driveCallbackUrl()}
            clientId={creds?.clientId ?? ""}
            credsSource={creds?.source ?? null}
            email={drive?.email}
            folderId={drive?.folderId}
            folderName={drive?.folderName}
            connectedBy={drive?.connectedBy}
            tz={tz}
            restorePhrase={RESTORE_PHRASE}
          />
        </div>
      </div>

      <h2>Backups</h2>
      <div className="panel" style={{ padding: 0, overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>File</th>
              <th>Kind</th>
              <th>Size</th>
              <th>Created</th>
              <th>Google Drive</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {files.map((f) => (
              <tr key={f.id}>
                <td>
                  <a href={`/api/backups/${f.filename}`}>{f.filename}</a>
                </td>
                <td className="muted">{f.kind.replace("_", " ")}</td>
                <td>{size(f.sizeBytes)}</td>
                <td className="small">{formatDateTime(f.createdAt, tz)}</td>
                <td className="small">{f.driveFileId ? "Uploaded" : f.driveError ? <span className="msg error">{f.driveError}</span> : "—"}</td>
                <td>
                  <details>
                    <summary>Restore</summary>
                    <ActionForm action={restoreAction}>
                      <input type="hidden" name="filename" value={f.filename} />
                      <p className="small muted">
                        This replaces everything in the database with this backup. A fresh backup is taken first. Type{" "}
                        <code>{RESTORE_PHRASE}</code> to confirm.
                      </p>
                      <div className="row">
                        <input name="phrase" autoComplete="off" required />
                        <Submit className="danger small">Restore</Submit>
                      </div>
                    </ActionForm>
                  </details>
                </td>
              </tr>
            ))}
            {!files.length ? (
              <tr>
                <td colSpan={6} className="muted">No backups yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Upload a backup</h2>
        <ActionForm action={uploadBackupAction}>
          <div className="row">
            <input type="file" name="file" accept=".dump" required />
            <Submit className="secondary">Upload</Submit>
          </div>
        </ActionForm>
      </div>

      <h2>Recent jobs</h2>
      <div className="panel" style={{ padding: 0 }}>
        <table>
          <thead>
            <tr>
              <th>Job</th>
              <th>Status</th>
              <th>Requested</th>
              <th>Finished</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td>
                  {j.type}
                  {j.filename ? <span className="muted small"> · {j.filename}</span> : null}
                  <div className="muted small">by {j.requestedByName ?? "schedule"}</div>
                </td>
                <td>
                  {j.status}
                  {j.error ? <div className="msg error small">{j.error}</div> : null}
                </td>
                <td className="small">{formatDateTime(j.createdAt, tz)}</td>
                <td className="small">{formatDateTime(j.finishedAt, tz)}</td>
              </tr>
            ))}
            {!jobs.length ? (
              <tr>
                <td colSpan={4} className="muted">No jobs yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
