import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { ALL_CHECKS, bonusChecks, bonusText, canSetBonus, canAddLoot, canEditEvent, dkpVisible, eventDkp, listPayoutTypes, TRIGGER_LABEL, amountFor, customRolesOf, eventView, formatDateTime, listCatalog, listClassGroups, listEventTypes, listMobs, signupLabel, signupsByRole, STATUS_LABEL } from "@tn/core";
import { members } from "@tn/db";
import { ActionForm, Submit } from "@/components/ActionForm";
import { EventForm } from "@/components/EventForm";
import { LocalTime } from "@/components/LocalTime";
import { discordChannelUrl, discordServerInfo } from "@/lib/discord-server";
import { LiveRefresh } from "@/components/LiveRefresh";
import { EventItems } from "../EventItems";
import { CheckpointGrid, MemberAttendance } from "../MemberAttendance";
import { scoped } from "@/lib/site";
import { requireEvents } from "@/lib/viewer";
import { attendanceAction, bonusAction, eventOpAction, killAction, manualAwardAction, reverseManualAction, signupOfficerAction, updateEventAction } from "../actions";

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
  const viewer = await requireEvents();
  const { guild, access } = viewer;
  const { id } = await params;
  const sp = await searchParams;
  const view = await scoped((db) => eventView(db, Number(id)));
  if (!view) notFound();
  const ev = view.event;
  if (!canEditEvent(access, viewer.discordId, ev)) {
    // Everyone else gets the event's RSVPs, attendance and items.
    if (!canAddLoot(access, viewer.discordId, ev) || ev.status === "cancelled") redirect("/schedule");
    const facts = [view.typeName, view.mobName ? `Mob: ${view.mobName}` : null, ev.minLevel ? `Minimum level: ${ev.minLevel}` : null].filter(Boolean);
    return (
      <>
        <p className="small">
          <Link href="/schedule">← Schedule</Link>
        </p>
        <h1>
          {ev.title} <span className="badge">{STATUS_LABEL[ev.status]}</span>
        </h1>
        <p>
          <LocalTime iso={ev.startAt.toISOString()} />
          {ev.status !== "archived" ? (
            <>
              {" · "}
              <LiveRefresh seconds={30} title="This page updates every 30 seconds" />
            </>
          ) : null}
        </p>
        {facts.length ? <p>{facts.join(" · ")}</p> : null}
        {ev.description ? <p className="event-description">{ev.description}</p> : null}
        <MemberAttendance view={view} viewer={viewer} />
        <EventItems event={ev} loot={view.loot} viewer={viewer} memberView />
      </>
    );
  }
  const [types, mobs, groups, catalog, roster, discord] = await Promise.all([
    scoped((db) => listEventTypes(db, { includeInactive: true })),
    scoped((db) => listMobs(db, { includeInactive: true })),
    scoped((db) => listClassGroups(db)),
    scoped((db) => listCatalog(db)),
    scoped((db) => db.select({ id: members.discordId, name: members.displayName }).from(members).where(eq(members.status, "active")).orderBy(asc(members.displayName))),
    discordServerInfo(guild),
  ]);
  const mob = ev.mobId ? mobs.find((m) => m.id === ev.mobId) : undefined;
  const showDkp = dkpVisible(guild, access);
  const [dkp, payoutTypes, checks] = showDkp ? await scoped((db) => Promise.all([eventDkp(db, ev), listPayoutTypes(db), bonusChecks(db, ev)])) : [null, [], []];
  const allBonus = ev.bonuses[ALL_CHECKS];
  const setBonuses = [...(allBonus ? [{ key: ALL_CHECKS, label: "All checks", bonus: allBonus }] : []), ...checks.flatMap((c) => (c.bonus ? [{ key: c.key, label: c.label, bonus: c.bonus }] : []))];
  const kills = view.ticks.filter((t) => t.kind === "kill");
  const by = signupsByRole(view);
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
        <Link href="/schedule">← Schedule</Link>
      </p>
      <h1>
        {ev.title} <span className="badge">{STATUS_LABEL[ev.status]}</span>
        {ev.status === "live" && (ev.endedAt || ev.checksPausedAt) ? <span className="badge">{ev.endedAt ? "raid ended" : "paused"}</span> : null}
        {ev.testMode ? <span className="badge">test</span> : null}
        {ev.seriesId && view.seriesActive ? <span className="badge">weekly</span> : null}
      </h1>
      {sp.created ? <p className="msg ok">Event created. The bot makes its Discord channel within a minute.</p> : null}
      <p>
        <LocalTime iso={ev.startAt.toISOString()} />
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

      <EventItems event={ev} loot={view.loot} viewer={viewer} />

      <h2>Attendance</h2>
      <div className="panel">
        {ev.status === "live" && ev.endedAt ? <p className="muted small">The raid was ended, so no more hourly attendance is taken.</p> : null}
        {ev.status === "live" && ev.checksPausedAt ? <p className="muted small">Paused: the hourly attendance clock stands still until someone presses Resume Raid in Discord.</p> : null}
        {ev.status === "archived" ? (
          <CheckpointGrid view={view} viewer={viewer} />
        ) : !view.ticks.length ? (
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
                    <td>
                      <Link href={`/members/${memberId}`}>{name}</Link>
                    </td>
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

      <h2>Kills</h2>
      <div className="panel">
        {kills.length ? (
          <table>
            <tbody>
              {kills.map((k) => (
                <tr key={k.id}>
                  <td>{k.label}</td>
                  <td className="muted small">{formatDateTime(k.takenAt, guild.timezone)}</td>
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
                <select name="mob" defaultValue={mob?.name ?? ""}>
                  <option value="">{mob ? mob.name : "No mob"}</option>
                  {mobs
                    .filter((m) => m.kind === "raid" && m.active && m.id !== mob?.id)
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
        <p className="muted small">
          A kill notes who is in voice when it&apos;s recorded; people fix their own with My attendance. In Discord: /event kill in the event&apos;s
          thread. /tod and items don&apos;t record kills.
        </p>
      </div>

      {showDkp && dkp ? (
        <>
          <h2>DKP</h2>
          <div className="panel">
            <h3 style={{ marginTop: 0 }}>What this event pays</h3>
            {dkp.snapshot?.payouts.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Payout</th>
                    <th>Pays</th>
                    <th className="dkp-amount">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {dkp.snapshot.payouts.map((p) => (
                    <tr key={p.id}>
                      <td>{p.name}</td>
                      <td>{TRIGGER_LABEL[p.trigger]}</td>
                      <td className="dkp-amount">{amountFor(dkp.snapshot!, p, ev.mobId)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">{ev.templateId ? "This event's type has no payouts." : "This event has no type, so nothing pays automatically."} Set them in Admin &gt; DKP Values.</p>
            )}
            <p className="muted small">
              {dkp.locked
                ? "Locked when the event started; later changes to the values don't affect it. Kills pay the value of the mob that died."
                : "Taken from the current values when the event starts."}
            </p>
            {setBonuses.length ? (
              <p>
                Bonuses:{" "}
                {setBonuses.map((b, i) => (
                  <span key={b.key}>
                    {i ? ", " : ""}
                    {b.label} <strong>{bonusText(b.bonus)}</strong>
                  </span>
                ))}
              </p>
            ) : null}
            {ev.status !== "archived" && canSetBonus(guild, access) ? (
              <ActionForm action={bonusAction} keepValues>
                <input type="hidden" name="eventId" value={ev.id} />
                <div className="row">
                  <label>
                    Bonus on
                    <select name="check" defaultValue={ALL_CHECKS}>
                      <option value={ALL_CHECKS}>All checks (including later ones)</option>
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
                      <option value="flat">Flat (added at each check)</option>
                      <option value="multiplier">Multiplier</option>
                      <option value="remove">Remove bonus</option>
                    </select>
                  </label>
                  <label>
                    Amount
                    <input name="value" type="number" step="any" min={0} className="num-input" />
                  </label>
                  <Submit className="secondary">Save bonus</Submit>
                </div>
                <p className="muted small">A check&apos;s own bonus replaces the one on all checks. In Discord: /event bonus in the event&apos;s thread.</p>
              </ActionForm>
            ) : null}
          </div>

          <div className="panel">
            <h3 style={{ marginTop: 0 }}>{dkp.pending ? "Pending" : "Awarded"}</h3>
            {dkp.pending && ev.status !== "scheduled" ? (
              <p className="muted small">Nothing here counts toward anyone&apos;s total until the event is archived. Automatic awards are worked out from attendance and kills as they stand now and written when the event is archived; hand awards and item costs start counting then too.</p>
            ) : null}
            {dkp.totals.length ? (
              <table>
                <thead>
                  <tr>
                    <th>Character</th>
                    <th>Member</th>
                    <th className="dkp-amount">Earned</th>
                    <th className="dkp-amount">Spent</th>
                  </tr>
                </thead>
                <tbody>
                  {dkp.totals.map((t) => (
                    <tr key={`${t.memberId}-${t.characterName}`}>
                      <td>{t.characterName ?? "—"}</td>
                      <td>{t.memberName}</td>
                      <td className="dkp-amount">{t.total}</td>
                      <td className="dkp-amount">{t.spent || ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="muted">{dkp.pending ? "Nothing yet. Awards are worked out from attendance and kills, and count once the event is archived." : "Nothing was awarded."}</p>
            )}
            {ev.status !== "scheduled" ? (
              <ActionForm action={manualAwardAction} resetOnSuccess>
                <input type="hidden" name="eventId" value={ev.id} />
                <h4>Give an award</h4>
                <div className="row">
                  <label>
                    Payout
                    <select name="payoutTypeId" defaultValue="">
                      <option value="">Award (any amount)</option>
                      {payoutTypes.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Amount
                    <input name="amount" type="number" step={1} min={-100000} max={100000} placeholder="Payout's value" className="num-input" />
                  </label>
                  <label>
                    To
                    <select name="who" defaultValue="attendees">
                      <option value="attendees">Everyone who attended</option>
                      <option value="chosen">The people picked below</option>
                    </select>
                  </label>
                  <label className="grow">
                    Note
                    <input name="note" maxLength={200} placeholder="Optional" />
                  </label>
                </div>
                <label>
                  People (hold Ctrl or Cmd to pick several)
                  <select name="memberId" multiple size={6}>
                    {[...peopleList, ...roster.filter((r) => !people.has(r.id)).map((r) => [r.id, r.name] as [string, string])].map(([mid, name]) => (
                      <option key={mid} value={mid}>
                        {name}
                      </option>
                    ))}
                  </select>
                </label>
                <Submit className="secondary">Give award</Submit>
              </ActionForm>
            ) : null}
            {dkp.manual.length ? (
              <>
                <h4>Given by hand</h4>
                <table>
                  <tbody>
                    {dkp.manual.map((m) => (
                      <tr key={m.id} className={m.reversed ? "muted" : undefined}>
                        <td>{m.characterName ?? m.memberName}</td>
                        <td className="dkp-amount">{m.amount}</td>
                        <td>{m.label}{m.note ? <span className="muted small"> · {m.note}</span> : null}</td>
                        <td className="muted small">{formatDateTime(m.createdAt, guild.timezone)}</td>
                        <td>
                          {m.reversed ? (
                            <span className="small">Taken back</span>
                          ) : (
                            <ActionForm action={reverseManualAction} confirm="Take this award back?">
                              <input type="hidden" name="ledgerId" value={m.id} />
                              <Submit className="secondary small">Take back</Submit>
                            </ActionForm>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            ) : null}
          </div>
        </>
      ) : null}

      {open ? (
        <>
          <h2>Edit event</h2>
          <EventForm
            action={updateEventAction}
            mode="edit"
            inSeries={!!ev.seriesId && view.seriesActive}
            started={ev.status !== "scheduled"}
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
              startAt: ev.startAt.toISOString(),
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
