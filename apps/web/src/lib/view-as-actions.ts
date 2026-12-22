"use server";

import { redirect } from "next/navigation";
import { recordAudit, VIEW_AS_LABEL } from "@tn/core";
import { str } from "./action";
import { scoped } from "./site";
import { clearViewAs, writeViewAs } from "./view-as";
import { getViewer } from "./viewer";

/** Back to the page they were on. Pages the new role can't open send them on to the home page. */
function returnPath(fd: FormData): string {
  const path = str(fd, "path") ?? "/";
  const base = "http://site.invalid";
  const url = URL.canParse(path, base) ? new URL(path, base) : null;
  return url?.origin === base && !url.pathname.startsWith("//") ? url.pathname + url.search : "/";
}

export async function viewAsAction(fd: FormData) {
  const v = await getViewer();
  const role = v?.viewAsOptions.find((r) => r === str(fd, "role"));
  if (v && role && role !== v.viewingAs) {
    await scoped((db) =>
      recordAudit(db, v.actor, { type: "admin", action: "view_as.started", summary: `${v.name} started viewing the site as ${VIEW_AS_LABEL[role]}`, entityType: "member", entityId: v.discordId, after: { role } }),
    );
    await writeViewAs(v.discordId, role);
  }
  redirect(returnPath(fd));
}

export async function exitViewAsAction(fd: FormData) {
  const v = await getViewer();
  if (v?.viewingAs) {
    const role = v.viewingAs;
    await scoped((db) =>
      recordAudit(db, v.actor, { type: "admin", action: "view_as.ended", summary: `${v.name} stopped viewing the site as ${VIEW_AS_LABEL[role]}`, entityType: "member", entityId: v.discordId, before: { role } }),
    );
  }
  await clearViewAs();
  redirect(returnPath(fd));
}
