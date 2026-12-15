import type { Client, Guild, GuildMember } from "discord.js";
import type { AppConfig } from "@tn/config";
import { computeAccess, resolveRoleMap, missingRoles, type Actor, type RoleMap } from "@tn/core";
import type { AppRole } from "@tn/config";
import type { Db } from "@tn/db";
import { log } from "./log";

/** Shared state for the running bot. */
export class BotContext {
  roleMap: RoleMap = new Map();

  constructor(
    readonly client: Client,
    readonly config: AppConfig,
    readonly db: Db,
  ) {}

  async guild(): Promise<Guild> {
    return this.client.guilds.cache.get(this.config.discord.guildId) ?? (await this.client.guilds.fetch(this.config.discord.guildId));
  }

  async refreshRoleMap() {
    const guild = await this.guild();
    const roles = await guild.roles.fetch();
    this.roleMap = resolveRoleMap(this.config, [...roles.values()].map((r) => ({ id: r.id, name: r.name })));
    const missing = missingRoles(this.roleMap);
    if (missing.length) log.warn(`Discord roles not found for: ${missing.join(", ")}. Check discord.roles in config.yml.`);
  }

  appRoles(member: GuildMember): AppRole[] {
    return [...member.roles.cache.keys()].map((id) => this.roleMap.get(id)).filter((r): r is AppRole => !!r);
  }

  actorFor(member: GuildMember): Actor {
    return {
      discordId: member.id,
      name: member.displayName,
      source: "discord",
      access: computeAccess(member.id, this.appRoles(member), this.config),
    };
  }
}

export function snapshotOf(member: GuildMember) {
  return {
    discordId: member.id,
    username: member.user.username,
    displayName: member.displayName,
    avatarUrl: member.displayAvatarURL({ size: 128 }),
    discordJoinedAt: member.joinedAt,
    roleIds: [...member.roles.cache.keys()],
  };
}
