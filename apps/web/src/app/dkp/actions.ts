"use server";

import { saveGuideBlock } from "@tn/core";
import { runAction, str, type ActionState } from "@/lib/action";
import { scoped } from "@/lib/site";
import { requireDkpGuide } from "@/lib/viewer";

/** Save one part of the guide, or put its original text back. Guild Leaders and Guild Admins (checked in core). */
export async function saveGuideBlockAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const v = await requireDkpGuide();
    const read = (prefix: string) => ({ title: str(fd, `${prefix}title`) ?? "", text: str(fd, `${prefix}text`) ?? "" });
    const reset = str(fd, "reset") === "1";
    await scoped((db) => saveGuideBlock(db, v.actor, v.guild, str(fd, "block") ?? "", reset ? null : read(""), read("base.")));
  }, ["/dkp"]);
}
