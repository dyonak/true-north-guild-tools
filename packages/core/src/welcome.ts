import { and, eq, inArray } from "drizzle-orm";
import type { GuildSettings } from "@tn/config";
import { members, type Tx } from "@tn/db";
import { recordAudit, SYSTEM_ACTOR } from "./audit";

/** The built-in welcome. {name}, {guild} and {site} are filled in when it is sent. */
export const DEFAULT_WELCOME_MESSAGE = `👋 **Welcome to {guild}, {name}!** Thanks for applying. Next, please add your characters to the guild roster so officers can see who you play.

**On the website:** {site}/characters
1. Log in with Discord.
2. On **My characters**, fill in the add form with each character's name, class, race and level.
3. Add tradeskills and keys from each character's card.

**Or with the bot,** in any channel of our Discord server:
\`/character add name:Thorin class:Fighter race:Dwarf level:12\`
Run it once per character. Use \`/character skill set\` for tradeskills and \`/character key add\` for keys. Type \`/polarishelp\` to see every command.

Questions? Ask any officer. Good luck with your application!`;

/** Welcomes queued longer ago than this (bot offline, switch turned on late) are skipped rather than sent stale. */
export const WELCOME_MAX_AGE_MS = 2 * 24 * 60 * 60_000;

export interface WelcomeValues {
  name: string;
  guild: string;
  /** Roster site address, no trailing slash. */
  site: string;
}

/** The message text for one applicant: the guild's custom text, else the built-in one. */
export function renderWelcome(settings: Pick<GuildSettings, "welcome">, v: WelcomeValues): string {
  const template = settings.welcome.message.trim() || DEFAULT_WELCOME_MESSAGE;
  const site = v.site.replace(/\/$/, "");
  return template.replace(/\{(name|guild|site)\}/g, (_, k: keyof WelcomeValues) => (k === "site" ? site : v[k])).slice(0, 2000);
}

/** Members whose welcome is waiting (or was mid-send when the bot stopped). */
export async function pendingWelcomes(db: Tx) {
  return db
    .select({ discordId: members.discordId, displayName: members.displayName, state: members.welcomeState, queuedAt: members.welcomeQueuedAt })
    .from(members)
    .where(inArray(members.welcomeState, ["pending", "sending"]));
}

/** Marks a welcome as being sent. False when another pass already took it. */
export async function claimWelcome(db: Tx, discordId: string): Promise<boolean> {
  const rows = await db
    .update(members)
    .set({ welcomeState: "sending" })
    .where(and(eq(members.discordId, discordId), inArray(members.welcomeState, ["pending", "sending"])))
    .returning({ id: members.discordId });
  return rows.length > 0;
}

/**
 * sent = DM delivered; posted = DMs closed, so it went to the fallback channel;
 * failed = DMs closed and no fallback channel; skipped = not sent (see reason);
 * retry = Discord refused for another reason, try again next pass.
 */
export type WelcomeOutcome = "sent" | "posted" | "failed" | "skipped" | "retry";

const OUTCOME_SUMMARY = {
  sent: "was sent the applicant welcome DM",
  posted: "has DMs closed, so the applicant welcome was posted in the welcome channel instead",
  failed: "couldn't be sent the applicant welcome DM (their DMs are closed and no fallback channel is set in Settings)",
  skipped: "wasn't sent the applicant welcome",
} as const;

/** Records how a welcome ended. "retry" puts it back in the queue for the next pass. */
export async function finishWelcome(db: Tx, discordId: string, name: string, outcome: WelcomeOutcome, reason?: string) {
  if (outcome === "retry") {
    await db.update(members).set({ welcomeState: "pending" }).where(and(eq(members.discordId, discordId), eq(members.welcomeState, "sending")));
    return;
  }
  await db.update(members).set({ welcomeState: outcome === "posted" ? "sent" : outcome }).where(eq(members.discordId, discordId));
  // Every outcome is audited, so a missing welcome always has an explanation in the audit log.
  await recordAudit(db, SYSTEM_ACTOR, {
    type: "roster",
    action: `member.welcome_${outcome}`,
    summary: `${name} ${OUTCOME_SUMMARY[outcome]}${reason ? ` (${reason})` : ""}`,
    entityType: "member",
    entityId: discordId,
  });
}
