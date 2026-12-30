import Link from "next/link";
import { ne, sql } from "drizzle-orm";
import { canCreateAnyEvent, featureEnabled, canAddLoot, canEditEvent, hourlyRaidDisplayEnd, lastTimedChecks, levelRangeLabel, listClassGroups, listEventsBetween, listEventTypes, listMobs, memberSignups, projectedOccurrences, signupCharacters, signupsOpen, STATUS_LABEL, toZonedInputs, type RoleSlot } from "@tn/core";
import { eventSignups } from "@tn/db";
import { WeekCalendar, type CalendarItem } from "@/components/WeekCalendar";
import { TimersSection } from "@/components/TimersSection";
import { discordChannelUrl, discordScheduledEvents } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireEvents } from "@/lib/viewer";

export const metadata = { title: "Schedule" };

const DAY = 86_400_000;

function shift(date: string, days: number) {
  const d = new Date(`${date}T12:00:00Z`);
  return new Date(d.getTime() + days * DAY).toISOString().slice(0, 10);
}

export default async function SchedulePage({ searchParams }: { searchParams: Promise<{ week?: string; deleted?: string }> }) {
  const viewer = await requireEvents();
  const { guild } = viewer;
  const sp = await searchParams;
  const week = sp.week && /^\d{4}-\d{2}-\d{2}$/.test(sp.week) ? sp.week : toZonedInputs(new Date(), guild.timezone).date;
  // Fetch a little either side: the calendar draws the week in the viewer's own time zone.
  const from = new Date(new Date(`${week}T00:00:00Z`).getTime() - 8 * DAY);
  const to = new Date(new Date(`${week}T00:00:00Z`).getTime() + 9 * DAY);

  const [rows, counts, types, mobs, groups, discord, upcoming] = await Promise.all([
    scoped((db) => listEventsBetween(db, from, to)),
    scoped((db) =>
      db
        .select({ eventId: eventSignups.eventId, status: eventSignups.status, waitlisted: eventSignups.waitlisted, groupId: eventSignups.groupId, n: sql<number>`count(*)::int` })
        .from(eventSignups)
        .where(ne(eventSignups.status, "declined"))
        .groupBy(eventSignups.eventId, eventSignups.status, eventSignups.waitlisted, eventSignups.groupId),
    ),
    scoped((db) => listEventTypes(db, { includeInactive: true })),
    scoped((db) => listMobs(db, { includeInactive: true })),
    scoped((db) => listClassGroups(db, { includeInactive: true, allEvents: true })),
    discordScheduledEvents(guild, from, to),
    scoped((db) => projectedOccurrences(db, from, to, guild.timezone)),
  ]);
  const [mine, characters, lastChecks] = await scoped(
    async (db) => [await memberSignups(db, viewer.discordId, rows.map((e) => e.id)), await signupCharacters(db, viewer.discordId), await lastTimedChecks(db, rows.filter((e) => e.awardsDkp && !e.singleAward && e.status !== "scheduled").map((e) => e.id))] as const,
  );
  const canCreate = canCreateAnyEvent(viewer.access, types);
  const sum = (eventId: number, pick: (c: (typeof counts)[number]) => boolean) => counts.filter((c) => c.eventId === eventId && pick(c)).reduce((a, c) => a + c.n, 0);
  // Test events (made before the switch reached Everyone) are only for officers and Guild Admins.
  const visible = rows.filter((e) => e.status !== "cancelled" && (!e.testMode || viewer.access.isOfficer || viewer.access.isGuildAdmin || viewer.access.isSuperAdmin));
  const ownDiscordIds = new Set(rows.map((e) => e.discordEventId).filter(Boolean));
  const items: CalendarItem[] = [
    ...visible.map((e) => ({
      key: `e${e.id}`,
      title: e.title,
      start: e.startAt.toISOString(),
      // An hourly raid grows by an hour at each attendance check until it's stopped (Dustin, 2026-12-29).
      end: hourlyRaidDisplayEnd(e, lastChecks.get(e.id))?.toISOString() ?? null,
      href: e.channelId ? discordChannelUrl(guild, e.channelId) : null,
      kind: "event" as const,
      started: e.status !== "scheduled",
      dkp: e.awardsDkp,
      // Glows while it runs, however long that is; a raid someone stopped is over even though it stays open until it closes (Dustin, 2026-12-23).
      active: e.status === "live" && !e.endedAt,
      // An event that doesn't award DKP has no Stop: it glows only for the hour the calendar draws it as (Dustin, 2026-12-23).
      activeUntil: e.awardsDkp ? undefined : new Date(e.startAt.getTime() + 3_600_000).toISOString(),
      status: e.status === "live" && e.endedAt ? "Raid ended" : STATUS_LABEL[e.status],
      test: e.testMode,
      repeats: !!e.seriesId,
      typeName: types.find((t) => t.id === e.templateId)?.name ?? null,
      mobName: mobs.find((m) => m.id === e.mobId)?.name ?? null,
      description: e.description || null,
      imageUrl: e.imageId ? `/api/event-image/${e.imageId}` : null,
      going: sum(e.id, (c) => c.status === "going" && !c.waitlisted),
      tentative: sum(e.id, (c) => c.status === "tentative"),
      waitlist: sum(e.id, (c) => c.waitlisted),
      cap: e.signupCap,
      levels: levelRangeLabel(e),
      roles: ((e.roleSlots as RoleSlot[]) ?? []).map((r) => ({
        name: groups.find((g) => g.id === r.groupId)?.name ?? "Role",
        going: sum(e.id, (c) => c.status === "going" && !c.waitlisted && c.groupId === r.groupId),
        required: r.required,
        allowed: r.allowed,
      })),
      editHref: canEditEvent(viewer.access, viewer.discordId, e) && e.status !== "archived" ? `/schedule/${e.id}` : undefined,
      itemsHref: (e.awardsDkp ? canAddLoot(viewer.access, viewer.discordId, e) : !e.testMode) ? `/schedule/${e.id}` : undefined,
      rsvp: { eventId: e.id, open: signupsOpen(e), mine: mine.find((s) => s.eventId === e.id) ?? null },
    })),
    // Coming weeks of repeating events: shown here only; each is made for real when the week before starts.
    ...upcoming
      .filter((u) => !u.testMode || viewer.access.isOfficer || viewer.access.isGuildAdmin || viewer.access.isSuperAdmin)
      .map((u) => ({
        key: `p${u.seriesId}-${u.startAt.getTime()}`,
        title: u.title,
        start: u.startAt.toISOString(),
        href: null,
        kind: "event" as const,
        upcoming: true,
        dkp: u.awardsDkp,
        test: u.testMode,
        repeats: true,
        typeName: types.find((t) => t.id === u.typeId)?.name ?? null,
        mobName: mobs.find((m) => m.id === u.mobId)?.name ?? null,
        description: u.description || null,
        imageUrl: u.imageId ? `/api/event-image/${u.imageId}` : null,
        cap: u.signupCap,
        levels: levelRangeLabel(u),
        editHref: canEditEvent(viewer.access, viewer.discordId, { createdBy: u.createdBy }) ? `/schedule/${u.fromEventId}` : undefined,
      })),
    // A Discord event the bot made for one of our events is the same event: show it once.
    ...discord.events.filter((d) => !ownDiscordIds.has(d.discordId)).map((d) => ({
      key: `d${d.id}`,
      title: d.name,
      start: d.start,
      end: d.end,
      allDay: !!d.end && new Date(d.end).getTime() - new Date(d.start).getTime() >= 23 * 3_600_000,
      href: d.url,
      kind: "discord" as const,
      description: d.description,
      location: d.location,
      imageUrl: d.imageUrl,
      interested: d.interested,
    })),
  ];

  return (
    <>
      {sp.deleted ? (
        <p className="msg ok">
          {sp.deleted === "series" ? "Weekly event deleted; it won't repeat." : sp.deleted === "week" ? "This week's event was cancelled; next week's is on the calendar." : "Event deleted."} The bot
          removes the Discord channel and Discord event within a minute.
        </p>
      ) : null}
      <div className="week-nav" style={{ marginBottom: 0 }}>
        <h1 style={{ margin: 0 }}>Schedule</h1>
        <span className="spacer" />
        {canCreate ? <Link href="/schedule/new" className="button">New event</Link> : null}
      </div>
      {featureEnabled(guild.settings, "timers", viewer.access) ? <TimersSection viewer={viewer} /> : null}
      <section id="calendar" className="schedule-section">
        <div className="week-nav">
          <h2 style={{ margin: 0 }}>Calendar</h2>
          <span className="spacer" />
          <Link href={`/schedule?week=${shift(week, -7)}#calendar`} className="button secondary">← Previous week</Link>
          <Link href="/schedule#calendar" className="button secondary">This week</Link>
          <Link href={`/schedule?week=${shift(week, 7)}#calendar`} className="button secondary">Next week →</Link>
        </div>
        <WeekCalendar weekOf={week} items={items} characters={characters.map((c) => ({ id: c.id, name: c.name, level: c.level, className: c.className }))} />
        {discord.error && (viewer.access.isGuildAdmin || viewer.access.isSuperAdmin) ? (
          <p className="msg error">Couldn&apos;t read this server&apos;s Discord Events: {discord.error}</p>
        ) : null}
        <p className="muted small">RSVP here (Next 7 days, an event&apos;s popup, or its page) or with the buttons in the event&apos;s Discord channel. Signups close when the event starts.</p>
      </section>
    </>
  );
}
