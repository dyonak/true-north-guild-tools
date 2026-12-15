import { and, eq } from "drizzle-orm";
import { Events, type GuildMember, type PartialGuildMember } from "discord.js";
import { Cron } from "croner";
import { markLeftServer, syncMember, touchLastMessage } from "@tn/core";
import { members } from "@tn/db";
import { snapshotOf, type BotContext } from "./context";
import { log } from "./log";

const MESSAGE_THROTTLE_MS = 5 * 60_000;

/** Real-time role and membership tracking, last-message stamps, and the daily safety-net sync. */
export function registerSync(ctx: BotContext) {
  const { client, config, db } = ctx;
  const inGuild = (m: { guild: { id: string } }) => m.guild.id === config.discord.guildId;

  client.on(Events.GuildMemberAdd, (member) => {
    if (!inGuild(member) || member.user.bot) return;
    syncMember(db, snapshotOf(member), ctx.roleMap, "live").catch((e) => log.error("member add sync failed", e));
  });

  client.on(Events.GuildMemberUpdate, (_old, member) => {
    if (!inGuild(member) || member.user.bot) return;
    syncMember(db, snapshotOf(member), ctx.roleMap, "live").catch((e) => log.error("member update sync failed", e));
  });

  client.on(Events.GuildMemberRemove, (member: GuildMember | PartialGuildMember) => {
    if (!inGuild(member)) return;
    markLeftServer(db, member.id).catch((e) => log.error("member remove failed", e));
  });

  const refreshRoles = (role: { guild: { id: string } }) => {
    if (role.guild.id !== config.discord.guildId) return;
    ctx.refreshRoleMap().catch((e) => log.error("role map refresh failed", e));
  };
  client.on(Events.GuildRoleCreate, refreshRoles);
  client.on(Events.GuildRoleUpdate, (_o, r) => refreshRoles(r));
  client.on(Events.GuildRoleDelete, refreshRoles);

  const lastStamp = new Map<string, number>();
  client.on(Events.MessageCreate, (message) => {
    if (!message.guild || message.guild.id !== config.discord.guildId || message.author.bot) return;
    const now = Date.now();
    if (now - (lastStamp.get(message.author.id) ?? 0) < MESSAGE_THROTTLE_MS) return;
    lastStamp.set(message.author.id, now);
    touchLastMessage(db, message.author.id, message.createdAt).catch((e) => log.error("last message stamp failed", e));
  });

  // Daily at 04:00 guild time, re-read everyone as a safety net.
  new Cron("0 4 * * *", { timezone: config.timezone, protect: true }, () => {
    fullSync(ctx).catch((e) => log.error("daily sync failed", e));
  });
}

/** Re-reads every server member's roles and marks anyone who left while the bot was offline. */
export async function fullSync(ctx: BotContext) {
  const started = Date.now();
  const guild = await ctx.guild();
  await ctx.refreshRoleMap();
  const all = await guild.members.fetch();
  let synced = 0;
  for (const member of all.values()) {
    if (member.user.bot) continue;
    const row = await syncMember(ctx.db, snapshotOf(member), ctx.roleMap, "daily_sync");
    if (row) synced++;
  }
  const stored = await ctx.db
    .select({ discordId: members.discordId })
    .from(members)
    .where(and(eq(members.inServer, true)));
  let left = 0;
  for (const { discordId } of stored) {
    if (!all.has(discordId)) {
      await markLeftServer(ctx.db, discordId);
      left++;
    }
  }
  log.info(`Full sync: ${synced} guild members synced, ${left} marked as left, ${Date.now() - started}ms`);
}
