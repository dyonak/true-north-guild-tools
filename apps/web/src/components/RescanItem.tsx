"use client";

import { useState } from "react";
import { chooseItemIconAction, rescanItemAction, type RescanResult } from "@/app/items/actions";

type Choices = Extract<RescanResult, { ok: string }>["choices"];

/**
 * The item page's Rescan button. It re-reads the item and fetches its icon
 * afresh; when each wiki has a different icon it shows both for the person to pick.
 */
export function RescanItem({ itemId }: { itemId: number }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; error?: string } | null>(null);
  const [choices, setChoices] = useState<Choices>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);

  async function rescan() {
    setBusy(true);
    setMsg(null);
    setChoices([]);
    // The server gives up on a slow wiki well before this; this is the backstop so the button never spins forever.
    const r = await Promise.race([
      rescanItemAction(itemId).catch((): RescanResult => ({ error: "The Rescan didn't finish. Try again in a minute." })),
      new Promise<RescanResult>((resolve) => setTimeout(() => resolve({ error: "The Rescan is taking too long. It may still finish: reload the page in a minute before trying again." }), 75_000)),
    ]);
    setBusy(false);
    if ("error" in r) return setMsg({ error: r.error });
    setMsg({ ok: r.ok });
    setChoices(r.choices);
    setChosen(r.iconId);
    setStamp(Date.now());
  }

  async function pick(iconId: string) {
    setBusy(true);
    const r = await chooseItemIconAction(itemId, iconId);
    setBusy(false);
    if ("error" in r) return setMsg({ error: r.error });
    setChosen(iconId);
    setMsg({ ok: r.ok });
  }

  return (
    <div className="rescan">
      <button type="button" className="secondary" disabled={busy} onClick={rescan}>
        {busy ? "Working…" : "Rescan"}
      </button>
      {msg?.error ? <p className="msg error">{msg.error}</p> : null}
      {msg?.ok ? <p className="msg ok">{msg.ok}</p> : null}
      {choices.length ? (
        <div className="icon-choices" role="group" aria-label="Pick this item's icon">
          {choices.map((c) => (
            <button key={c.iconId} type="button" className={`icon-choice${chosen === c.iconId ? " current" : ""}`} disabled={busy} aria-pressed={chosen === c.iconId} onClick={() => pick(c.iconId)}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/item-icon/${encodeURIComponent(c.iconId)}?t=${stamp}`} alt="" width={48} height={48} />
              <span>{c.label}</span>
              <span className="muted small">{chosen === c.iconId ? "In use" : "Use this"}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
