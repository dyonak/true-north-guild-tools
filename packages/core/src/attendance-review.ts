import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { eventLoot, eventReviewDms, events, eventTicks, mobs, tickAttendance, type Tx } from "@tn/db";
import type { GuildSettings } from "@tn/config";
import { recordAudit, SYSTEM_ACTOR } from "./audit";
import { attendanceWorth, attendingCharacters } from "./dkp";
import { archiveTime, AUTO_CLOSE_HOURS, checkpointLabel, type EventRow } from "./events";

type GuildLike = { settings: Pick<GuildSettings, "features"> };

/**
 * The attendance overview DM (Dustin, 2026-12-29). When the officer close
 * warning goes out, everyone on any of the raid's attendance gets a DM with
 * the checks they are on, what each is worth, the items recorded for them,
 * how to fix either, and a note that keeping it right is on them.
 *
 * Only once DKP is turned on for Everyone.
 */

/** Whether an event's attendees get the overview: DKP is on for Everyone, and the raid pays. */
export function sendsAttendanceReviews(guild: GuildLike, ev: Pick<EventRow, "awardsDkp" | "beforeDkpStart">) {
  return (guild.settings.features.dkp ?? "off") === "everyone" && ev.awardsDkp !== false && !ev.beforeDkpStart;
}

/**
 * Queues the overview for everyone on any of the event's attendance. Returns
 * how many were queued. A test event's overview goes to its creator only, like
 * its close warning. Safe to run again: nobody is queued twice.
 */
export async function queueAttendanceReviews(db: Tx, guild: GuildLike, ev: Pick<EventRow, "id" | "awardsDkp" | "beforeDkpStart" | "testMode" | "createdBy">): Promise<number> {
  if (!sendsAttendanceReviews(guild, ev)) return 0;
  const rows = await db
    .selectDistinct({ memberId: tickAttendance.memberId })
    .from(tickAttendance)
    .innerJoin(eventTicks, eq(eventTicks.id, tickAttendance.tickId))
    .where(eq(eventTicks.eventId, ev.id));
  const ids = rows.map((r) => r.memberId).filter((id) => !ev.testMode || id === ev.createdBy);
  if (!ids.length) return 0;
  const added = await db
    .insert(eventReviewDms)
    .values(ids.map((memberId) => ({ eventId: ev.id, memberId })))
    .onConflictDoNothing()
    .returning({ memberId: eventReviewDms.memberId });
  return added.length;
}

export interface AttendanceReview {
  eventId: number;
  title: string;
  startAt: Date;
  /** The character the DKP goes to, when they have one. */
  character: string | null;
  /** A single award raid: one attendance list, one award. */
  single: boolean;
  /** Each attendance check of the raid, and whether they are on it. Empty for a single award raid. */
  checks: { label: string; on: boolean; worth: number }[];
  /** Paid once to everyone on the attendance: a single award raid's award and bonus, No kill. */
  once: { label: string; amount: number }[];
  /** A single award raid not yet marked Kill or No Kill: what each would pay. */
  open: { ifKill: number; ifNoKill: number } | null;
  /** Given by hand at this event. */
  hand: number;
  /** Everything above for the checks they are on. */
  total: number;
  loot: { name: string; url: string | null; characterName: string | null; cost: number | null }[];
  closeAt: Date;
  archiveAt: Date;
  /** Items can still be added: the raid hasn't closed. */
  itemsOpen: boolean;
}

/** One member's overview of an event as it stands now. Null when they aren't on any of its attendance. */
export async function attendanceReview(db: Tx, settings: Pick<GuildSettings, "events">, ev: EventRow, memberId: string): Promise<AttendanceReview | null> {
  const ticks = await db.select().from(eventTicks).where(eq(eventTicks.eventId, ev.id)).orderBy(asc(eventTicks.takenAt), asc(eventTicks.idx));
  const mine = ticks.length
    ? new Set(
        (
          await db
            .select({ tickId: tickAttendance.tickId })
            .from(tickAttendance)
            .where(and(inArray(tickAttendance.tickId, ticks.map((t) => t.id)), eq(tickAttendance.memberId, memberId)))
        ).map((r) => r.tickId),
      )
    : new Set<number>();
  if (!mine.size) return null;
  const worth = await attendanceWorth(db, ev);
  const mobIds = [...new Set(ticks.filter((t) => t.kind === "kill" && t.mobId).map((t) => t.mobId!))];
  const mobNames = new Map(mobIds.length ? (await db.select({ id: mobs.id, name: mobs.name }).from(mobs).where(inArray(mobs.id, mobIds))).map((m) => [m.id, m.name]) : []);
  const checks = ev.singleAward
    ? []
    : ticks.map((t) => ({ label: checkpointLabel(t, t.kind === "kill" && t.mobId ? mobNames.get(t.mobId) : null), on: mine.has(t.id), worth: worth?.ticks[t.id] ?? 0 }));
  const once = (worth?.everyone ?? []).map((e) => ({ label: e.label, amount: e.amount }));
  const hand = worth?.hand[memberId] ?? 0;
  const single = worth?.single;
  const character = (await attendingCharacters(db, ev.id, [memberId])).get(memberId)?.name ?? null;
  const loot = await db
    .select({ name: eventLoot.name, url: eventLoot.url, characterName: eventLoot.characterName, cost: eventLoot.cost })
    .from(eventLoot)
    .where(and(eq(eventLoot.eventId, ev.id), eq(eventLoot.memberId, memberId)))
    .orderBy(asc(eventLoot.id));
  return {
    eventId: ev.id,
    title: ev.title,
    startAt: ev.startAt,
    character,
    single: ev.singleAward,
    checks,
    once,
    open: single?.outcome === "open" ? { ifKill: single.ifKill, ifNoKill: single.ifNoKill } : null,
    hand,
    total: checks.filter((c) => c.on).reduce((n, c) => n + c.worth, 0) + once.reduce((n, o) => n + o.amount, 0) + hand,
    loot,
    closeAt: new Date(ev.startAt.getTime() + AUTO_CLOSE_HOURS * 3_600_000),
    archiveAt: archiveTime(ev, settings),
    itemsOpen: ev.status === "live",
  };
}

/** The line every overview ends with (Dustin, 2026-12-29). */
export const REVIEW_RESPONSIBILITY =
  "⚠️ **It is your responsibility to ensure the accuracy of your DKP data.** Any incorrect entries discovered may lead to DKP docks or other interventions by our leadership team.";

const unix = (d: Date) => Math.floor(d.getTime() / 1000);
const dkp = (n: number) => `${n} DKP`;

/**
 * The overview as Discord text. `buttons` says which of the two buttons sit
 * under it, so the instructions only point at what is there; `eventUrl` is the
 * event's page on the site.
 */
export function reviewMessage(r: AttendanceReview, opts: { guildName: string; eventUrl?: string | null; buttons?: boolean } = { guildName: "" }): string {
  // Discord messages hold 2,000 characters: on a very long raid the lists are cut, never the instructions under them.
  for (const [checks, loot] of [[30, 15], [20, 10], [12, 6], [6, 3]] as const) {
    const text = reviewText(r, opts, checks, loot);
    if (text.length <= 2000) return text;
  }
  return reviewText(r, opts, 0, 0).slice(0, 2000);
}

function reviewText(r: AttendanceReview, opts: { guildName: string; eventUrl?: string | null; buttons?: boolean }, maxChecks: number, maxLoot: number): string {
  const buttons = opts.buttons !== false;
  const out: string[] = [];
  out.push(`📋 **Your attendance at ${r.title}** (<t:${unix(r.startAt)}:D>)${opts.guildName ? ` · ${opts.guildName}` : ""}`);
  // Dustin, 2026-12-29: say when loot and attendance lock, not that the raid "closes".
  out.push(
    `This is what's recorded for you. Please check it now: ${r.itemsOpen ? `loot will be locked for this raid <t:${unix(r.closeAt)}:R>` : "loot is already locked for this raid"} and attendance will be locked <t:${unix(r.archiveAt)}:R>, at which time the raid will be archived.`,
  );
  out.push("", `**Attendance**${r.character ? ` (DKP goes to ${r.character})` : ""}`);
  if (r.single) {
    out.push("✅ You're on the raid's attendance.");
    if (r.open) out.push(r.open.ifKill === r.open.ifNoKill ? `It pays ${dkp(r.open.ifKill)}.` : `It isn't marked Kill or No Kill yet: Kill pays ${dkp(r.open.ifKill)}, No Kill pays ${dkp(r.open.ifNoKill)}.`);
  } else {
    const lines = r.checks.map((c) => (c.on ? `✅ ${c.label}: ${dkp(c.worth)}` : `▫️ ${c.label}: not on it (${dkp(c.worth)})`));
    const shown = lines.slice(0, maxChecks);
    out.push(...shown);
    if (lines.length > shown.length) out.push(`…and ${lines.length - shown.length} more on the event page.`);
  }
  for (const o of r.once) out.push(`✅ ${o.label}: ${dkp(o.amount)}`);
  if (r.hand) out.push(`✅ Awarded by an officer: ${dkp(r.hand)}`);
  if (!r.open) out.push(`**Total: ${dkp(r.total)}**`);
  out.push("", "**Loot**");
  if (r.loot.length) {
    const lines = r.loot.map((l) => `💰 ${l.url ? `[${l.name}](<${l.url}>)` : l.name}${l.characterName ? ` → ${l.characterName}` : ""}${l.cost ? ` for ${dkp(l.cost)}` : ""}`);
    out.push(...lines.slice(0, maxLoot));
    if (lines.length > maxLoot) out.push(`…and ${lines.length - maxLoot} more on the event page.`);
  } else out.push("No items are recorded for you.");
  out.push("", "**Something wrong or missing?**");
  out.push(
    buttons
      ? `• Attendance: press **Fix My Attendance** below and ${r.single ? "say whether you were at the raid" : "select every check you were at"}. You can do this until attendance is locked.`
      : `• Attendance: use **My attendance** in the event's channel${opts.eventUrl ? " or on its page" : ""}. You can do this until attendance is locked.`,
  );
  out.push(
    r.itemsOpen
      ? buttons
        ? `• An item you won isn't listed: press **Add Missed Item** below for how to add it with \`/event item add\`. Loot locks <t:${unix(r.closeAt)}:R>.`
        : `• An item you won isn't listed: use \`/event item add\` in the event's thread. Loot locks <t:${unix(r.closeAt)}:R>.`
      : "• An item you won isn't listed: loot is locked for this raid, so ask an officer.",
  );
  out.push("• Anything else, like a wrong item or price: ask an officer before the raid is archived.");
  if (opts.eventUrl) out.push(`• The full raid: ${opts.eventUrl}`);
  out.push("", REVIEW_RESPONSIBILITY);
  return out.join("\n");
}

/** A DM left in "sending" this long was cut off by a restart: it's taken again. */
export const REVIEW_RECLAIM_MS = 5 * 60_000;

/**
 * Takes up to `limit` queued overviews to send, oldest first, marking them
 * "sending" so a second pass doesn't take them too.
 */
export async function claimReviewDms(db: Tx, limit = 10, now = new Date()) {
  return db.transaction(async (tx) => {
    const stale = new Date(now.getTime() - REVIEW_RECLAIM_MS);
    const rows = await tx
      .select({ eventId: eventReviewDms.eventId, memberId: eventReviewDms.memberId })
      .from(eventReviewDms)
      .where(or(eq(eventReviewDms.state, "pending"), and(eq(eventReviewDms.state, "sending"), lt(eventReviewDms.claimedAt, stale))))
      .orderBy(asc(eventReviewDms.createdAt), asc(eventReviewDms.memberId))
      .limit(limit)
      .for("update", { skipLocked: true });
    for (const r of rows) {
      await tx.update(eventReviewDms).set({ state: "sending", claimedAt: now }).where(and(eq(eventReviewDms.eventId, r.eventId), eq(eventReviewDms.memberId, r.memberId)));
    }
    return rows;
  });
}

/**
 * sent = delivered; closed = their DMs are closed; failed = Discord doesn't
 * know them; skipped = nothing to say (off the attendance since, event gone,
 * DKP turned back down); retry = try again next pass.
 */
export type ReviewOutcome = "sent" | "closed" | "failed" | "skipped" | "retry";

export async function finishReviewDm(db: Tx, eventId: number, memberId: string, outcome: ReviewOutcome, now = new Date()) {
  await db
    .update(eventReviewDms)
    .set(outcome === "retry" ? { state: "pending", claimedAt: null } : { state: outcome, doneAt: now })
    .where(and(eq(eventReviewDms.eventId, eventId), eq(eventReviewDms.memberId, memberId)));
}

/**
 * Events whose overviews have all gone out (or failed) and haven't been
 * summed up yet: one audit entry each, and the people whose DMs are closed,
 * to point at the overview in the event's channel instead.
 */
export async function finishedReviewBatches(db: Tx) {
  const open = db
    .select({ one: sql`1` })
    .from(eventReviewDms)
    .where(and(eq(eventReviewDms.eventId, events.id), inArray(eventReviewDms.state, ["pending", "sending"])));
  const rows = await db
    .select({ eventId: eventReviewDms.eventId, memberId: eventReviewDms.memberId, state: eventReviewDms.state })
    .from(eventReviewDms)
    .innerJoin(events, eq(events.id, eventReviewDms.eventId))
    .where(and(isNull(eventReviewDms.reportedAt), sql`not exists ${open}`))
    .orderBy(asc(eventReviewDms.eventId), asc(eventReviewDms.memberId));
  const byEvent = new Map<number, { eventId: number; sent: number; skipped: number; failed: number; closed: string[] }>();
  for (const r of rows) {
    const b = byEvent.get(r.eventId) ?? { eventId: r.eventId, sent: 0, skipped: 0, failed: 0, closed: [] };
    if (r.state === "sent") b.sent++;
    else if (r.state === "closed") b.closed.push(r.memberId);
    else if (r.state === "skipped") b.skipped++;
    else b.failed++;
    byEvent.set(r.eventId, b);
  }
  return [...byEvent.values()];
}

/** Marks a finished batch as summed up, with its audit entry. */
export async function reportReviewBatch(db: Tx, ev: Pick<EventRow, "id" | "title">, batch: { sent: number; skipped: number; failed: number; closed: string[] }, now = new Date()) {
  return db.transaction(async (tx) => {
    const marked = await tx
      .update(eventReviewDms)
      .set({ reportedAt: now })
      .where(and(eq(eventReviewDms.eventId, ev.id), isNull(eventReviewDms.reportedAt)))
      .returning({ memberId: eventReviewDms.memberId });
    if (!marked.length) return false;
    const missed = batch.closed.length + batch.failed;
    const parts = [`${batch.sent} sent`];
    if (batch.closed.length) parts.push(`${batch.closed.length} with DMs closed (pinged in the event channel instead)`);
    if (batch.failed) parts.push(`${batch.failed} couldn't be reached`);
    await recordAudit(tx, SYSTEM_ACTOR, {
      type: "dkp",
      action: "event.attendance_review",
      summary: `Attendance overview DMs for ${ev.title}: ${parts.join(", ")}`,
      entityType: "event",
      entityId: ev.id,
      after: { sent: batch.sent, closed: batch.closed, failed: batch.failed, skipped: batch.skipped, missed },
    });
    return true;
  });
}
