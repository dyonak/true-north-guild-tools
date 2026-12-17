import { loadConfig } from "@tn/config";
import { DRIVE_STATE_KEY, formatDateTime, getState, googleCredentials, listBackups, listJobs, RESTORE_PHRASE, type DriveState } from "@tn/core";
import { platformDb } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { driveCallbackUrl } from "@/lib/drive";
import { requireBackupAdmin } from "@/lib/viewer";
import { backupNowAction, clearGoogleAction, disconnectDriveAction, restoreAction, saveGoogleAction, uploadBackupAction } from "./actions";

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
  const busy = jobs.some((j) => j.status === "queued" || j.status === "running");

  return (
    <>
      <h1>Backups</h1>
      {sp.drive ? <p className="panel">{sp.drive}</p> : null}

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
          {!creds ? (
            <p className="muted">
              To copy backups off-site, create a Google OAuth client (Web application) with the redirect URI{" "}
              <code>{driveCallbackUrl()}</code>, then enter its client ID and secret below.
            </p>
          ) : drive ? (
            <>
              <p>
                Connected{drive.email ? ` as ${drive.email}` : ""} by {drive.connectedBy}. Each backup is uploaded to the
                folder <strong>{drive.folderName}</strong>
                {drive.folderId ? (
                  <>
                    {" "}
                    (<a href={`https://drive.google.com/drive/folders/${drive.folderId}`} target="_blank" rel="noreferrer">open</a>)
                  </>
                ) : null}
                .
              </p>
              <ActionForm action={disconnectDriveAction} confirm="Stop uploading backups to Google Drive?">
                <Submit className="secondary">Disconnect</Submit>
              </ActionForm>
            </>
          ) : (
            <form action="/api/drive/connect" method="get" className="row">
              <label>
                Folder name to create
                <input name="folder" defaultValue="True North Guild Backups" />
              </label>
              <button>Connect Google Drive</button>
            </form>
          )}
        </div>
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0 }}>Google OAuth client</h2>
        <p className="muted small">
          Used to connect Google Drive. In Google Cloud Console, create an OAuth client of type Web application with the
          redirect URI <code>{driveCallbackUrl()}</code>.{" "}
          {creds?.source === "config" ? "The current client comes from config.yml; saving here replaces it." : null}
        </p>
        <ActionForm action={saveGoogleAction}>
          <div className="row">
            <label>
              Client ID
              <input name="clientId" defaultValue={creds?.clientId ?? ""} placeholder="1234-abc.apps.googleusercontent.com" size={48} autoComplete="off" required />
            </label>
            <label>
              Client secret
              <input
                name="clientSecret"
                type="password"
                autoComplete="new-password"
                placeholder={creds ? "Saved. Leave blank to keep it" : ""}
                required={!creds}
              />
            </label>
            <Submit>Save</Submit>
          </div>
        </ActionForm>
        {creds?.source === "web" ? (
          <ActionForm action={clearGoogleAction} confirm="Remove the Google OAuth client? Drive uploads stop until a new one is saved.">
            <Submit className="secondary small">Remove</Submit>
          </ActionForm>
        ) : null}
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
