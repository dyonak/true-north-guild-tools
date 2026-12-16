import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { lt } from "drizzle-orm";
import type { Tx } from "./index";
import { loginTickets } from "./schema";

/**
 * A login handed from the DKPHall site to a guild site: who logged in, for
 * which guild and address, valid for a minute and usable once.
 */
export interface LoginTicket {
  discordId: string;
  name: string;
  image: string | null;
  guildId: number;
  host: string;
  nonce: string;
  expiresAt: number;
}

const TTL_MS = 60_000;

function sign(body: string, secret: string) {
  return createHmac("sha256", `login-ticket:${secret}`).update(body).digest("base64url");
}

export function createLoginTicket(
  input: Omit<LoginTicket, "nonce" | "expiresAt">,
  secret: string,
  now = Date.now(),
): string {
  const ticket: LoginTicket = { ...input, nonce: randomBytes(16).toString("base64url"), expiresAt: now + TTL_MS };
  const body = Buffer.from(JSON.stringify(ticket)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** Checks the signature, expiry and address. Returns null for anything wrong. */
export function readLoginTicket(token: string, secret: string, host: string, now = Date.now()): LoginTicket | null {
  const [body, mac] = token.split(".");
  if (!body || !mac) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let t: LoginTicket;
  try {
    t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as LoginTicket;
  } catch {
    return null;
  }
  if (typeof t.expiresAt !== "number" || t.expiresAt < now) return null;
  if (t.host !== host) return null;
  return t;
}

/** Marks a ticket used. False if it was used before. Platform connection. */
export async function useLoginTicket(db: Tx, t: LoginTicket): Promise<boolean> {
  await db.delete(loginTickets).where(lt(loginTickets.expiresAt, new Date()));
  const rows = await db
    .insert(loginTickets)
    .values({ nonce: t.nonce, expiresAt: new Date(t.expiresAt) })
    .onConflictDoNothing()
    .returning({ nonce: loginTickets.nonce });
  return rows.length === 1;
}
