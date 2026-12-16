import { headers } from "next/headers";
import { loadConfig } from "@tn/config";
import { syncMember } from "@tn/core";
import { normalizeHost, platformDb, readLoginTicket, useLoginTicket, withGuild } from "@tn/db";
import { avatarUrl, fetchGuildMemberAsBot, getRoleMap } from "@/lib/discord";
import { redirectTo, safeNext } from "@/lib/handoff";
import { startGuildSession } from "@/lib/session";
import { getGuild } from "@/lib/site";

/** Guild site: turns a one-time ticket from the DKPHall site into a session here. */
export async function GET(req: Request) {
  const guild = await getGuild();
  if (!guild) return new Response("Not found", { status: 404 });
  const params = new URL(req.url).searchParams;
  const host = normalizeHost((await headers()).get("host"));
  const ticket = readLoginTicket(params.get("ticket") ?? "", loadConfig().web.authSecret, host);
  if (!ticket || ticket.guildId !== guild.id || !(await useLoginTicket(platformDb(), ticket))) {
    return redirectTo("/?login=expired");
  }

  // Read their roles in the guild's Discord server now, as a direct login would.
  try {
    const gm = await fetchGuildMemberAsBot(guild, ticket.discordId);
    if (gm && guild.discordGuildId) {
      const roleMap = await getRoleMap(guild);
      const snapshot = {
        discordId: gm.user.id,
        username: gm.user.username,
        displayName: gm.nick ?? gm.user.global_name ?? gm.user.username,
        avatarUrl: avatarUrl(gm, guild.discordGuildId),
        discordJoinedAt: new Date(gm.joined_at),
        roleIds: gm.roles,
      };
      await withGuild(guild.id, (db) => syncMember(db, snapshot, roleMap, "login"));
    }
  } catch (err) {
    console.error(`Role sync at login failed for guild ${guild.id}`, err);
  }

  await startGuildSession({ discordId: ticket.discordId, name: ticket.name, image: ticket.image }, guild.id);
  return redirectTo(safeNext(params.get("next")));
}
