"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { disconnectDriveAction, restoreFromDriveAction, saveGoogleAction } from "@/app/admin/backups/actions";
import { ActionForm, Submit } from "./ActionForm";

export type DriveStage = "unconfigured" | "signin" | "verify" | "done";

interface Props {
  stage: DriveStage;
  callbackUrl: string;
  clientId: string;
  /** Where the saved client came from; null when none is saved. */
  credsSource: "web" | "config" | null;
  email?: string;
  folderId?: string;
  folderName?: string;
  connectedBy?: string;
  tz: string;
  restorePhrase: string;
}

const POLL_MS = 7_000;
const CONSOLE = "https://console.cloud.google.com";

/** The whole Google Drive backup setup, start to finish, in one panel. */
export function DriveSetup(p: Props) {
  const [editing, setEditing] = useState(false);
  if (editing) return <Configure {...p} onCancel={() => setEditing(false)} />;
  switch (p.stage) {
    case "unconfigured":
      return (
        <>
          <p>
            <strong>Not set up.</strong> Each backup can be copied to a folder in your Google Drive, so it survives losing the
            server. You&apos;ll need:
          </p>
          <ul className="small">
            <li>A Google Cloud project with the Google Drive API turned on.</li>
            <li>An OAuth client (type: Web application) with this site&apos;s redirect URI.</li>
            <li>Its client ID and client secret.</li>
          </ul>
          <p className="small muted">Configure walks you through it. The app creates its own backup folder.</p>
          <button onClick={() => setEditing(true)}>Configure</button>
        </>
      );
    case "signin":
      return (
        <>
          <p>Google client saved. Sign in with Google so the app can create its backup folder and upload to it.</p>
          <div className="row">
            <a className="button" href="/api/drive/connect">Sign in with Google</a>
            <button className="secondary" onClick={() => setEditing(true)}>Change client</button>
          </div>
          <Disconnect />
        </>
      );
    case "verify":
      return (
        <>
          <Verify onEdit={() => setEditing(true)} />
          <Disconnect />
        </>
      );
    case "done":
      return <Done {...p} onEdit={() => setEditing(true)} />;
  }
}

function CopyField({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  return (
    <div className="row nowrap">
      <input ref={ref} readOnly value={value} onFocus={(e) => e.currentTarget.select()} style={{ flex: 1, minWidth: 0 }} />
      <button
        type="button"
        className="secondary small"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value);
          } catch {
            ref.current?.select();
            document.execCommand("copy");
          }
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }}
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

function Configure(p: Props & { onCancel: () => void }) {
  const [state, action, pending] = useActionState(saveGoogleAction, {});
  useEffect(() => {
    // Saved: straight on to Google's sign-in.
    if (state.ok) window.location.href = "/api/drive/connect";
  }, [state.at, state.ok]);
  return (
    <>
      <ol className="small steps">
        <li>
          In the{" "}
          <a href={`${CONSOLE}/projectcreate`} target="_blank" rel="noreferrer">Google Cloud console</a>, create a project (or pick
          one) and{" "}
          <a href={`${CONSOLE}/apis/library/drive.googleapis.com`} target="_blank" rel="noreferrer">enable the Google Drive API</a>.
        </li>
        <li>
          Set up the{" "}
          <a href={`${CONSOLE}/auth/branding`} target="_blank" rel="noreferrer">OAuth consent screen</a> (External is fine), then
          under Audience choose <em>Publish app</em>. While it&apos;s in Testing, Google signs the app out every 7 days.
        </li>
        <li>
          Under{" "}
          <a href={`${CONSOLE}/auth/clients/create`} target="_blank" rel="noreferrer">Clients, create a client</a> of type{" "}
          <em>Web application</em> and add this as an authorized redirect URI:
          <CopyField value={p.callbackUrl} />
        </li>
        <li>Paste its client ID and secret here, then save. You&apos;ll go to Google to sign in.</li>
      </ol>
      <form action={action}>
        <label>
          Client ID
          <input name="clientId" defaultValue={p.clientId} placeholder="1234-abc.apps.googleusercontent.com" autoComplete="off" required style={{ width: "100%" }} />
        </label>
        <label>
          Client secret
          <input
            name="clientSecret"
            type="password"
            autoComplete="new-password"
            placeholder={p.credsSource ? "Saved. Leave blank to keep it" : ""}
            required={!p.credsSource}
            style={{ width: "100%" }}
          />
        </label>
        {p.credsSource === "config" ? <p className="small muted">The current client comes from config.yml; saving here replaces it.</p> : null}
        <div className="row" style={{ marginTop: "0.5rem" }}>
          <button disabled={pending || !!state.ok}>{pending || state.ok ? "Saving…" : "Save and sign in with Google"}</button>
          <button type="button" className="secondary" onClick={p.onCancel}>Cancel</button>
        </div>
        {state.error ? <p className="msg error">{state.error}</p> : null}
      </form>
      {p.stage !== "unconfigured" ? <Disconnect /> : null}
    </>
  );
}

type Check = { ok: true } | { ok: false; step: string; message: string; needsSignIn?: boolean };

/** Creates the folder and runs a test write, retrying every few seconds while the page is open. */
function Verify({ onEdit }: { onEdit: () => void }) {
  const router = useRouter();
  const [check, setCheck] = useState<Check | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async () => {
      if (document.visibilityState !== "visible") {
        timer = setTimeout(run, POLL_MS);
        return;
      }
      let result: Check;
      try {
        const res = await fetch("/api/drive/verify", { method: "POST" });
        result = res.ok ? await res.json() : { ok: false, step: "write", message: `The server answered ${res.status}.` };
      } catch {
        result = { ok: false, step: "write", message: "Couldn't reach the server." };
      }
      if (stopped) return;
      setCheck(result);
      setTries((n) => n + 1);
      if (result.ok) router.refresh();
      else if (!result.needsSignIn) timer = setTimeout(run, POLL_MS);
    };
    run();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [router]);

  if (!check || check.ok) {
    return <p>{check?.ok ? "Setup complete." : "Signed in. Creating the backup folder and testing a write to Drive…"}</p>;
  }
  return (
    <>
      <p className="msg error">{linkify(check.message)}</p>
      {check.needsSignIn ? (
        <div className="row">
          <a className="button" href="/api/drive/connect">Sign in with Google</a>
          <button className="secondary" onClick={onEdit}>Change client</button>
        </div>
      ) : (
        <>
          <p className="small muted">
            Fix it in Google, and this page finishes setup on its own. Checking again every {POLL_MS / 1000} seconds while it&apos;s open
            {tries > 1 ? ` (tried ${tries} times)` : ""}.
          </p>
          <button className="secondary small" onClick={onEdit}>Change client</button>
        </>
      )}
    </>
  );
}

/** Turns URLs in Google's error messages (like the "enable the Drive API" link) into links. */
function linkify(text: string) {
  return text.split(/(https:\/\/[^\s]+)/g).map((part, i) =>
    part.startsWith("https://") ? (
      <a key={i} href={part.replace(/[.,)]+$/, "")} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

/** Forgets the Google sign-in and client, putting the panel back to a fresh setup. */
function Disconnect() {
  return (
    <div style={{ marginTop: "0.75rem" }}>
      <ActionForm
        action={disconnectDriveAction}
        confirm="Disconnect Google Drive? Backups stop copying to Drive, and the Google client ID and secret are removed so you can set it up again from scratch. Backups already in Drive stay there."
      >
        <Submit className="secondary small">Disconnect</Submit>
      </ActionForm>
    </div>
  );
}

interface DriveFile {
  id: string;
  name: string;
  size: number | null;
  createdTime: string | null;
}

function Done(p: Props & { onEdit: () => void }) {
  const [restoring, setRestoring] = useState(false);
  return (
    <>
      <p>
        <strong>Set up.</strong> Every backup is copied to <strong>{p.folderName}</strong>
        {p.email ? ` in ${p.email}'s Google Drive` : " in Google Drive"}.
      </p>
      <div className="row">
        <a className="button" href={`https://drive.google.com/drive/folders/${p.folderId}`} target="_blank" rel="noreferrer">
          Open
        </a>
        <button className="secondary" onClick={() => setRestoring((r) => !r)}>
          Restore from Drive
        </button>
      </div>
      {restoring ? <RestoreFromDrive tz={p.tz} phrase={p.restorePhrase} /> : null}
      <p className="small muted" style={{ marginBottom: 0 }}>Set up by {p.connectedBy}.</p>
      <Disconnect />
    </>
  );
}

function RestoreFromDrive({ tz, phrase }: { tz: string; phrase: string }) {
  const [files, setFiles] = useState<DriveFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/drive/backups")
      .then(async (r) => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.error ?? "Couldn't list Drive backups.");
        setFiles(body.files);
      })
      .catch((e: Error) => setError(e.message));
  }, []);
  if (error) return <p className="msg error">{error}</p>;
  if (!files) return <p className="small muted">Loading backups from Drive…</p>;
  if (!files.length) return <p className="small muted">No backups in the Drive folder yet.</p>;
  const fmt = new Intl.DateTimeFormat(undefined, { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
  return (
    <ActionForm action={restoreFromDriveAction}>
      <label>
        Backup (newest first)
        <select name="fileId" required style={{ width: "100%" }}>
          {files.map((f) => (
            <option key={f.id} value={f.id}>
              {f.createdTime ? fmt.format(new Date(f.createdTime)) : f.name} · {kindOf(f.name)}
              {f.size ? ` · ${size(f.size)}` : ""}
            </option>
          ))}
        </select>
      </label>
      <p className="small muted">
        This replaces everything in the database with the chosen backup. A fresh backup is taken first. Type <code>{phrase}</code> to
        confirm.
      </p>
      <div className="row">
        <input name="phrase" autoComplete="off" required />
        <Submit className="danger small">Restore</Submit>
      </div>
    </ActionForm>
  );
}

function kindOf(name: string) {
  if (name.includes("-pre-restore")) return "before a restore";
  if (name.includes("-scheduled")) return "daily";
  if (name.includes("-uploaded")) return "uploaded";
  return "manual";
}

function size(n: number) {
  if (n > 1_000_000) return `${(n / 1_000_000).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(n / 1000))} KB`;
}
