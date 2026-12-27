import { and, eq, inArray } from "drizzle-orm";
import { boardIncludesTests, dkpVisible, formatLimit, hourlyRoleTerms, instructionsFor, listHourlyRoleMobValues, listHourlyRoles, loadTimerBoard, roleIcon, roleTakesMob, splitHolders, TIMER_EVENT_DAYS, type HourlyRole, type HourlyRoleMobValue } from "@tn/core";
import { eventSignups } from "@tn/db";
import { TimersBoard, type BoardEventView, type RoleStartView, type Rsvp, type TimerView } from "@/components/TimersBoard";
import { GuideText } from "@/app/dkp/GuideText";
import { setTodAction, startRoleAction, stopRoleAction } from "@/app/timers/actions";
import { scoped } from "@/lib/site";
import type { Viewer } from "@/lib/viewer";

/** What a role's Start popup says about how it ends. */
function endsText(role: HourlyRole, maxMinutes: number | null, onMob: boolean) {
  const ways = [
    role.windowOnly ? "when the mob pops or a time of death is recorded" : null,
    onMob ? "when a raid for the mob starts" : null,
    maxMinutes !== null ? `after ${formatLimit(maxMinutes)}` : null,
    "if officers switch the role off",
  ].filter(Boolean);
  return `It ends on its own ${ways.join(", ")}, and the bot DMs you. Stop it any time with Stop ${role.name} or /role stop.`;
}

/** Mob timers and the next 7 days of events, shown at the top of the Schedule tab. */
export async function TimersSection({ viewer }: { viewer: Viewer }) {
  const [board, roles, roleValues] = await scoped(async (db) => [await loadTimerBoard(db, { includeTests: boardIncludesTests(viewer.access) }), await listHourlyRoles(db, { enabledOnly: true }), await listHourlyRoleMobValues(db)] as const);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const showPay = dkpVisible(viewer.guild, viewer.access);
  const { onMob, other } = splitHolders(board);
  const own = (r: HourlyRole, mobId: number): HourlyRoleMobValue | undefined => roleValues.find((v) => v.roleId === r.id && v.mobId === mobId);
  /** A role's Start button and popup, for one mob or (mob null) for the role alone. */
  const startView = (r: HourlyRole, mob: { id: number; name: string } | null): RoleStartView => {
    const mine = mob ? own(r, mob.id) : undefined;
    const terms = hourlyRoleTerms(r, mine);
    const text = instructionsFor(r, mine, mob?.name ?? null);
    return {
      roleId: r.id,
      name: r.name,
      icon: roleIcon(r),
      instructions: text ? <GuideText text={text} /> : null,
      pay: showPay && terms.perHour > 0 ? `Pays ${terms.perHour} DKP per hour, by the minute, rounded down.` : null,
      ends: endsText(r, terms.maxMinutes, !!mob),
    };
  };
  const people = (hs: typeof board.holders) => hs.map((x) => ({ name: x.name, since: x.since.toISOString(), mob: x.mobName }));
  const groups = (hs: typeof board.holders) => [...new Set(hs.map((h) => h.roleName))].sort().map((role) => ({ role, icon: hs.find((h) => h.roleName === role)!.roleIcon, people: people(hs.filter((h) => h.roleName === role)) }));
  const timers: TimerView[] = board.timers.map((t) => ({
    id: t.mob.id,
    name: t.mob.name,
    status: t.status,
    windowed: t.windowed,
    at: iso(t.at),
    closesAt: iso(t.closesAt),
    upAt: iso(t.mob.upAt),
    lastDeathAt: iso(t.mob.lastDeathAt),
    holders: groups(onMob.filter((x) => x.mobId === t.mob.id)),
    // Roles that can be started on this mob right now: a spawn window role only while its window is open.
    roles: roles.filter((r) => roleTakesMob(r) && !own(r, t.mob.id)?.disabled && (!r.windowOnly || (t.windowed && t.status === "in_window"))).map((r) => startView(r, t.mob)),
  }));
  // Roles that don't need a mob are started from their own list under the timers.
  const freeRoles = roles.filter((r) => !r.requiresMob).map((r) => ({ ...startView(r, null), people: people(other.filter((h) => h.roleId === r.id)) }));
  const strays = groups(other.filter((h) => !freeRoles.some((r) => r.roleId === h.roleId)));
  const mineNow = board.holders.find((x) => x.memberId === viewer.discordId);
  // The viewer's own signup on each listed event, shown as a note beside it.
  const ids = board.events.map((e) => e.id);
  const signups = ids.length
    ? await scoped((db) =>
        db
          .select({ eventId: eventSignups.eventId, status: eventSignups.status, waitlisted: eventSignups.waitlisted })
          .from(eventSignups)
          .where(and(eq(eventSignups.memberId, viewer.discordId), inArray(eventSignups.eventId, ids))),
      )
    : [];
  const rsvpOf = (id: number): Rsvp | null => {
    const s = signups.find((x) => x.eventId === id);
    if (!s) return null;
    return s.status === "going" && s.waitlisted ? "waitlist" : s.status;
  };
  const events: BoardEventView[] = board.events.map((e) => ({
    id: e.id,
    title: e.title,
    startAt: e.startAt.toISOString(),
    live: e.status === "live",
    typeName: e.typeName,
    testMode: e.testMode,
    rsvp: rsvpOf(e.id),
  }));
  return (
    <section id="timers" className="schedule-section">
      <h2>Timers</h2>
      <p className="muted">
        World mob timers and the next {TIMER_EVENT_DAYS} days of events, in your own time zone. The same board is kept in the Discord timers channel and
        updated every minute. Use Edit timer to set a mob&apos;s last time of death. Sign in to an hourly role with its Start button here or{" "}
        <code>/role start</code>, and out with Stop or <code>/role stop</code>.
      </p>
      <TimersBoard timers={timers} events={events} now={board.now.toISOString()} setTod={setTodAction} freeRoles={freeRoles} strays={strays} mine={mineNow ? { roleId: mineNow.roleId, roleName: mineNow.roleName, mobId: mineNow.mobId } : null} startRole={startRoleAction} stopRole={stopRoleAction} />
    </section>
  );
}
