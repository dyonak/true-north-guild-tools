import type { AppConfig, AppRole } from "@tn/config";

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
  /** Guild Leader or Guild Admin: backups, restore, settings. */
  canManageSystem: boolean;
}

const ORDER: AccessLevel[] = ["visitor", "applicant", "member", "recruiter", "officer"];

export function computeAccess(
  discordId: string,
  roles: readonly AppRole[],
  config: Pick<AppConfig, "discord">,
  opts: { inServer?: boolean } = {},
): Access {
  const inServer = opts.inServer ?? true;
  const held = inServer ? [...roles] : [];
  let level: AccessLevel = "visitor";
  for (const role of held) {
    if (ORDER.indexOf(role) > ORDER.indexOf(level)) level = role;
  }
  const isGuildLeader = config.discord.guildLeaders.includes(discordId);
  const isGuildAdmin = config.discord.guildAdmins.includes(discordId);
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
    canManageSystem: isGuildLeader || isGuildAdmin,
  };
}

export function levelLabel(access: Access): string {
  if (access.isGuildLeader) return "Guild Leader";
  const base = access.level.charAt(0).toUpperCase() + access.level.slice(1);
  return access.isGuildAdmin ? `${base} · Guild Admin` : base;
}
