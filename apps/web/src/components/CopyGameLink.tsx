"use client";

import { useState } from "react";

/** Copies the item's in-game chat link (paste it in game to link the item). */
export function CopyGameLink({ link }: { link: string | null }) {
  const [copied, setCopied] = useState<"ok" | "failed" | null>(null);
  async function copy() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied("ok");
    } catch {
      // Older browsers, or a page not served over https: fall back to a hidden text box.
      const t = document.createElement("textarea");
      t.value = link;
      t.style.position = "fixed";
      t.style.opacity = "0";
      document.body.appendChild(t);
      t.select();
      const ok = document.execCommand("copy");
      t.remove();
      setCopied(ok ? "ok" : "failed");
    }
    setTimeout(() => setCopied(null), 2000);
  }
  return (
    <span className="copy-game">
      <button type="button" onClick={copy} disabled={!link} title={link ? "Copy the link, then paste it into game chat" : "No in-game link for this item yet"}>
        {copied === "ok" ? "Copied!" : "Copy to Game"}
      </button>
      {copied === "failed" ? <span className="msg error small">Couldn&apos;t copy. Select the text below instead.</span> : null}
    </span>
  );
}
