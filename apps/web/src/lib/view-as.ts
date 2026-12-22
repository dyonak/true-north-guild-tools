import "server-only";
import { cookies } from "next/headers";
import { sessionCookieName } from "./session";

const COOKIE = "tn-view-as";

/**
 * The role stored for this person, unchecked: getViewer only applies it when
 * it's below their own, so the cookie can lower access but never raise it.
 */
export async function readViewAs(discordId: string): Promise<string | null> {
  const [id, role] = ((await cookies()).get(COOKIE)?.value ?? "").split(":");
  return id === discordId && role ? role : null;
}

/** Kept until the browser closes, they exit, or they log out. */
export async function writeViewAs(discordId: string, role: string) {
  (await cookies()).set(COOKIE, `${discordId}:${role}`, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: sessionCookieName().startsWith("__Secure-"),
  });
}

export async function clearViewAs() {
  (await cookies()).delete(COOKIE);
}
