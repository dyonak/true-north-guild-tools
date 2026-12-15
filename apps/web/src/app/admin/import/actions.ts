"use server";

import { redirect } from "next/navigation";
import { applyImport, resolveImportRow, stageImport, UserError } from "@tn/core";
import { getDb } from "@tn/db";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireOfficer } from "@/lib/viewer";

export async function uploadImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let batchId: string | undefined;
  const result = await runAction(async () => {
    const v = await requireOfficer();
    const file = fd.get("file");
    const pasted = str(fd, "csv");
    let text = pasted ?? "";
    if (file instanceof File && file.size > 0) {
      if (file.size > 5_000_000) throw new UserError("That file is too large for a roster sheet.");
      text = await file.text();
    }
    if (!text.trim()) throw new UserError("Choose the CSV file exported from the sign-up sheet, or paste its contents.");
    const staged = await stageImport(getDb(), v.actor, text);
    batchId = staged.batchId;
  });
  if (batchId) redirect(`/admin/import/${batchId}`);
  return result;
}

export async function resolveRowAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const rowId = Number(str(fd, "rowId"));
    const op = str(fd, "op");
    if (op === "skip") await resolveImportRow(getDb(), v.actor, rowId, { skip: true });
    else if (op === "reset") await resolveImportRow(getDb(), v.actor, rowId, { reset: true });
    else {
      const memberId = str(fd, "memberId");
      if (!memberId) throw new UserError("Pick a member.");
      await resolveImportRow(getDb(), v.actor, rowId, { memberId });
    }
    return "Updated.";
  }, ["/admin/import"]);
}

export async function applyImportAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const batchId = str(fd, "batchId");
    if (!batchId) throw new UserError("Missing batch.");
    const r = await applyImport(getDb(), v.actor, batchId);
    return `Imported ${r.imported} characters${r.problems.length ? `; ${r.problems.length} rows skipped (see notes)` : ""}.`;
  }, ["/"]);
}
