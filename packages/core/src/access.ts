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
  // Guild Leaders have officer rights by definition. Guild Admins do not, unless they hold the Officer role.
  if (isGuildLeader) level = "officer";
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
  const base = access.level.charAt(0).toUpperCase() + access.level.slice(1);
  return access.isGuildAdmin ? `${base} · Guild Admin` : base;
}
