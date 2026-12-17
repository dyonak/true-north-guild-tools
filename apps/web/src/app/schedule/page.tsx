import Link from "next/link";
import { and, eq, sql } from "drizzle-orm";
import { canCreateEvents, listEventsBetween, STATUS_LABEL, toZonedInputs } from "@tn/core";
import { eventSignups } from "@tn/db";
import { WeekCalendar, type CalendarItem } from "@/components/WeekCalendar";
import { discordChannelUrl, discordScheduledEvents } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireEvents } from "@/lib/viewer";

const DAY = 86_400_000;

function shift(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  return new Date(d.getTime() + days * DAY).toISOString().slice(0, 10);
}

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const viewer = await requireEvents();
  const { guild } = viewer;
  const sp = await searchParams;
  const week = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? sp.week : toZonedInputs(new Date(), guild.timezone).date;
  // Fetch a little either side: the calendar draws the week in the viewer's own time zone.
  const from = new Date(new Date(`${week}T00:00:00Z`).getTime() - 8 * DAY);
  const to = new Date(new Date(`${week}T00:00:00Z`).getTime() + 9 * DAY);
  const canCreate = canCreateEvents(viewer.access);

  const [rows, counts, discord] = await Promise.all([
    scoped((db) => listEventsBetween(db, from, to)),
    scoped((db) =>
      db
        .select({ eventId: eventSignups.eventId, n: sql<number>`count(*)::int` })
        .from(eventSignups)
        .where(and(eq(eventSignups.status, "going"), eq(eventSignups.waitlisted, false)))
        .groupBy(eventSignups.eventId),
    ),
    discordScheduledEvents(guild, from, to),
  ]);
  // Test events (made before the switch reached Everyone) are only for officers and Guild Admins.
  const visible = rows.filter((e) => e.status !== "cancelled" && (!e.testMode || viewer.access.isOfficer || viewer.access.isGuildAdmin || viewer.access.isSuperAdmin));
  const ownDiscordIds = new Set(rows.map((e) => e.discordEventId).filter(Boolean));
  const items: CalendarItem[] = [
    ...visible.map((e) => ({
      key: `e${e.id}`,
      title: e.title,
      start: e.startAt.toISOString(),
      href: e.channelId ? discordChannelUrl(guild, e.channelId) : null,
      kind: "event" as const,
      status: STATUS_LABEL[e.status],
      signups: counts.find((c) => c.eventId === e.id)?.n ?? 0,
      editHref: canCreate && e.status !== "archived" ? `/schedule/${e.id}` : undefined,
    })),
    // A Discord event the bot made for one of our events is the same event: show it once.
    ...discord.events.filter((d) => !ownDiscordIds.has(d.discordId)).map((d) => ({ key: `d${d.id}`, title: d.name, start: d.start, href: d.url, kind: "discord" as const })),
  ];

  return (
    <>
      <div className="week-nav">
        <h1 style={{ margin: 0 }}>Events</h1>
        <span className="spacer" />
        <Link href={`/schedule?week=${shift(week, -7)}`} className="button secondary">← Previous week</Link>
        <Link href="/schedule" className="button secondary">This week</Link>
        <Link href={`/schedule?week=${shift(week, 7)}`} className="button secondary">Next week →</Link>
        {canCreate ? <Link href="/schedule/new" className="button">New event</Link> : null}
      </div>
      <WeekCalendar weekOf={week} items={items} />
      {discord.error && (viewer.access.isGuildAdmin || viewer.access.isSuperAdmin) ? (
        <p className="msg error">Couldn&apos;t read this server&apos;s Discord Events: {discord.error}</p>
      ) : null}
      <p className="muted small">Click an event to open its Discord channel, where you sign up.</p>
    </>
  );
}
