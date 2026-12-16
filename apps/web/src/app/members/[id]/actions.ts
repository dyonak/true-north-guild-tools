"use server";

import { updateMemberRecord, UserError } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireOfficer } from "@/lib/viewer";
import { scoped } from "@/lib/site";

export async function updateMemberAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireOfficer();
    const id = str(fd, "discordId");
    if (!id) throw new UserError("Missing member.");
    const joined = str(fd, "guildJoinedAt");
    let guildJoinedAt: Date | null | undefined = undefined;
    if (joined !== undefined) {
      guildJoinedAt = joined ? new Date(`${joined}T12:00:00Z`) : null;
      if (guildJoinedAt && Number.isNaN(guildJoinedAt.getTime())) throw new UserError("Invalid date.");
    }
    const status = str(fd, "status");
    await scoped((db) => updateMemberRecord(db, v.actor, id, {
      guildJoinedAt,
      notes: str(fd, "notes"),
      status: status === "active" || status === "departed" ? status : undefined,
    }));
    return "Member saved.";
  }, ["/"]);
}
