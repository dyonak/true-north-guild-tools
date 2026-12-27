"use client";

import { useRef, useState } from "react";
import { gearShareChannelsAction, shareGearSetAction } from "@/lib/gear-actions";

type Channel = { id: string; name: string; category: string | null };

/**
 * "Share to Discord": pick a channel you can send messages in and the bot
 * posts the gear set's stats there with a link to this page. The channel list
 * is read from Discord when the dialog opens.
 */
export function ShareGearSet({ characterId, setId, setName }: { characterId: number; setId: number | null; setName: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [channels, setChannels] = useState<Channel[] | null>(null);
  const [channelId, setChannelId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function open() {
    setError(null);
    setSent(null);
    dialog.current?.showModal();
    setChannels(null);
    const r = await gearShareChannelsAction();
    if ("error" in r) {
      setError(r.error);
      setChannels([]);
      return;
    }
    setChannels(r.channels);
    setChannelId((prev) => (r.channels.some((c) => c.id === prev) ? prev : ""));
  }

  async function send() {
    if (busy || !channelId) return;
    setBusy(true);
    setError(null);
    setSent(null);
    const r = await shareGearSetAction({ characterId, setId, channelId });
    setBusy(false);
    if ("error" in r) setError(r.error);
    else setSent(r.ok);
  }

  // Channels grouped under their category, in the server's order.
  const groups: { category: string | null; channels: Channel[] }[] = [];
  for (const c of channels ?? []) {
    const last = groups[groups.length - 1];
    if (last && last.category === c.category) last.channels.push(c);
    else groups.push({ category: c.category, channels: [c] });
  }

  return (
    <>
      <button type="button" className="secondary small" onClick={open}>
        Share to Discord
      </button>
      <dialog ref={dialog} className="modal gear-share">
        <h3 style={{ marginTop: 0 }}>Share the {setName} gear set</h3>
        <p className="muted small" style={{ margin: 0 }}>
          The bot posts what this set adds (stats, attributes and resistances) with a link to this page, in the channel you pick. Only channels you can send messages in are listed.
        </p>
        {channels === null ? (
          <p className="muted">Reading your channels from Discord…</p>
        ) : channels.length ? (
          <select value={channelId} onChange={(e) => setChannelId(e.target.value)} aria-label="Discord channel" disabled={busy}>
            <option value="">Pick a channel</option>
            {groups.map((g, i) =>
              g.category ? (
                <optgroup key={i} label={g.category}>
                  {g.channels.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </optgroup>
              ) : (
                g.channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))
              ),
            )}
          </select>
        ) : error ? null : (
          <p className="muted">There are no channels you can send messages in.</p>
        )}
        {error ? <p className="msg error">{error}</p> : null}
        {sent ? <p className="msg ok">{sent}</p> : null}
        <div className="modal-actions">
          <span className="spacer" />
          <button type="button" className="secondary" onClick={() => dialog.current?.close()}>
            Close
          </button>
          <button type="button" disabled={busy || !channelId} onClick={send}>
            {busy ? "Sending…" : "Send"}
          </button>
        </div>
      </dialog>
    </>
  );
}
