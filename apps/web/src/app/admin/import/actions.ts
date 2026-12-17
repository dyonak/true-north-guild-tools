"use server";

import { redirect } from "next/navigation";
import { applyImport, resolveImportRow, stageImport, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireSystemAdmin } from "@/lib/viewer";
import { scoped } from "@/lib/site";

export async function uploadImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let batchId: string | undefined;
  const result = await runAction(async () => {
    const v = await requireSystemAdmin();
    const file = fd.get("file");
    const pasted = str(fd, "csv");
    let text = pasted ?? "";
    if (file instanceof File && file.size > 0) {
      if (file.size > 5_000_000) throw new UserError("That file is too large for a roster sheet.");
      text = await file.text();
    }
    if (!text.trim()) throw new UserError("Choose the CSV file exported from the sign-up sheet, or paste its contents.");
    const staged = await scoped((db) => stageImport(db, v.actor, text));
    batchId = staged.batchId;
  });
  if (batchId) redirect(`/admin/import/${batchId}`);
  return result;
}

export async function resolveRowAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    const rowId = Number(str(fd, "rowId"));
    const op = str(fd, "op");
    if (op === "skip") await scoped((db) => resolveImportRow(db, v.actor, rowId, { skip: true }));
    else if (op === "reset") await scoped((db) => resolveImportRow(db, v.actor, rowId, { reset: true }));
    else {
      const memberId = str(fd, "memberId");
      if (!memberId) throw new UserError("Pick a member.");
      await scoped((db) => resolveImportRow(db, v.actor, rowId, { memberId }));
    }
    return "Updated.";
  }, ["/admin/import"]);
}

export async function applyImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireSystemAdmin();
    const batchId = str(fd, "batchId");
    if (!batchId) throw new UserError("Missing batch.");
    const r = await scoped((db) => applyImport(db, v.actor, batchId));
    return `Imported ${r.imported} characters${r.problems.length ? `; ${r.problems.length} rows skipped (see notes)` : ""}.`;
  }, ["/"]);
}
