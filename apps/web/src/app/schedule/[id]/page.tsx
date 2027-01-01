import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { ALL_CHECKS, bonusChecks, bonusText, canSetBonus, channelName, MAX_JUSTIFICATION, canAddLoot, dkpVisible, canEditEvent, canSetOutcome, eventDkp, eventKills, customRolesOf, eventView, formatDateTime, levelRangeLabel, listCatalog, listClassGroups, listMobs, signupCharacters, signupsOpen, STATUS_LABEL, type EventRow, type EventView } from "@tn/core";
import { members } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { EventForm } from "@/components/EventForm";
import { EventRsvp } from "@/components/EventRsvp";
import { TrashIcon } from "@/components/icons";
import { LiveRefresh } from "@/components/LiveRefresh";
import { LocalTime } from "@/components/LocalTime";
import { PeoplePicker } from "@/components/PeoplePicker";
import { discordChannelUrl, discordServerInfo } from "@/lib/discord-server";
import { EventAttendance } from "../EventAttendance";
import { EventItems } from "../EventItems";
import { eventFormChoices } from "@/lib/event-choices";
import { scoped } from "@/lib/site";
import { requireEvents, type Viewer } from "@/lib/viewer";
import { adjustAction, bonusAction, eventOpAction, killAction, reverseManualAction, updateEventAction } from "../actions";

function Op({ id, op, label, confirm, className = "secondary" }: { id: number; op: string; label: string; confirm?: string; className?: string }) {
  return (
    <ActionForm action={eventOpAction} confirm={confirm}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      <Submit className={className}>{label}</Submit>
    </ActionForm>
  );
}

/** A single award raid's one award: Kill or No Kill, switchable until the event is archived. */
function Outcome({ ev }: { ev: EventRow }) {
  const open = ev.status === "live" || ev.status === "closed";
  const marked = ev.outcome === "kill" ? "Kill" : ev.outcome === "no_kill" ? "No Kill" : null;
  return (
    <>
      <h2>Kill or No Kill</h2>
      <div className="panel">
        <p>
          {marked ? (
            <>
              Marked <strong>{marked}</strong>.
            </>
          ) : ev.status === "live" ? (
            "Not marked yet. If nobody marks it, it becomes a No Kill when the raid closes."
          ) : (
            <>
              Nobody marked it, so it closed as a <strong>No Kill</strong>.
            </>
          )}
        </p>
        {open ? (
          <div className="row">
            {(["kill", "no_kill"] as const).map((o) => (
              <ActionForm key={o} action={killAction}>
                <input type="hidden" name="op" value="outcome" />
                <input type="hidden" name="eventId" value={ev.id} />
                <input type="hidden" name="outcome" value={o} />
                <Submit className={ev.outcome === o ? "small" : "secondary small"}>{o === "kill" ? "Kill" : "No Kill"}</Submit>
              </ActionForm>
            ))}
          </div>
        ) : null}
        <p className="muted small">
          Everyone on the attendance gets that one award. Pressed the wrong one? Press the other until the event is archived. The first press ends the
          raid and reads voice once more. In Discord: the Kill and No Kill buttons, or /event kill and /event nokill. Items never decide it.
        </p>
      </div>
    </>
  );
}

/** Kills recorded at an event, for the people who can record them. Shown only where a kill pays. */
async function Kills({ view, viewer }: { view: EventView; viewer: Viewer }) {
  const ev = view.event;
  if (ev.singleAward) return <Outcome ev={ev} />;
  const { pays, mobs } = await scoped((db) => eventKills(db, ev));
  if (!pays) return null;
  const officer = viewer.access.isOfficer;
  const kills = view.ticks.filter((t) => t.kind === "kill");
  const open = ev.status === "live" || ev.status === "closed";
  return (
    <>
      <h2>Kills</h2>
      <div className="panel">
        {kills.length ? (
          <table>
            <tbody>
              {kills.map((k) => (
                <tr key={k.id}>
                  <td>{k.label}</td>
                  <td className="muted small">{formatDateTime(k.takenAt, viewer.guild.timezone)}</td>
                  <td className="small">{k.voicePending ? "Reading voice…" : `${k.attendees.length} credited`}</td>
                  <td>
                    {open ? (
                      <ActionForm action={killAction} confirm={`Remove ${k.label}? Anything it paid is taken back.`}>
                        <input type="hidden" name="op" value="remove" />
                        <input type="hidden" name="tickId" value={k.id} />
                        <Submit className="secondary small">Remove</Submit>
                      </ActionForm>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No kills recorded.</p>
        )}
        {ev.status === "live" ? (
          <ActionForm action={killAction}>
            <input type="hidden" name="op" value="add" />
            <input type="hidden" name="eventId" value={ev.id} />
            <div className="row" style={{ marginTop: "0.75rem" }}>
              <label>
                Mob
                <select name="mob" defaultValue="">
                  <option value="">{view.mobName ?? "No mob"}</option>
                  {mobs
                    .filter((m) => m.id !== ev.mobId)
                    .map((m) => (
                      <option key={m.id} value={m.name}>
                        {m.name}
                      </option>
                    ))}
                </select>
              </label>
              <Submit className="secondary">Record a kill</Submit>
            </div>
          </ActionForm>
        ) : null}
        {ev.status === "live" && officer ? (
          <ActionForm action={killAction}>
            <input type="hidden" name="op" value="nokill" />
            <input type="hidden" name="eventId" value={ev.id} />
            <Submit className="secondary">Record a no kill</Submit>
          </ActionForm>
        ) : null}
        <p className="muted small">
          A kill or a no kill (a failed attempt) notes who is in voice when it&apos;s recorded, and a raid can have several of each. In Discord: the Add
          Kill and Add No-Kill buttons, or /event kill and /event nokill in the event&apos;s thread. /tod and items don&apos;t record either. A no kill
          is removed by deleting its checkpoint under Attendance.
        </p>
      </div>
    </>
  );
}

/** Officers: a bonus for the whole raid (/event bonus), or an adjustment for chosen people (/dkp adjust). */
async function Bonus({ event: ev, people, viewer }: { event: EventRow; people: { id: string; name: string; attended: boolean }[]; viewer: Viewer }) {
  const [checks, { manual }] = await scoped((db) => Promise.all([bonusChecks(db, ev), eventDkp(db, ev)]));
  const allBonus = ev.bonuses[ALL_CHECKS];
  const set = [...(allBonus ? [{ key: ALL_CHECKS, label: "All checks", bonus: allBonus }] : []), ...checks.flatMap((c) => (c.bonus ? [{ key: c.key, label: c.label, bonus: c.bonus }] : []))];
  const started = ev.status !== "scheduled";
  const open = ev.status !== "archived";
  const given = manual.filter((m) => !m.reversed);
  // An award made from this page carries the channel name ahead of what was typed.
  const prefix = `${channelName(ev, viewer.guild.timezone)}: `;
  return (
    <>
      <h2>Bonus</h2>
      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Award the raid</h3>
        {open ? (
          <ActionForm action={bonusAction}>
            <input type="hidden" name="eventId" value={ev.id} />
            <div className="row">
              <label>
                Bonus on
                <select name="check" defaultValue={ALL_CHECKS}>
                  <option value={ALL_CHECKS}>{ev.singleAward ? "The raid's award" : "All checks (including later ones)"}</option>
                  {checks.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label} · {c.people === null ? "upcoming" : `${c.people} ${c.people === 1 ? "person" : "people"}`}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Type
                <select name="kind" defaultValue="flat">
                  <option value="flat">{ev.singleAward ? "Flat (added once to the award)" : "Flat (added at each check)"}</option>
                  <option value="multiplier">Multiplier</option>
                </select>
              </label>
              <label>
                Amount
                <input name="value" type="number" step="any" min={0} required className="num-input" />
              </label>
              <label style={{ flex: 1, minWidth: "14rem" }}>
                Justification
                <input name="why" required maxLength={MAX_JUSTIFICATION} placeholder="Why this bonus is being given" />
              </label>
              <Submit className="secondary">Add bonus</Submit>
            </div>
            <p className="muted small">
              {ev.singleAward ? "Applies to the Kill or No Kill award, whichever the raid ends with." : "A check's own bonus replaces the one on all checks."} In Discord: /event bonus in the event&apos;s thread.
            </p>
          </ActionForm>
        ) : (
          <p className="muted small">The event is archived, so its bonuses are final.</p>
        )}
        {set.length ? (
          <ul className="bonus-list">
            {set.map((b) => (
              <li key={b.key}>
                <span>
                  <strong>{bonusText(b.bonus)}</strong> on {b.label}
                </span>
                <span>{b.bonus.byName ? `Added by ${b.bonus.byName}` : <span className="muted">Added before details were kept</span>}</span>
                <span className="muted">{b.bonus.at ? <LocalTime iso={b.bonus.at} short /> : null}</span>
                <span className="why">{b.bonus.why ?? <span className="muted">No justification</span>}</span>
                {open ? (
                  <ActionForm action={bonusAction} confirm={`Remove the ${bonusText(b.bonus)} bonus on ${b.label}?`}>
                    <input type="hidden" name="eventId" value={ev.id} />
                    <input type="hidden" name="check" value={b.key} />
                    <input type="hidden" name="kind" value="remove" />
                    <button type="submit" className="icon-button trash" aria-label={`Remove the bonus on ${b.label}`} title="Remove this bonus">
                      <TrashIcon />
                    </button>
                  </ActionForm>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {started ? (
        <div className="panel">
          <h3 style={{ marginTop: 0 }}>Award individuals</h3>
          <ActionForm action={adjustAction} keepValues>
            <input type="hidden" name="eventId" value={ev.id} />
            <PeoplePicker people={people} />
            <div className="row">
              <label>
                Amount for each
                <input name="amount" type="number" step={1} min={-100000} max={100000} required className="num-input" />
              </label>
              <label style={{ flex: 1, minWidth: "14rem" }}>
                Justification
                <input name="why" required maxLength={MAX_JUSTIFICATION} placeholder="Why this award is being given" />
              </label>
              <Submit className="secondary">Adjust DKP</Submit>
            </div>
            <p className="muted small">
              Runs /dkp adjust for each person. Their history shows this event&apos;s channel name with the justification. It counts right away, not when the event is archived. Use a minus to take DKP away.
            </p>
          </ActionForm>
          {given.length ? (
            <ul className="bonus-list">
              {given.map((m) => (
                <li key={m.id}>
                  <span>
                    <strong>{m.amount > 0 ? `+${m.amount}` : m.amount}</strong> to {m.characterName ?? m.memberName}
                  </span>
                  <span>{m.byName ? `Added by ${m.byName}` : null}</span>
                  <span className="muted">
                    <LocalTime iso={m.createdAt.toISOString()} short />
                  </span>
                  <span className="why">{m.note ? (m.note.startsWith(prefix) ? m.note.slice(prefix.length) : m.note) : <span className="muted">{m.label ?? "No justification"}</span>}</span>
                  <ActionForm action={reverseManualAction} confirm={`Remove this award? ${m.characterName ?? m.memberName} ${m.amount > 0 ? "loses" : "gets back"} ${Math.abs(m.amount)} DKP.`}>
                    <input type="hidden" name="ledgerId" value={m.id} />
                    <button type="submit" className="icon-button trash" aria-label={`Remove the award to ${m.characterName ?? m.memberName}`} title="Remove this award">
                      <TrashIcon />
                    </button>
                  </ActionForm>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** The event's settings, roles and cap, and deleting it. */
async function EditEvent({ view, viewer }: { view: EventView; viewer: Viewer }) {
  const { guild } = viewer;
  const ev = view.event;
  const [choices, mobs, groups, catalog, discord] = await Promise.all([
    eventFormChoices(viewer, ev),
    scoped((db) => listMobs(db, { includeInactive: true })),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    discordServerInfo(guild),
  ]);
  return (
    <>
      <h2>Edit event</h2>
      {ev.seriesId && view.seriesActive ? (
        <div className="row" style={{ marginBottom: "1rem" }}>
          <Op id={ev.id} op="stop-repeat" label="Stop repeating" confirm="Stop creating this event every week? Weeks already created stay." />
        </div>
      ) : null}
      <EventForm
        action={updateEventAction}
        mode="edit"
        inSeries={!!ev.seriesId && view.seriesActive}
        started={ev.status !== "scheduled"}
        {...choices}
        mobs={mobs.filter((m) => m.kind === "raid" && (m.active || m.id === ev.mobId))}
        groups={groups}
        classList={catalog.classes}
        defaultReminder={guild.settings.events.reminderMinutes}
        voiceChannels={discord ? discord.channels.filter((c) => c.type === 2 || c.type === 13) : null}
        values={{
          id: ev.id,
          typeId: ev.templateId,
          mobId: ev.mobId,
          title: ev.title,
          description: ev.description ?? "",
          startAt: ev.startAt.toISOString(),
          voiceChannelId: ev.voiceChannelId,
          roleSlots: view.slots,
          signupCap: ev.signupCap,
          minLevel: ev.minLevel,
          maxLevel: ev.maxLevel,
          reminderMinutes: ev.reminderMinutes,
          customRoles: customRolesOf(ev, view.groups),
          groupOverrides: ev.groupOverrides as Record<string, number>,
          imageId: ev.imageId,
        }}
      />
      {ev.seriesId && view.seriesActive ? (
        <div className="panel danger-zone">
          <h3>Cancel or delete this weekly event</h3>
          <p className="danger-warning">
            ⚠️ Both remove <strong>all details for the events they delete</strong>, including every signup, all attendance, and any items recorded
            for them. Their Discord channels, discussion threads and Discord events are deleted too. <strong>This can&apos;t be undone.</strong>
          </p>
          <p className="small">
            <strong>Cancel this occurrence</strong> deletes only this week; the event keeps repeating. <strong>Delete series</strong> deletes this
            week and every later week already created, and stops it repeating. Earlier weeks stay.
          </p>
          <div className="row">
            <Op
              id={ev.id}
              op="delete"
              label="Cancel this occurrence"
              className="danger"
              confirm={`Cancel this week's ${ev.title}?\n\nThis removes ALL details for this week's event, including every signup, all attendance, and any items recorded for it, plus its Discord channel, discussion thread and Discord event. Next week's event still happens.\n\nThis can't be undone.`}
            />
            <Op
              id={ev.id}
              op="delete-series"
              label="Delete series"
              className="danger"
              confirm={`Delete the whole weekly ${ev.title}?\n\nIt stops repeating, and this week and every later week already created are deleted with ALL their details, including every signup, all attendance, and any items recorded for them, plus their Discord channels, discussion threads and Discord events.\n\nThis can't be undone.`}
            />
          </div>
        </div>
      ) : (
        <div className="panel danger-zone">
          <h3>Delete event</h3>
          <p className="danger-warning">
            ⚠️ Deleting removes <strong>all details for this event</strong>, including every signup, all attendance, and any items recorded for it.
            Its Discord channel, discussion thread and Discord event are deleted too. <strong>This can&apos;t be undone.</strong>
          </p>
          <Op
            id={ev.id}
            op="delete"
            label="Delete event"
            className="danger"
            confirm={`Delete ${ev.title}?\n\nThis removes ALL details for this event, including every signup, all attendance, and any items recorded for it, plus its Discord channel, discussion thread and Discord event.\n\nThis can't be undone.`}
          />
        </div>
      )}
    </>
  );
}

export default async function EventPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; overlapped?: string }> }) {
  const viewer = await requireEvents();
  const { guild, access } = viewer;
  const { id } = await params;
  const sp = await searchParams;
  const view = await scoped((db) => eventView(db, Number(id)));
  if (!view) notFound();
  const ev = view.event;
  // Everyone sees the same page; people who can edit the event get the tools for it too.
  const canEdit = canEditEvent(access, viewer.discordId, ev);
  // An event that doesn't award DKP is a signup list: no attendance, items, kills or bonuses.
  const dkp = ev.awardsDkp;
  const canView = dkp ? canAddLoot(access, viewer.discordId, ev) : access.isGuildMember && !ev.testMode;
  if (!canEdit && (!canView || ev.status === "cancelled")) redirect("/schedule");
  const roster = canEdit
    ? await scoped((db) => db.select({ id: members.discordId, name: members.displayName }).from(members).where(eq(members.status, "active")).orderBy(asc(members.displayName)))
    : [];
  const attended = new Map(view.ticks.flatMap((t) => t.attendees.map((a) => [a.memberId, a.name] as const)));
  const people = [
    ...[...attended].map(([mid, name]) => ({ id: mid, name, attended: true })).sort((a, b) => a.name.localeCompare(b.name)),
    ...roster.filter((r) => !attended.has(r.id)).map((r) => ({ ...r, attended: false })),
  ];
  const mySignup = view.signups.find((s) => s.memberId === viewer.discordId);
  const rsvp = { eventId: ev.id, open: signupsOpen(ev), mine: mySignup ? { status: mySignup.status, waitlisted: mySignup.waitlisted, characterName: mySignup.characterName } : null };
  const characters = rsvp.open ? (await scoped((db) => signupCharacters(db, viewer.discordId))).map((c) => ({ id: c.id, name: c.name, level: c.level, className: c.className })) : [];
  const open = ev.status === "scheduled" || ev.status === "live" || ev.status === "closed";
  const facts = [view.typeName, dkp ? null : "No DKP", view.mobName ? `Mob: ${view.mobName}` : null, ev.maxLevel !== null ? `Level range: ${levelRangeLabel(ev)}` : ev.minLevel ? `Minimum level: ${ev.minLevel}` : null].filter(Boolean);

  return (
    <>
      <p className="small">
        <Link href="/schedule">← Schedule</Link>
      </p>
      <div className="event-head">
        <h1>
          {ev.title} <span className="badge">{STATUS_LABEL[ev.status]}</span>
          {ev.status === "live" && (ev.endedAt || ev.checksPausedAt) ? <span className="badge">{ev.endedAt ? "raid ended" : "paused"}</span> : null}
          {ev.testMode ? <span className="badge">test</span> : null}
          {ev.seriesId && view.seriesActive ? <span className="badge">weekly</span> : null}
        </h1>
        {ev.status !== "cancelled" && access.isGuildMember ? <EventRsvp rsvp={rsvp} characters={characters} className="event-head-rsvp" /> : null}
      </div>
      {sp.created ? <p className="msg ok">Event created. The bot makes its Discord channel within a minute.</p> : null}
      {sp.created && Number(sp.overlapped) > 0 ? (
        <p className="msg warn">
          ⚠️ This raid overlaps {Number(sp.overlapped) === 1 ? "an event that doesn't award DKP" : `${Number(sp.overlapped)} events that don't award DKP`}. The bot tells{" "}
          {Number(sp.overlapped) === 1 ? "its creator in its channel" : "their creators in their channels"}.
        </p>
      ) : null}
      {ev.raidConflict && canEdit ? (
        <p className="msg warn">
          ⚠️ A DKP raid, {ev.raidConflict.title}, was scheduled for <LocalTime iso={ev.raidConflict.startAt} short />, which overlaps this event. Please move or delete it.
        </p>
      ) : null}
      {ev.beforeDkpStart && dkpVisible(guild, access) ? <p className="msg warn">This event started before DKP did, so it pays no DKP.</p> : null}
      <p>
        <LocalTime iso={ev.startAt.toISOString()} />
        {ev.channelId ? (
          <>
            {" · "}
            <a href={discordChannelUrl(guild, ev.channelId)} target="_blank" rel="noreferrer">
              Open in Discord
            </a>
          </>
        ) : canEdit && open ? (
          <span className="muted"> · Discord channel not created yet</span>
        ) : null}
        {open ? (
          <>
            {" · "}
            <LiveRefresh seconds={30} title="This page updates every 30 seconds" />
          </>
        ) : null}
      </p>
      {facts.length ? <p>{facts.join(" · ")}</p> : null}
      {ev.description ? <p className="event-description">{ev.description}</p> : null}

      <EventAttendance view={view} viewer={viewer} roster={roster} />
      {dkp ? <EventItems event={ev} loot={view.loot} viewer={viewer} /> : null}
      {dkp && (canEdit || (ev.singleAward && canSetOutcome(access, viewer.discordId, ev))) && ev.status !== "scheduled" ? <Kills view={view} viewer={viewer} /> : null}
      {dkp && canSetBonus(guild, access) && ev.status !== "cancelled" ? <Bonus event={ev} people={people} viewer={viewer} /> : null}
      {canEdit && open ? <EditEvent view={view} viewer={viewer} /> : null}
    </>
  );
}
