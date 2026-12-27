import {
  ensureFixedPayoutTypes,
  PAYOUT_DESCRIPTION,
  PAYOUT_GROUP,
  PAYOUT_GROUP_LABEL,
  SINGLE_AWARD_TRIGGERS,
  type PayoutGroup,
  DEFAULT_ROLE_ICON,
  formatLimit,
  hasSpawnWindow,
  listEventTypePayouts,
  listHourlyRoleMobValues,
  listHourlyRoles,
  openRoleHolders,
  type HourlyRole,
  type HourlyRoleMobValue,
  type RoleHolder,
  listEventTypes,
  listMobPayoutValues,
  listMobs,
  listPayoutTypes,
  type EventType,
  type EventTypePayout,
  type Mob,
  type MobPayoutValue,
  type PayoutType,
} from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { scoped } from "@/lib/site";
import { requireDkpValues } from "@/lib/viewer";
import { MobValueInput } from "@/components/MobValueInput";
import Link from "next/link";
import { Fragment } from "react";
import { removeHourlyRoleAction, saveEventTypePayoutsAction, saveHourlyRoleAction, saveMobValuesAction, toggleHourlyRoleAction } from "./actions";

/** A collapsible section, closed until opened (same as Taxonomy). */
function Fold({ title, count, open, children }: { title: string; count?: number; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="fold" open={open}>
      <summary>
        <h2>
          {title}
          {count !== undefined ? <span className="muted small"> ({count})</span> : null}
        </h2>
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

function GeneralSection({ types, payouts, applies }: { types: EventType[]; payouts: PayoutType[]; applies: EventTypePayout[] }) {
  if (!types.length) return <p className="muted">No event types yet. Officers add them in Taxonomy &gt; Raids &amp; Events.</p>;
  const groups = (Object.keys(PAYOUT_GROUP_LABEL) as PayoutGroup[]).map((g) => ({ g, rows: payouts.filter((p) => PAYOUT_GROUP[p.trigger] === g) })).filter((x) => x.rows.length);
  const mine = (typeId: number) => new Map(applies.filter((a) => a.eventTypeId === typeId).map((a) => [a.payoutTypeId, a.amount]));
  const byType = new Map(types.map((t) => [t.id, mine(t.id)]));
  return (
    <>
      <p className="muted small">
        Tick the payouts each event type pays and set how much (blank = 0). Each payout pays at a clear point: a time from the event&apos;s
        start, or a Discord command. Payouts go to whoever is in voice at that point, plus anyone added with My attendance or by an officer.
        Changes apply to events that start afterwards; running and past events keep the values they started with.
      </p>
      {types.some((t) => t.singleAward) ? (
        <p className="muted small">
          <strong>Single award raids</strong> ({types.filter((t) => t.singleAward).map((t) => t.name).join(", ")}) pay one award to everyone on the
          raid&apos;s attendance: Kill or No Kill, as the raid is marked with its buttons (or /event kill and /event nokill). One nobody marks
          becomes a No Kill when it closes 24 hours after its start. On time and Hourly don&apos;t apply to them.
        </p>
      ) : null}
      <ActionForm action={saveEventTypePayoutsAction} keepValues>
        {types.map((t) => (
          <input key={t.id} type="hidden" name="typeId" value={t.id} />
        ))}
        <div className="panel table-scroll">
          <table className="payout-grid">
            <thead>
              <tr>
                <th>Payout</th>
                <th>When it pays</th>
                {types.map((t) => (
                  <th key={t.id} className="dkp-amount">
                    {t.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map(({ g, rows }) => (
                <Fragment key={g}>
                  <tr className="group-row">
                    <th colSpan={2 + types.length}>{PAYOUT_GROUP_LABEL[g]}</th>
                  </tr>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <strong>{p.name}</strong>
                      </td>
                      <td className="small">{PAYOUT_DESCRIPTION[p.trigger]}</td>
                      {types.map((t) => {
                        const m = byType.get(t.id)!;
                        // A single award raid pays Kill or No Kill only.
                        if (t.singleAward && !SINGLE_AWARD_TRIGGERS.includes(p.trigger)) {
                          return (
                            <td key={t.id} className="payout-cell muted" title={`${t.name} is a single award raid: it pays Kill or No Kill only`}>
                              —
                            </td>
                          );
                        }
                        return (
                          <td key={t.id} className="payout-cell">
                            <label className="check" title={`${t.name} pays ${p.name}`}>
                              <input type="checkbox" name={`applies.${t.id}`} value={p.id} defaultChecked={m.has(p.id)} aria-label={`${t.name} pays ${p.name}`} />
                            </label>
                            <input
                              name={`amount.${t.id}.${p.id}`}
                              type="number"
                              min={0}
                              max={100000}
                              step={1}
                              defaultValue={m.get(p.id) ?? ""}
                              placeholder="0"
                              aria-label={`${t.name} ${p.name} amount`}
                              className="num-input"
                            />
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
        <Submit>Save values</Submit>
      </ActionForm>
    </>
  );
}

const hours = (minutes: number | null) => (minutes === null ? "" : String(minutes / 60));

/** The fields every hourly role has; a new role starts blank. */
function HourlyRoleFields({ role }: { role?: HourlyRole }) {
  return (
    <>
      <div className="row">
        <label>
          Name
          <input name="name" defaultValue={role?.name ?? ""} maxLength={40} required placeholder="e.g. Logistics" />
        </label>
        <label title="An emoji shown beside the role on the timers board and in DMs">
          Icon
          <input name="icon" defaultValue={role?.icon ?? ""} maxLength={8} placeholder={DEFAULT_ROLE_ICON} className="num-input" />
        </label>
        <label title="Paid for each session by the minute, rounded down: 6 per hour pays 1 per full 10 minutes">
          DKP per hour
          <input name="perHour" type="number" min={0} max={100000} step={1} defaultValue={role?.perHour ?? ""} placeholder="0" className="num-input" />
        </label>
        <label title="Anyone signed in this long is signed out and paid up to here. Blank = no limit">
          Max time (hours)
          <input name="maxHours" type="number" min={0.25} max={168} step={0.25} defaultValue={hours(role?.maxMinutes ?? null)} placeholder="No limit" className="num-input" />
        </label>
        <label title="How many people can hold the role at once: per mob when signing in requires a mob, otherwise across the role. Blank = no limit">
          Max in role
          <input name="maxCount" type="number" min={1} max={1000} step={1} defaultValue={role?.maxCount ?? ""} placeholder="No limit" className="num-input" />
        </label>
      </div>
      <div className="row">
        <label className="check">
          <input type="checkbox" name="mobOverride" defaultChecked={role?.mobOverride ?? false} /> Values can be overridden per mob
        </label>
        <label className="check">
          <input type="checkbox" name="requiresMob" defaultChecked={role?.requiresMob ?? false} /> Signing in requires a mob
        </label>
        <label className="check" title="Only mobs with a respawn variance, only once the window is open, and a pop or time of death signs everyone out. Always requires a mob.">
          <input type="checkbox" name="windowOnly" defaultChecked={role?.windowOnly ?? false} /> Spawn window only
        </label>
      </div>
      <label>
        Instructions <span className="muted small">(shown when someone signs in; {"{mob}"} becomes the mob&apos;s name; **bold**, `code` and numbered lists work)</span>
        <textarea name="instructions" rows={role?.instructions ? 7 : 3} maxLength={1500} defaultValue={role?.instructions ?? ""} />
      </label>
    </>
  );
}

function HourlyRoleCard({ role, holders }: { role: HourlyRole; holders: RoleHolder[] }) {
  const rules = [
    `${role.perHour ?? 0} DKP per hour`,
    role.maxMinutes === null ? null : `max ${formatLimit(role.maxMinutes)}`,
    role.maxCount === null ? null : `max ${role.maxCount}${role.requiresMob ? " per mob" : ""}`,
    role.windowOnly ? "spawn window only" : role.requiresMob ? "requires a mob" : null,
  ].filter(Boolean);
  return (
    <details className="panel mob-values hourly-role">
      <summary>
        <strong>
          {role.icon ?? DEFAULT_ROLE_ICON} {role.name}
        </strong>
        <span className={`pill ${role.enabled ? "pill-on" : "pill-off"}`}>{role.enabled ? "On" : "Off"}</span>
        <span className="muted small"> {rules.join(" · ")}</span>
        {holders.length ? <span className="small"> · Signed in: {holders.map((h) => `${h.name}${h.mobName ? ` (${h.mobName})` : ""}`).join(", ")}</span> : null}
      </summary>
      <ActionForm action={saveHourlyRoleAction} keepValues>
        <input type="hidden" name="roleId" value={role.id} />
        <HourlyRoleFields role={role} />
        <Submit className="secondary small">Save {role.name}</Submit>
      </ActionForm>
      <div className="row hourly-role-switches">
        <ActionForm action={toggleHourlyRoleAction} confirm={role.enabled && holders.length ? `Switch ${role.name} off? ${holders.length} signed in will be signed out and paid for their time.` : undefined}>
          <input type="hidden" name="roleId" value={role.id} />
          <input type="hidden" name="enabled" value={role.enabled ? "0" : "1"} />
          <Submit className={role.enabled ? "danger small" : "small"}>{role.enabled ? `Switch ${role.name} off` : `Switch ${role.name} on`}</Submit>
        </ActionForm>
        <ActionForm action={removeHourlyRoleAction} confirm={`Remove ${role.name}? Anyone signed in is signed out and paid. Past DKP from it stays.`}>
          <input type="hidden" name="roleId" value={role.id} />
          <Submit className="secondary small">Remove</Submit>
        </ActionForm>
      </div>
    </details>
  );
}

function HourlyRolesSection({ roles, holders }: { roles: HourlyRole[]; holders: RoleHolder[] }) {
  return (
    <>
      <p className="muted small">
        Jobs members sign in to and are paid for by the hour, like tracking a mob&apos;s spawn window. Members use <code>/role start</code> and{" "}
        <code>/role stop</code> (or the Start buttons on the Schedule tab) and see only the roles that are switched on. Switching a role off signs out
        everyone in it, paid for the time they served. Pay is per session, by the minute, rounded down. A role tied to a mob also ends when a raid for
        that mob starts. Roles ticked &ldquo;Values can be overridden per mob&rdquo; get their own row under each raid mob in Mob Values.
      </p>
      {roles.map((r) => (
        <HourlyRoleCard key={r.id} role={r} holders={holders.filter((h) => h.roleId === r.id)} />
      ))}
      {roles.length === 0 ? <p className="muted">No hourly roles yet.</p> : null}
      <details className="panel mob-values hourly-role">
        <summary>
          <strong>+ Add a role</strong>
        </summary>
        <ActionForm action={saveHourlyRoleAction} resetOnSuccess>
          <HourlyRoleFields />
          <Submit className="small">Add role</Submit>
        </ActionForm>
      </details>
    </>
  );
}

/** One hourly role's row under a mob: its own rate, limits and instructions (blank = the role's), and an off switch for this mob. */
function MobRoleRow({ role, own }: { role: HourlyRole; own?: HourlyRoleMobValue }) {
  const n = `hr.${role.id}`;
  return (
    <tr>
      <th scope="row">
        {role.icon ?? DEFAULT_ROLE_ICON} {role.name}
        {role.enabled ? null : <span className="muted small"> (role is off)</span>}
      </th>
      <td>
        <input type="hidden" name="hrRole" value={role.id} />
        <div className="row">
          <label>
            Per hour
            <input name={`${n}.perHour`} type="number" min={0} max={100000} step={1} defaultValue={own?.perHour ?? ""} placeholder={String(role.perHour ?? 0)} className="num-input" />
          </label>
          <label>
            Max time (hours)
            <input name={`${n}.maxHours`} type="number" min={0.25} max={168} step={0.25} defaultValue={hours(own?.maxMinutes ?? null)} placeholder={role.maxMinutes === null ? "No limit" : hours(role.maxMinutes)} className="num-input" />
          </label>
          <label>
            Max in role
            <input name={`${n}.maxCount`} type="number" min={1} max={1000} step={1} defaultValue={own?.maxCount ?? ""} placeholder={role.maxCount === null ? "No limit" : String(role.maxCount)} className="num-input" />
          </label>
          <label className="check" title={`Nobody can sign in to ${role.name} on this mob, and anyone in it here is signed out`}>
            <input type="checkbox" name={`${n}.off`} defaultChecked={own?.disabled ?? false} /> Off for this mob
          </label>
        </div>
        <details className="small">
          <summary>Instructions for this mob{own?.instructions ? " (own text)" : ""}</summary>
          <textarea name={`${n}.instructions`} rows={6} maxLength={1500} defaultValue={own?.instructions ?? ""} placeholder={role.instructions ?? "Blank = the role's instructions"} />
        </details>
      </td>
    </tr>
  );
}

function MobCard({ mob, types, payouts, applies, values, roles, roleValues }: { mob: Mob; types: EventType[]; payouts: Map<number, PayoutType>; applies: EventTypePayout[]; values: MobPayoutValue[]; roles: HourlyRole[]; roleValues: HourlyRoleMobValue[] }) {
  const own = new Map(values.filter((v) => v.mobId === mob.id).map((v) => [`${v.eventTypeId}.${v.payoutTypeId}`, v.amount]));
  const rows = types
    .filter((t) => t.mobSpecific)
    .map((t) => ({ t, cols: applies.filter((a) => a.eventTypeId === t.id && payouts.has(a.payoutTypeId) && (!t.singleAward || SINGLE_AWARD_TRIGGERS.includes(payouts.get(a.payoutTypeId)!.trigger))).map((a) => ({ p: payouts.get(a.payoutTypeId)!, def: a.amount ?? 0 })).sort((x, y) => x.p.sortOrder - y.p.sortOrder) }))
    .filter((r) => r.cols.length);
  // Hourly roles that can be set per mob; spawn window roles only on mobs that have a window.
  const mobRoles = roles.filter((r) => r.mobOverride && (!r.windowOnly || hasSpawnWindow(mob)));
  const ownRole = (r: HourlyRole) => roleValues.find((v) => v.roleId === r.id && v.mobId === mob.id);
  const ownCount = own.size + mobRoles.filter((r) => ownRole(r)).length;
  return (
    <details className="panel mob-values">
      <summary>
        <strong>{mob.name}</strong>
        <span className="muted small"> {ownCount ? `${ownCount} own ${ownCount === 1 ? "value" : "values"}` : "event type defaults"}</span>
      </summary>
      {rows.length || mobRoles.length ? (
        <ActionForm action={saveMobValuesAction} keepValues>
          <input type="hidden" name="mobId" value={mob.id} />
          {rows.length ? (
            <p className="muted small">
              <span className="default-mark">*</span> Set to the default payout for the event type. Change a box to give {mob.name} its own value; set it back to
              the default (or clear it) to follow the event type again.
            </p>
          ) : null}
          <table className="values-grid">
            <tbody>
              {mobRoles.map((r) => (
                <MobRoleRow key={r.id} role={r} own={ownRole(r)} />
              ))}
              {rows.map(({ t, cols }) => (
                <tr key={t.id}>
                  <th scope="row">{t.name}</th>
                  <td>
                    <div className="row">
                      {cols.map(({ p, def }) => (
                        <label key={p.id} title={PAYOUT_DESCRIPTION[p.trigger]}>
                          {p.name}
                          <MobValueInput name={`v.${t.id}.${p.id}`} def={def} own={own.get(`${t.id}.${p.id}`) ?? null} />
                        </label>
                      ))}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Submit className="secondary small">Save {mob.name}</Submit>
        </ActionForm>
      ) : (
        <p className="muted small">
          No mob-specific event type has payouts yet. Tick &ldquo;Can be associated with specific mob&rdquo; on an event type in Taxonomy, and give it
          payouts in General.
        </p>
      )}
    </details>
  );
}

export default async function DkpValuesPage() {
  const viewer = await requireDkpValues();
  const [payouts, types, applies, values, allMobs, roles, roleValues, holders] = await scoped(async (db) => {
    await ensureFixedPayoutTypes(db);
    return Promise.all([
      listPayoutTypes(db, { includeInactive: true }),
      listEventTypes(db).then((all) => all.filter((t) => t.awardsDkp)),
      listEventTypePayouts(db),
      listMobPayoutValues(db),
      listMobs(db),
      listHourlyRoles(db),
      listHourlyRoleMobValues(db),
      openRoleHolders(db),
    ]);
  });
  const active = payouts.filter((p) => p.active);
  const raidMobs = allMobs.filter((m) => m.kind === "raid");
  void viewer;
  return (
    <>
      <h1>DKP Values</h1>
      <p className="muted">
        What events pay. Each payout&apos;s amount comes from the event type, or from the raid mob&apos;s own value when the event type can be
        associated with a specific mob; the event&apos;s bonus applies on top. Values are locked into an event when it starts.
      </p>
      <Fold title="General" count={types.length} open>
        <GeneralSection types={types} payouts={active} applies={applies} />
      </Fold>
      <Fold title="Mob Values" count={raidMobs.length}>
        <p className="muted small">
          A raid mob&apos;s amounts for each mob-specific event type&apos;s payouts. They start at the event type&apos;s amounts until edited. Kill pays
          the value of the mob that died; the other payouts use the event&apos;s mob. Hourly roles that can be overridden per mob also show here:
          blank boxes follow the role, and a role can be switched off for one mob.
        </p>
        {raidMobs.length ? (
          raidMobs.map((m) => <MobCard key={m.id} mob={m} types={types} payouts={new Map(active.map((p) => [p.id, p]))} applies={applies} values={values} roles={roles} roleValues={roleValues} />)
        ) : (
          <p className="muted">No raid mobs yet. Officers add them in Taxonomy &gt; Raids &amp; Events.</p>
        )}
      </Fold>
      <Fold title="Hourly Roles" count={roles.length}>
        <HourlyRolesSection roles={roles} holders={holders} />
      </Fold>
    </>
  );
}
