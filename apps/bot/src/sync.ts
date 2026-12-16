import { and, eq } from "drizzle-orm";
import { Events, type Client, type GuildMember, type PartialGuildMember } from "discord.js";
import { markLeftServer, syncMember, touchLastMessage } from "@tn/core";
import { members } from "@tn/db";
import { snapshotOf, type BotContext } from "./context";
import { log } from "./log";

const MESSAGE_THROTTLE_MS = 5 * 60_000;

/**
 * Real-time role and membership tracking and last-message stamps for every
 * guild a connection serves. `lookup` finds the guild for a Discord server, or
 * undefined when this connection doesn't serve it.
 */
export function registerSync(client: Client, lookup: (serverId: string) => BotContext | undefined) {
  client.on(Events.GuildMemberAdd, (member) => {
    const ctx = lookup(member.guild.id);
    if (!ctx || member.user.bot) return;
    ctx.run((db) => syncMember(db, snapshotOf(member), ctx.roleMap, "live")).catch((e) => log.error("member add sync failed", e));
  });

  client.on(Events.GuildMemberUpdate, (_old, member) => {
    const ctx = lookup(member.guild.id);
    if (!ctx || member.user.bot) return;
    ctx.run((db) => syncMember(db, snapshotOf(member), ctx.roleMap, "live")).catch((e) => log.error("member update sync failed", e));
  });

  client.on(Events.GuildMemberRemove, (member: GuildMember | PartialGuildMember) => {
    const ctx = lookup(member.guild.id);
    if (!ctx) return;
    ctx.run((db) => markLeftServer(db, member.id)).catch((e) => log.error("member remove failed", e));
  });

  const refreshRoles = (role: { guild: { id: string } }) => {
    const ctx = lookup(role.guild.id);
    if (!ctx) return;
    ctx.refreshRoleMap().catch((e) => log.error("role map refresh failed", e));
  };
  client.on(Events.GuildRoleCreate, refreshRoles);
  client.on(Events.GuildRoleUpdate, (_o, r) => refreshRoles(r));
  client.on(Events.GuildRoleDelete, refreshRoles);

  const lastStamp = new Map<string, number>();
  client.on(Events.MessageCreate, (message) => {
    if (!message.guild || message.author.bot) return;
    const ctx = lookup(message.guild.id);
    if (!ctx) return;
    const key = `${ctx.guild.id}:${message.author.id}`;
    const now = Date.now();
    if (now - (lastStamp.get(key) ?? 0) < MESSAGE_THROTTLE_MS) return;
    lastStamp.set(key, now);
    ctx.run((db) => touchLastMessage(db, message.author.id, message.createdAt)).catch((e) => log.error("last message stamp failed", e));
  });
}

/** Re-reads every server member's roles and marks anyone who left while the bot was offline. */
export async function fullSync(ctx: BotContext) {
  const started = Date.now();
  const guild = await ctx.discordGuild();
  await ctx.refreshRoleMap();
  const all = await guild.members.fetch();
  let synced = 0;
  for (const member of all.values()) {
    if (member.user.bot) continue;
    const row = await ctx.run((db) => syncMember(db, snapshotOf(member), ctx.roleMap, "daily_sync"));
    if (row) synced++;
  }
  const stored = await ctx.run((db) => db.select({ discordId: members.discordId }).from(members).where(and(eq(members.inServer, true))));
  let left = 0;
  for (const { discordId } of stored) {
    if (!all.has(discordId)) {
      await ctx.run((db) => markLeftServer(db, discordId));
      left++;
    }
  }
  log.info(`[${ctx.guild.slug}] Full sync: ${synced} guild members synced, ${left} marked as left, ${Date.now() - started}ms`);
}
