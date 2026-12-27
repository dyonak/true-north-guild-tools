import "server-only";
import { cache } from "react";
import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { loadConfig } from "@tn/config";
import { canManageBackups, computeAccess, featureEnabled, levelLabel, viewAsAccess, viewAsOptions, type Access, type Actor, type ViewAsRole } from "@tn/core";
import { members, withGuild, type GuildContext } from "@tn/db";
import { auth } from "@/auth";
import { getGuild } from "./site";
import { readViewAs } from "./view-as";

export interface Viewer {
  discordId: string;
  name: string;
  avatarUrl: string | null;
  /** What they can see and do on this request; lowered while they view as another role. */
  access: Access;
  label: string;
  actor: Actor;
  guild: GuildContext;
  /** May see and run whole-database backups. */
  canManageBackups: boolean;
  /** The lower role they are viewing the site as, if any. */
  viewingAs: ViewAsRole | null;
  /** Roles they can switch to: those below their own. Empty under Officer. */
  viewAsOptions: ViewAsRole[];
}

/**
 * The signed-in person on this guild's site, with access computed from the
 * stored roles on every request, so losing a Discord role takes effect immediately.
 * While someone views as a lower role, access is that role's everywhere: pages,
 * server actions, and API routes all read it from here.
 */
export const getViewer = cache(async (): Promise<Viewer | null> => {
  const guild = await getGuild();
  if (!guild) return null;
  const session = await auth();
  if (!session?.discordId) return null;
  const config = loadConfig();
  // A session made on another guild's site, or on the DKPHall site, doesn't
  // carry over. Sessions from before multi-guild support have no guild and
  // belong to the home guild.
  if (session.platform) return null;
  if ((session.guildId ?? config.platform.homeGuildId) !== guild.id) return null;
  const [member] = await withGuild(guild.id, (db) => db.select().from(members).where(eq(members.discordId, session.discordId)));
  const own = computeAccess(session.discordId, member?.roles ?? [], guild.settings, {
    inServer: member?.inServer ?? false,
    superAdmin: config.platform.superAdmins.includes(session.discordId),
  });
  const role = await readViewAs(session.discordId);
  const lowered = viewAsAccess(own, role);
  const access = lowered ?? own;
  const name = member?.displayName ?? session.user?.name ?? "Unknown";
  return {
    discordId: session.discordId,
    name,
    avatarUrl: member?.avatarUrl ?? session.user?.image ?? null,
    access,
    label: levelLabel(access),
    actor: { discordId: session.discordId, name, source: "web", access },
    guild,
    canManageBackups: canManageBackups(access, config),
    viewingAs: lowered ? (role as ViewAsRole) : null,
    viewAsOptions: viewAsOptions(own),
  };
});

/** Where someone with system rights but no guild role lands. */
export function systemHome(v: Viewer) {
  return v.canManageBackups ? "/admin/backups" : "/";
}

export async function requireMember(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/");
  if (!v.access.isGuildMember) redirect(systemHome(v));
  return v;
}

export async function requireOfficer(): Promise<Viewer> {
  const v = await requireMember();
  if (!v.access.isOfficer) redirect("/");
  return v;
}

/** Guild Leaders and Guild Admins (and service operators): guild-wide system tools such as the roster import. */
export async function requireSystemAdmin(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/");
  if (!v.access.canManageSystem) redirect("/");
  return v;
}

/** Whole-database backups and the Google Drive connection. */
export async function requireBackupAdmin(): Promise<Viewer> {
  const v = await getViewer();
  if (!v) redirect("/");
  if (!v.canManageBackups) redirect("/");
  return v;
}

/** Members who can use the events feature (the Settings feature switch). */
export async function requireEvents(): Promise<Viewer> {
  const v = await requireMember();
  if (!featureEnabled(v.guild.settings, "events", v.access)) redirect("/");
  return v;
}

export async function requireItems(): Promise<Viewer> {
  const v = await requireMember();
  if (!featureEnabled(v.guild.settings, "items", v.access)) redirect("/");
  return v;
}

/** Members with gear sets on for them (its Settings feature switch). */
export async function requireGearSets(): Promise<Viewer> {
  const v = await requireMember();
  if (!featureEnabled(v.guild.settings, "gearSets", v.access)) redirect("/");
  return v;
}

/** Members with the mob timers feature on for them: the Timers section of the Schedule tab. */
export async function requireTimers(): Promise<Viewer> {
  const v = await requireMember();
  if (!featureEnabled(v.guild.settings, "timers", v.access)) redirect("/");
  return v;
}

/** Applicants and up with the points feature on for them (its Settings feature switch): the DKP Guide tab. */
export async function requireDkpGuide(): Promise<Viewer> {
  const v = await requireMember();
  if (!featureEnabled(v.guild.settings, "dkp", v.access)) redirect("/");
  return v;
}

/** Officers with the points feature on for them: the DKP Values tab. */
export async function requireDkpValues(): Promise<Viewer> {
  const v = await requireOfficer();
  if (!featureEnabled(v.guild.settings, "dkp", v.access)) redirect("/");
  return v;
}

