import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { loadConfig } from "@tn/config";
import { syncMember } from "@tn/core";
import { platformUrl, withGuild } from "@tn/db";
import { avatarUrl, fetchOwnGuildMember, getRoleMap } from "@/lib/discord";
import { getSite } from "@/lib/site";

declare module "next-auth" {
  interface Session {
    discordId: string;
    /** Guild whose site the session was made on. */
    guildId?: number;
    /** A login on the DKPHall site itself (account pages), not on a guild site. */
    platform?: boolean;
  }
}

/** Where Auth.js runs: the DKPHall site with many guilds, else the guild's own address. */
export function authUrl() {
  const config = loadConfig();
  return platformUrl(config) ?? config.web.url;
}

export const { handlers, auth, signIn, signOut } = NextAuth(() => {
  const config = loadConfig();
  // Build every Auth.js URL (the OAuth redirect_uri and the redirect after
  // login) from one address. Behind a reverse proxy the container sees requests
  // as http://localhost:3000, which would otherwise end up in those redirects.
  // With many guilds that address is the DKPHall site: Discord allows only a few
  // redirect URLs, so everyone logs in there and is handed back to their guild
  // site with a one-time ticket (see /api/handoff and /api/session/handoff).
  // With many guilds, Auth.js answers on more than one address (the DKPHall site
  // and custom domains with direct login), so it takes the address from the
  // proxy's Host and X-Forwarded-Proto headers instead of one fixed URL.
  if (platformUrl(config)) delete process.env.AUTH_URL;
  else process.env.AUTH_URL = authUrl();
  return {
    secret: config.web.authSecret,
    trustHost: true,
    session: { strategy: "jwt", maxAge: 30 * 24 * 3600 },
    providers: [
      Discord({
        // Discord now returns an "iss" parameter on the OAuth callback (RFC 9207).
        // Auth.js checks it against the provider's issuer, which defaults to a
        // placeholder, so login fails without this. Value from
        // https://discord.com/.well-known/openid-configuration
        issuer: "https://discord.com",
        clientId: config.discord.clientId,
        clientSecret: config.discord.clientSecret,
        // Only what we need: who you are, and your roles in the guild's server.
        authorization: { params: { scope: "identify guilds.members.read" } },
      }),
    ],
    // With a base domain, failed logins land on the DKPHall login page with a
    // "try again" message instead of Auth.js's bare "Server error" page.
    pages: { signIn: "/", ...(platformUrl(config) ? { error: "/login" } : {}) },
    callbacks: {
      async signIn({ account, profile }) {
        if (!account?.access_token || !profile?.id) return false;
        const site = await getSite();
        if (site.kind === "platform") return true; // guild roles are read at handoff
        if (site.kind !== "guild") return false;
        const guild = site.guild;
        // Single-guild mode: roles are read live from Discord at login and stored on the member record.
        const serverId = guild.discordGuildId;
        const gm = serverId ? await fetchOwnGuildMember(account.access_token, serverId) : null;
        if (gm && serverId) {
          const roleMap = await getRoleMap(guild);
          const snapshot = {
            discordId: gm.user.id,
            username: gm.user.username,
            displayName: gm.nick ?? gm.user.global_name ?? gm.user.username,
            avatarUrl: avatarUrl(gm, serverId),
            discordJoinedAt: new Date(gm.joined_at),
            roleIds: gm.roles,
          };
          await withGuild(guild.id, (db) => syncMember(db, snapshot, roleMap, "login"));
        }
        return true;
      },
      async jwt({ token, profile }) {
        if (profile?.id) {
          token.discordId = String(profile.id);
          const site = await getSite();
          if (site.kind === "guild") token.guildId = site.guild.id;
          else token.platform = true;
        }
        return token;
      },
      async session({ session, token }) {
        session.discordId = String(token.discordId ?? "");
        if (typeof token.guildId === "number") session.guildId = token.guildId;
        if (token.platform === true) session.platform = true;
        return session;
      },
    },
  };
});
