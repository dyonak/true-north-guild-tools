/**
 * Sharing to Discord from the site: a member picks a channel and the bot posts
 * an embed there for them. The web app queues the share; the bot posts it a few
 * seconds later and records the message (or why it couldn't).
 */
import { and, asc, eq, gte, isNull, sql } from "drizzle-orm";
import { discordShares, type DiscordSharePayload, type Tx } from "@tn/db";
import type { Actor } from "./audit";
import { PermissionError, UserError } from "./errors";
import { GEAR_SLOT_KEYS, GEAR_STAT_GROUPS, gearTotals } from "./gear-math";
import { DEFAULT_GEAR_SET_NAME, getGearSet, type GearSetView } from "./gear-sets";
import { canManageCharactersOf } from "./roster";

/** How many shares one person can send in a minute. */
export const SHARES_PER_MINUTE = 3;
/** The bot gives up on a share after this many tries, or once it's this old. */
export const MAX_SHARE_ATTEMPTS = 3;
export const SHARE_MAX_AGE_MS = 10 * 60_000;

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** The Discord embed for a gear set: who it is, what the set adds, and a link to the whole thing. */
export function gearShareEmbed(view: GearSetView, url: string, sharedBy: string): DiscordSharePayload {
  const { character, set, slots } = view;
  const totals = gearTotals(Object.values(slots).map((i) => i?.n));
  const lines = (group: keyof typeof GEAR_STAT_GROUPS) => GEAR_STAT_GROUPS[group].map((d) => `${d.label} **${signed(totals[d.key])}**`).join("\n");
  const who = [character.level ? `Level ${character.level}` : null, character.raceName, character.className].filter(Boolean).join(" ");
  const filled = Object.keys(slots).length;
  return {
    title: `${character.name} · ${set.isDefault ? DEFAULT_GEAR_SET_NAME : set.name} gear set`.slice(0, 250),
    url,
    description: [who, `Shared by <@${sharedBy}>`].filter(Boolean).join("\n"),
    fields: [
      { name: "Added Stats", value: lines("core"), inline: true },
      { name: "Attributes", value: lines("attributes"), inline: true },
      { name: "Resistances", value: lines("resists"), inline: true },
      { name: "Gear", value: `${filled} of ${GEAR_SLOT_KEYS.length} slots filled · [View the whole gear set](${url})` },
    ],
  };
}

/**
 * Queues a character's gear set to be posted in a Discord channel. Only the
 * people who can change the set can share it. The caller has already checked
 * that the person can send in that channel; the bot checks again before posting.
 */
export async function queueGearShare(db: Tx, actor: Actor, input: { characterId: number; setId: number | null; channelId: string; siteUrl: string }) {
  const sharer = actor.discordId;
  if (!sharer || !actor.access?.isGuildMember) throw new PermissionError("Only guild members can share gear sets.");
  if (!/^\d{17,20}$/.test(input.channelId)) throw new UserError("Pick a channel.");
  const view = await getGearSet(db, input.characterId, input.setId);
  if (!view) throw new UserError("That gear set is gone.");
  if (!canManageCharactersOf(actor, view.character.memberId)) throw new PermissionError("Only the character's player can share its gear sets.");
  if (!Object.keys(view.slots).length) throw new UserError("This gear set has nothing in it yet. Add an item before sharing it.");
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(discordShares)
    .where(and(eq(discordShares.requestedBy, sharer), gte(discordShares.createdAt, new Date(Date.now() - 60_000))));
  if (n >= SHARES_PER_MINUTE) throw new UserError("That's a lot of sharing. Give it a minute and try again.");
  const url = `${input.siteUrl.replace(/\/$/, "")}/gear/${view.character.id}${view.set.isDefault || view.set.id === null ? "" : `?set=${view.set.id}`}`;
  const [row] = await db
    .insert(discordShares)
    .values({ kind: "gear_set", channelId: input.channelId, requestedBy: sharer, payload: gearShareEmbed(view, url, sharer) })
    .returning();
  return row!;
}

/** Shares waiting to be posted, oldest first. */
export function pendingShares(db: Tx, limit = 10) {
  return db.select().from(discordShares).where(isNull(discordShares.doneAt)).orderBy(asc(discordShares.id)).limit(limit);
}

export async function shareSent(db: Tx, id: number, messageId: string) {
  await db.update(discordShares).set({ doneAt: new Date(), messageId, error: null }).where(eq(discordShares.id, id));
}

/** Records a failed try. `final` (or running out of tries) stops further attempts. */
export async function shareFailed(db: Tx, id: number, error: string, final = false) {
  await db
    .update(discordShares)
    .set({
      attempts: sql`${discordShares.attempts} + 1`,
      error: error.slice(0, 500),
      doneAt: final ? new Date() : sql`case when ${discordShares.attempts} + 1 >= ${MAX_SHARE_ATTEMPTS} then now() else null end`,
    })
    .where(eq(discordShares.id, id));
}
