import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { loadConfig } from "@tn/config";
import { computeAccess, levelLabel, type Access, type Actor } from "@tn/core";
import { getDb, members } from "@tn/db";
import { auth } from "@/auth";

export interface Viewer {
  discordId: string;
  name: string;
  avatarUrl: string | null;
  access: Access;
  label: string;
  actor: Actor;
}

/**
 * The signed-in person, with access computed from the stored roles on every
 * request, so losing a Discord role takes effect immediately.
 */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const session = await auth();
  if (!session?.discordId) return null;
  const config = loadConfig();
  const [member] = await getDb().select().from(members).where(eq(members.discordId, session.discordId));
  const access = computeAccess(session.discordId, member?.roles ?? [], config, { inServer: member?.inServer ?? false });
  const name = member?.displayName ?? session.user?.name ?? "Unknown";
  return {
    discordId: session.discordId,
    name,
    avatarUrl: member?.avatarUrl ?? session.user?.image ?? null,
    access,
    label: levelLabel(access),
    actor: { discordId: session.discordId, name, source: "web", access },
  };
});

export async function requireMember(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/");
  if (!v.access.isGuildMember) redirect(v.access.canManageSystem ? "/admin/backups" : "/");
  return v;
}

export async function requireOfficer(): Promise<Viewer> {
  const v = await requireMember();
  if (!v.access.isOfficer) redirect("/");
  return v;
}

export async function requireSystem(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/");
  if (!v.access.canManageSystem) redirect("/");
  return v;
}
