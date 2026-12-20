import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { canEditEvent, customRolesOf, eventView, formatDateTime, listCatalog, listClassGroups, listEventTypes, listMobs, signupLabel, signupsByRole, STATUS_LABEL, toZonedInputs } from "@tn/core";
import { members } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { EventForm } from "@/components/EventForm";
import { discordChannelUrl, discordServerInfo } from "@/lib/discord-server";
import { scoped } from "@/lib/site";
import { requireEventCreator } from "@/lib/viewer";
import { attendanceAction, eventOpAction, signupOfficerAction, updateEventAction } from "../actions";

function Op({ id, op, label, confirm, className = "secondary" }: { id: number; op: string; label: string; confirm?: string; className?: string }) {
  return (
    <ActionForm action={eventOpAction} confirm={confirm}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="op" value={op} />
      <Submit className={className}>{label}</Submit>
    </ActionForm>
  );
}

export default async function EventPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string }> }) {
  const viewer = await requireEventCreator();
  const { guild, access } = viewer;
  const { id } = await params;
  const sp = await searchParams;
  const view = await scoped((db) => eventView(db, Number(id)));
  if (!view) notFound();
  const ev = view.event;
  if (!canEditEvent(access, viewer.discordId, ev)) redirect("/schedule");
  const [types, mobs, groups, catalog, roster, discord] = await Promise.all([
    scoped((db) => listEventTypes(db, { includeInactive: true })),
    scoped((db) => listMobs(db, { includeInactive: true })),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    scoped((db) => db.select({ id: members.discordId, name: members.displayName }).from(members).where(eq(members.status, "active")).orderBy(asc(members.displayName))),
    discordServerInfo(guild),
  ]);
  const mob = ev.mobId ? mobs.find((m) => m.id === ev.mobId) : undefined;
  const by = signupsByRole(view);
  const local = toZonedInputs(ev.startAt, guild.timezone);
  const open = ev.status === "scheduled" || ev.status === "live" || ev.status === "closed";
  const isOfficer = access.isOfficer;
  const groupName = (gid: number | null) => view.groups.find((g) => g.id === gid)?.name ?? "No role";

  // Everyone who signed up or attended, for the attendance grid.
  const people = new Map<string, string>();
  for (const s of view.signups) if (s.status !== "declined") people.set(s.memberId, s.memberName);
  for (const t of view.ticks) for (const a of t.attendees) people.set(a.memberId, a.name);
  const peopleList = [...people.entries()].sort((a, b) => a[1].localeCompare(b[1]));

  return (
    <>
      <p className="small">
        <Link href="/schedule">← Events</Link>
      </p>
      <h1>
        {ev.title} <span className="badge">{STATUS_LABEL[ev.status]}</span>
        {ev.testMode ? <span className="badge">test</span> : null}
        {ev.seriesId && view.seriesActive ? <span className="badge">weekly</span> : null}
      </h1>
      {sp.created ? <p className="msg ok">Event created. The bot makes its Discord channel within a minute.</p> : null}
      <p>
        {formatDateTime(ev.startAt, guild.timezone)} ({guild.timezone})
        {mob ? (
          <>
            {" · Mob: "}
            {mob.wikiUrl ? (
              <a href={mob.wikiUrl} target="_blank" rel="noopener noreferrer">
                {mob.name}
              </a>
            ) : (
              mob.name
            )}
          </>
        ) : null}
        {ev.channelId ? (
          <>
            {" · "}
            <a href={discordChannelUrl(guild, ev.channelId)} target="_blank" rel="noreferrer">
              Open in Discord
            </a>
          </>
        ) : open ? (
          <span className="muted"> · Discord channel not created yet</span>
        ) : null}
      </p>

      {open ? (
        <div className="row" style={{ marginBottom: "1rem" }}>
          {ev.seriesId && view.seriesActive ? <Op id={ev.id} op="stop-repeat" label="Stop repeating" confirm="Stop creating this event every week? Weeks already created stay." /> : null}
        </div>
      ) : null}

      <h2>Signups</h2>
      <div className="panel">
        <p className="small muted">
          {by.going.length} going{ev.signupCap ? ` of ${ev.signupCap}` : ""}{ev.minLevel ? ` (level ${ev.minLevel}+)` : ""} · {by.tentative.length} tentative · {by.declined.length} can&apos;t make it
          {by.waitlist.length ? ` · ${by.waitlist.length} waiting` : ""}
        </p>
        <table>
          <thead>
            <tr>
              <th>Member</th>
              <th>Character</th>
              <th>Status</th>
              <th>Role</th>
              {isOfficer && open ? <th></th> : null}
            </tr>
          </thead>
          <tbody>
            {view.signups.map((s) => (
              <tr key={s.id}>
                <td>{s.memberName}</td>
                <td>{s.characterName ? signupLabel(s) : "—"}</td>
                <td>
                  {s.status === "going" ? (s.waitlisted ? "Waitlist" : "Going") : s.status === "tentative" ? "Tentative" : "Can't make it"}
                  {s.forced ? <span className="badge">placed</span> : null}
                </td>
                <td>
                  {isOfficer && open && s.status !== "declined" ? (
                    <ActionForm action={signupOfficerAction}>
                      <input type="hidden" name="signupId" value={s.id} />
                      <div className="row nowrap">
                        <select name="groupId" defaultValue={s.groupId ?? ""} aria-label="Role">
                          <option value="">No role</option>
                          {view.groups.filter((g) => g.active).map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                            </option>
                          ))}
                        </select>
                        <Submit className="secondary small">Move</Submit>
                      </div>
                    </ActionForm>
                  ) : (
                    groupName(s.groupId)
                  )}
                </td>
                {isOfficer && open ? (
                  <td className="nowrap">
                    <div className="row nowrap">
                      {s.status === "going" ? (
                        <ActionForm action={signupOfficerAction}>
                          <input type="hidden" name="signupId" value={s.id} />
                          <input type="hidden" name="op" value={s.forced ? "unplace" : "place"} />
                          <Submit className="secondary small">{s.forced ? "Unplace" : "Place"}</Submit>
                        </ActionForm>
                      ) : null}
                      <ActionForm action={signupOfficerAction} confirm={`Remove ${s.memberName}'s signup?`}>
                        <input type="hidden" name="signupId" value={s.id} />
                        <input type="hidden" name="op" value="remove" />
                        <Submit className="secondary small">Remove</Submit>
                      </ActionForm>
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
            {!view.signups.length ? (
              <tr>
                <td colSpan={5} className="muted">No signups yet.</td>
              </tr>
            ) : null}
          </tbody>
        </table>
        {isOfficer ? <p className="muted small">Place gives someone a spot even past a full role or the cap.</p> : null}
      </div>

      <h2>Items</h2>
      <div className="panel">
        {view.loot.length ? (
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Won by</th>
                <th>Recorded</th>
              </tr>
            </thead>
            <tbody>
              {view.loot.map((l) => (
                <tr key={l.id}>
                  <td>
                    {l.url ? (
                      <a href={l.url} target="_blank" rel="noreferrer">
                        {l.name}
                      </a>
                    ) : (
                      l.name
                    )}
                  </td>
                  <td>{l.characterName ?? "—"}</td>
                  <td className="muted small">{formatDateTime(l.createdAt, guild.timezone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="muted">No items recorded.</p>
        )}
        <p className="muted small">
          {ev.status === "closed" || ev.status === "archived"
            ? "The event is closed, so its items are locked."
            : "Officers and the event's creator record items in the event's Discord channel with /event item add while it's active."}
        </p>
      </div>

      <h2>Attendance</h2>
      <div className="panel">
        {!view.ticks.length ? (
          <p className="muted">Attendance is taken from voice when the event starts, then every hour.</p>
        ) : (
          <>
            <table>
              <thead>
                <tr>
                  <th>Member</th>
                  {view.ticks.map((t) => (
                    <th key={t.id}>
                      {t.label} <span className="muted small">({t.attendees.length})</span>
                    </th>
                  ))}
                  {isOfficer && open ? <th></th> : null}
                </tr>
              </thead>
              <tbody>
                {peopleList.map(([memberId, name]) => (
                  <tr key={memberId}>
                    <td>{name}</td>
                    {isOfficer && open ? (
                      <td colSpan={view.ticks.length + 1}>
                        <ActionForm action={attendanceAction}>
                          <input type="hidden" name="eventId" value={ev.id} />
                          <input type="hidden" name="memberId" value={memberId} />
                          <div className="row nowrap">
                            {view.ticks.map((t) => (
                              <label key={t.id} className="check" title={t.label}>
                                <input type="checkbox" name="tick" value={t.id} defaultChecked={t.attendees.some((a) => a.memberId === memberId)} /> {t.label}
                              </label>
                            ))}
                            <Submit className="secondary small">Save</Submit>
                          </div>
                        </ActionForm>
                      </td>
                    ) : (
                      view.ticks.map((t) => <td key={t.id}>{t.attendees.some((a) => a.memberId === memberId) ? "✓" : ""}</td>)
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {isOfficer && open ? (
              <ActionForm action={attendanceAction}>
                <input type="hidden" name="eventId" value={ev.id} />
                <div className="row" style={{ marginTop: "0.75rem" }}>
                  <label>
                    Add someone
                    <select name="memberId" required defaultValue="">
                      <option value="" disabled>
                        Pick a member
                      </option>
                      {roster.filter((r) => !people.has(r.id)).map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  {view.ticks.map((t) => (
                    <label key={t.id} className="check">
                      <input type="checkbox" name="tick" value={t.id} /> {t.label}
                    </label>
                  ))}
                  <Submit className="secondary">Add</Submit>
                </div>
              </ActionForm>
            ) : null}
          </>
        )}
      </div>

      {open ? (
        <>
          <h2>Edit event</h2>
          <EventForm
            action={updateEventAction}
            mode="edit"
            inSeries={!!ev.seriesId && view.seriesActive}
            started={ev.status !== "scheduled"}
            timezone={guild.timezone}
            types={types}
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
              date: local.date,
              time: local.time,
              voiceChannelId: ev.voiceChannelId,
              roleSlots: view.slots,
              signupCap: ev.signupCap,
              minLevel: ev.minLevel,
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
      ) : null}
    </>
  );
}
