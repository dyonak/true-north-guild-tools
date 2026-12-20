import type { Client, Guild, GuildMember } from "discord.js";
import type { AppConfig, AppRole } from "@tn/config";
import { computeAccess, resolveRoleMap, missingRoles, type Actor, type RoleMap } from "@tn/core";
import { eq } from "drizzle-orm";
import { members, withGuild, type GuildContext, type Tx } from "@tn/db";
import { log } from "./log";

/**
 * One guild as the bot sees it: the guild's settings, the Discord connection
 * that serves it (the shared bot or the guild's own), and its role map.
 */
export class BotContext {
  roleMap: RoleMap = new Map();

  constructor(
    readonly client: Client,
    readonly config: AppConfig,
    public guild: GuildContext,
  ) {}

  /** Database work for this guild (row-level security on). */
  run<T>(fn: (db: Tx) => Promise<T>): Promise<T> {
    return withGuild(this.guild.id, fn);
  }

  get serverId(): string {
    return this.guild.discordGuildId!;
  }

  async discordGuild(): Promise<Guild> {
    return this.client.guilds.cache.get(this.serverId) ?? (await this.client.guilds.fetch(this.serverId));
  }

  /**
   * Rebuilds the role map. The gateway keeps discord.js's role cache current
   * (role create/update/delete arrive before our handlers run), so this only
   * calls Discord when the cache is empty.
   */
  async refreshRoleMap() {
    const guild = await this.discordGuild();
    const roles = guild.roles.cache.size ? guild.roles.cache : await guild.roles.fetch();
    this.roleMap = resolveRoleMap(this.guild.settings, [...roles.values()].map((r) => ({ id: r.id, name: r.name })));
    const missing = missingRoles(this.roleMap);
    if (missing.length) log.warn(`[${this.guild.slug}] Discord roles not found for: ${missing.join(", ")}. Check the guild's role settings.`);
  }

  appRoles(member: GuildMember): AppRole[] {
    return [...member.roles.cache.keys()].map((id) => this.roleMap.get(id)).filter((r): r is AppRole => !!r);
  }

  /**
   * Who someone is in this guild from the synced roster, for commands used in
   * a DM with the bot (no server member to read roles from). Null when they
   * aren't on the roster.
   */
  async actorFromRoster(discordId: string): Promise<Actor | null> {
    const [m] = await this.run((db) => db.select().from(members).where(eq(members.discordId, discordId)));
    if (!m) return null;
    return {
      discordId,
      name: m.displayName,
      source: "discord",
      access: computeAccess(discordId, m.roles, this.guild.settings, {
        inServer: m.inServer,
        superAdmin: this.config.platform.superAdmins.includes(discordId),
      }),
    };
  }

  actorFor(member: GuildMember): Actor {
    return {
      discordId: member.id,
      name: member.displayName,
      source: "discord",
      access: computeAccess(member.id, this.appRoles(member), this.guild.settings, {
        superAdmin: this.config.platform.superAdmins.includes(member.id),
      }),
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
