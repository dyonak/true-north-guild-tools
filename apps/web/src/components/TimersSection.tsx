import { boardIncludesTests, dkpVisible, earthquakeFix, EARTHQUAKE_FIX_DAYS, formatLimit, hourlyRoleTerms, instructionsFor, listHourlyRoleMobValues, listHourlyRoles, loadTimerBoard, memberSignups, roleIcon, signupCharacters, signupsOpen, roleTakesMob, splitHolders, TIMER_EVENT_DAYS, type HourlyRole, type HourlyRoleMobValue } from "@tn/core";
import { TimersBoard, type BoardEventView, type RoleStartView, type TimerView } from "@/components/TimersBoard";
import { GuideText } from "@/app/dkp/GuideText";
import { endEarthquakeAction, quakeFixAction, setTodAction, startRoleAction, stopRoleAction } from "@/app/timers/actions";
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
  const officer = boardIncludesTests(viewer.access);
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
    quake: t.quake,
    popped: t.mob.isUp,
    // The earthquake kill shows for as long as officers can still switch it.
    quakeKilledAt: t.mob.quakeAt && board.now.getTime() - t.mob.quakeAt.getTime() < EARTHQUAKE_FIX_DAYS * 86_400_000 ? iso(t.mob.quakeKilledAt ?? null) : null,
    fix: officer ? earthquakeFix({ quakeUp: !!t.mob.quakeUp, isUp: t.mob.isUp, quakeAt: t.mob.quakeAt ?? null, quakeKilledAt: t.mob.quakeKilledAt ?? null, lastDeathAt: t.mob.lastDeathAt }, board.now) : null,
    holders: groups(onMob.filter((x) => x.mobId === t.mob.id)),
    // Roles that can be started on this mob right now: a spawn window role only while its window is open.
    roles: roles.filter((r) => roleTakesMob(r) && !own(r, t.mob.id)?.disabled && (!r.windowOnly || (t.windowed && t.status === "in_window"))).map((r) => startView(r, t.mob)),
  }));
  // Like the Discord board: roles in use that aren't under a mob's timer are listed by role under the timers.
  // Roles nobody holds aren't listed; signing in to those is /role start (Dustin, 2026-12-28).
  const active = groups(other);
  const mineNow = board.holders.find((x) => x.memberId === viewer.discordId);
  // The viewer's own signup on each listed event, and the characters they can sign up with.
  const [signups, characters] = await scoped(async (db) => [await memberSignups(db, viewer.discordId, board.events.map((e) => e.id)), await signupCharacters(db, viewer.discordId)] as const);
  const events: BoardEventView[] = board.events.map((e) => ({
    id: e.id,
    title: e.title,
    startAt: e.startAt.toISOString(),
    live: e.status === "live",
    typeName: e.typeName,
    testMode: e.testMode,
    rsvp: { eventId: e.id, open: signupsOpen({ status: e.status, startAt: e.startAt }, board.now), mine: signups.find((x) => x.eventId === e.id) ?? null },
  }));
  return (
    <section id="timers" className="schedule-section">
      <h2>Timers</h2>
      <p className="muted">
        World mob timers and the next {TIMER_EVENT_DAYS} days of events, in your own time zone. The same board is kept in the Discord timers channel and
        updated every minute. Use Edit timer to set a mob&apos;s last time of death. Sign in to an hourly role with <code>/role start</code> (or a mob&apos;s Start button here), and out with Stop or{" "}
        <code>/role stop</code>.
      </p>
      <TimersBoard timers={timers} events={events} characters={characters.map((c) => ({ id: c.id, name: c.name, level: c.level, className: c.className }))} now={board.now.toISOString()} setTod={setTodAction} active={active} mine={mineNow ? { roleId: mineNow.roleId, roleName: mineNow.roleName, mobId: mineNow.mobId } : null} startRole={startRoleAction} stopRole={stopRoleAction} quakeFix={quakeFixAction} endQuake={endEarthquakeAction} canEndQuake={officer} />
    </section>
  );
}
