import type { AppConfig, AppRole, GuildSettings } from "@tn/config";

export type AccessLevel = "visitor" | "applicant" | "member" | "recruiter" | "officer";

export interface Access {
  discordId: string;
  /** Highest role-based level. Guild Leader and Guild Admin are flags on top. */
  level: AccessLevel;
  roles: AppRole[];
  isGuildLeader: boolean;
  isGuildAdmin: boolean;
  /** Applicant or above: may use the tools at all. */
  isGuildMember: boolean;
  /** Officer role or Guild Leader: manages all members and characters. */
  isOfficer: boolean;
  /** Service operator (platform.superAdmins in config.yml). */
  isSuperAdmin: boolean;
  /** Guild Leader, Guild Admin, or service operator: guild settings and system pages. */
  canManageSystem: boolean;
}

const ORDER: AccessLevel[] = ["visitor", "applicant", "member", "recruiter", "officer"];

/** Role levels an event type can ask of whoever creates its events, lowest first. */
export const CREATE_LEVELS = ["applicant", "member", "recruiter", "officer"] as const;
export type CreateLevel = (typeof CREATE_LEVELS)[number];
export const CREATE_LEVEL_LABEL: Record<CreateLevel, string> = {
  applicant: "Applicant and above",
  member: "Member and above",
  recruiter: "Recruiter and above",
  officer: "Officers only",
};

/** Whether someone holds that role level or a higher one (Guild Leaders and Guild Admins count as officers). */
export function levelAtLeast(access: Access | null | undefined, level: AccessLevel): boolean {
  return !!access && ORDER.indexOf(access.level) >= ORDER.indexOf(level);
}

export function computeAccess(
  discordId: string,
  roles: readonly AppRole[],
  settings: Pick<GuildSettings, "guildLeaders" | "guildAdmins">,
  opts: { inServer?: boolean; superAdmin?: boolean } = {},
): Access {
  const inServer = opts.inServer ?? true;
  const held = inServer ? [...roles] : [];
  let level: AccessLevel = "visitor";
  for (const role of held) {
    if (ORDER.indexOf(role) > ORDER.indexOf(level)) level = role;
  }
  const isGuildLeader = settings.guildLeaders.includes(discordId);
  const isGuildAdmin = settings.guildAdmins.includes(discordId);
  // Guild Leaders and Guild Admins have officer rights by definition.
  if (isGuildLeader || isGuildAdmin) level = "officer";
  const isOfficer = level === "officer";
  return {
    discordId,
    level,
    roles: held,
    isGuildLeader,
    isGuildAdmin,
    isGuildMember: level !== "visitor",
    isOfficer,
    isSuperAdmin: !!opts.superAdmin,
    canManageSystem: isGuildLeader || isGuildAdmin || !!opts.superAdmin,
  };
}

/**
 * Backups cover the whole database. With one guild (no platform.baseDomain)
 * its leaders and admins manage them, as before; with many guilds only the
 * service operators do.
 */
export function canManageBackups(access: Access | null | undefined, config: Pick<AppConfig, "platform">): boolean {
  if (!access) return false;
  return config.platform.baseDomain ? access.isSuperAdmin : access.canManageSystem;
}

export function levelLabel(access: Access): string {
  if (access.isGuildLeader) return "Guild Leader";
  if (access.isGuildAdmin) return "Guild Admin";
  return access.level.charAt(0).toUpperCase() + access.level.slice(1);
}

/** Roles an officer or above can look at the site as, highest first. */
export const VIEW_AS_ROLES = ["guild_leader", "officer", "recruiter", "member", "applicant"] as const;
export type ViewAsRole = (typeof VIEW_AS_ROLES)[number];

export const VIEW_AS_LABEL: Record<ViewAsRole, string> = {
  guild_leader: "Guild Leader",
  officer: "Officer",
  recruiter: "Recruiter",
  member: "Member",
  applicant: "Applicant",
};

/**
 * The roles below this person's own, highest first; empty for anyone under
 * Officer. Guild Leader sits below Guild Admin, which can also edit the
 * leader and admin lists and use features still limited to Guild Admins.
 */
export function viewAsOptions(access: Access): ViewAsRole[] {
  if (!access.isOfficer) return [];
  if (access.isGuildLeader) return VIEW_AS_ROLES.slice(1);
  if (access.isGuildAdmin) return [...VIEW_AS_ROLES];
  return VIEW_AS_ROLES.slice(2);
}

/** Access as someone holding only the given role would have it, or null when that role isn't below their own. */
export function viewAsAccess(access: Access, role: string | null | undefined): Access | null {
  const target = viewAsOptions(access).find((r) => r === role);
  if (!target) return null;
  const leader = target === "guild_leader";
  const level: AccessLevel = leader ? "officer" : target;
  return {
    discordId: access.discordId,
    level,
    roles: [level as AppRole],
    isGuildLeader: leader,
    isGuildAdmin: false,
    isGuildMember: true,
    isOfficer: level === "officer",
    isSuperAdmin: false,
    canManageSystem: leader,
  };
}
