"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { deleteItemAction } from "@/app/items/actions";

/** The item page's Delete button: asks first, saying where the item is used, then goes back to the item list. */
export function DeleteItem({ itemId, name, usage }: { itemId: number; name: string; usage: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function remove() {
    if (!window.confirm(`Delete ${name} from the item list?\n\n${usage}\n\nIt comes back if it is imported from the wiki or linked again.`)) return;
    setBusy(true);
    setError(null);
    const r = await deleteItemAction(itemId).catch(() => ({ error: "The delete didn't finish. Try again." }));
    if ("error" in r) {
      setBusy(false);
      return setError(r.error);
    }
    router.replace("/items");
    router.refresh();
  }

  return (
    <div className="rescan">
      <button type="button" className="danger" disabled={busy} onClick={remove}>
        {busy ? "Deleting…" : "Delete"}
      </button>
      {error ? <p className="msg error">{error}</p> : null}
    </div>
  );
}
