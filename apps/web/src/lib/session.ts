import "server-only";
import { cookies } from "next/headers";
import { encode } from "next-auth/jwt";
import { loadConfig } from "@tn/config";
import { authUrl } from "@/auth";

const MAX_AGE = 30 * 24 * 3600;

/** Auth.js's session cookie name: the __Secure- form when the site runs on https. */
export function sessionCookieName() {
  return authUrl().startsWith("https:") ? "__Secure-authjs.session-token" : "authjs.session-token";
}

/**
 * Starts a session on this guild site for someone who logged in on the
 * DKPHall site. Same cookie and token format as an Auth.js login, so auth()
 * reads it as usual.
 */
export async function startGuildSession(user: { discordId: string; name: string; image: string | null }, guildId: number) {
  const name = sessionCookieName();
  const value = await encode({
    token: { discordId: user.discordId, guildId, name: user.name, picture: user.image, sub: user.discordId },
    secret: loadConfig().web.authSecret,
    salt: name,
    maxAge: MAX_AGE,
  });
  (await cookies()).set(name, value, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: name.startsWith("__Secure-"),
    maxAge: MAX_AGE,
  });
}

export async function endSession() {
  const jar = await cookies();
  for (const c of jar.getAll()) {
    if (c.name.includes("authjs.session-token")) jar.delete(c.name);
  }
}
