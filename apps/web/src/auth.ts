import NextAuth from "next-auth";
import Discord from "next-auth/providers/discord";
import { loadConfig } from "@tn/config";
import { syncMember } from "@tn/core";
import { getDb } from "@tn/db";
import { avatarUrl, fetchOwnGuildMember, getRoleMap } from "@/lib/discord";

declare module "next-auth" {
  interface Session {
    discordId: string;
  }
}

export const { handlers, auth, signIn, signOut } = NextAuth(() => {
  const config = loadConfig();
  // Build every Auth.js URL (the OAuth redirect_uri and the redirect after
  // login) from web.url. Behind a reverse proxy the container sees requests as
  // http://localhost:3000, which would otherwise end up in those redirects.
  process.env.AUTH_URL = config.web.url;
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
        // Only what we need: who you are, and your roles in our server.
        authorization: { params: { scope: "identify guilds.members.read" } },
      }),
    ],
    pages: { signIn: "/" },
    callbacks: {
      async signIn({ account, profile }) {
        if (!account?.access_token || !profile?.id) return false;
        // Roles are read live from Discord at login and stored on the member record.
        const gm = await fetchOwnGuildMember(account.access_token, config.discord.guildId);
        if (gm) {
          const roleMap = await getRoleMap(config);
          await syncMember(
            getDb(),
            {
              discordId: gm.user.id,
              username: gm.user.username,
              displayName: gm.nick ?? gm.user.global_name ?? gm.user.username,
              avatarUrl: avatarUrl(gm, config.discord.guildId),
              discordJoinedAt: new Date(gm.joined_at),
              roleIds: gm.roles,
            },
            roleMap,
            "login",
          );
        }
        return true;
      },
      async jwt({ token, profile }) {
        if (profile?.id) token.discordId = String(profile.id);
        return token;
      },
      async session({ session, token }) {
        session.discordId = String(token.discordId ?? "");
        return session;
      },
    },
  };
});
