import {
  ensureStarterPayoutTypes,
  hasTrackingValue,
  listEventTypePayouts,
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
import { saveEventTypePayoutsAction, saveMobValuesAction } from "./actions";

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
  if (!payouts.length) return <p className="muted">Add a payout type first, in <Link href="/admin/taxonomy?tab=raids">Taxonomy &gt; Raids &amp; Events</Link>.</p>;
  return (
    <>
      <p className="muted small">
        Tick the payouts each event type can pay and set how much each pays (blank = 0). Payout types are defined in{" "}
        <Link href="/admin/taxonomy?tab=raids">Taxonomy &gt; Raids &amp; Events</Link>. Changes apply to events that start afterwards; running and past events keep the values they started with.
      </p>
      {types.map((t) => {
        const mine = new Map(applies.filter((a) => a.eventTypeId === t.id).map((a) => [a.payoutTypeId, a.amount]));
        return (
          <div className="panel" key={t.id}>
            <ActionForm action={saveEventTypePayoutsAction} keepValues>
              <input type="hidden" name="typeId" value={t.id} />
              <h3 style={{ marginTop: 0 }}>{t.name}</h3>
              <div className="row" style={{ alignItems: "flex-end" }}>
                {payouts.map((p) => (
                  <div key={p.id} className="payout-pick">
                    <label className="check">
                      <input type="checkbox" name="applies" value={p.id} defaultChecked={mine.has(p.id)} /> {p.name}
                    </label>
                    <input
                      name={`amount.${p.id}`}
                      type="number"
                      min={0}
                      max={100000}
                      step={1}
                      defaultValue={mine.get(p.id) ?? ""}
                      placeholder="0"
                      aria-label={`${t.name} ${p.name} amount`}
                      className="num-input"
                    />
                  </div>
                ))}
                <Submit className="secondary small">Save</Submit>
              </div>
            </ActionForm>
          </div>
        );
      })}
    </>
  );
}

function MobCard({ mob, types, payouts, applies, values }: { mob: Mob; types: EventType[]; payouts: Map<number, PayoutType>; applies: EventTypePayout[]; values: MobPayoutValue[] }) {
  const own = new Map(values.filter((v) => v.mobId === mob.id).map((v) => [`${v.eventTypeId}.${v.payoutTypeId}`, v.amount]));
  const rows = types
    .filter((t) => t.mobSpecific)
    .map((t) => ({ t, cols: applies.filter((a) => a.eventTypeId === t.id && payouts.has(a.payoutTypeId)).map((a) => ({ p: payouts.get(a.payoutTypeId)!, def: a.amount ?? 0 })) }))
    .filter((r) => r.cols.length);
  const tracking = hasTrackingValue(mob);
  const ownCount = own.size + (tracking && mob.trackingPerHour !== null ? 1 : 0);
  return (
    <details className="panel mob-values">
      <summary>
        <strong>{mob.name}</strong>
        <span className="muted small"> {ownCount ? `${ownCount} own ${ownCount === 1 ? "value" : "values"}` : "event type defaults"}</span>
      </summary>
      {rows.length || tracking ? (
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
              {tracking ? (
                <tr>
                  <th scope="row">Tracking</th>
                  <td>
                    <div className="row">
                      <label>
                        Per hour
                        <input name="tracking" type="number" min={0} max={100000} step={1} defaultValue={mob.trackingPerHour ?? ""} placeholder="0" className="num-input" />
                      </label>
                      <span className="muted small">Paid to members tracking its spawn window, per session, rounded down (6 per hour pays 1 per full 10 minutes).</span>
                    </div>
                  </td>
                </tr>
              ) : null}
              {rows.map(({ t, cols }) => (
                <tr key={t.id}>
                  <th scope="row">{t.name}</th>
                  <td>
                    <div className="row">
                      {cols.map(({ p, def }) => (
                        <label key={p.id}>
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
  const [payouts, types, applies, values, allMobs] = await scoped(async (db) => {
    await ensureStarterPayoutTypes(db);
    return Promise.all([listPayoutTypes(db, { includeInactive: true }), listEventTypes(db), listEventTypePayouts(db), listMobPayoutValues(db), listMobs(db)]);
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
          the value of the mob that died; the other payouts use the event&apos;s mob. Raid mobs with a respawn variance also get a Tracking value
          (per hour, blank = 0).
        </p>
        {raidMobs.length ? (
          raidMobs.map((m) => <MobCard key={m.id} mob={m} types={types} payouts={new Map(active.map((p) => [p.id, p]))} applies={applies} values={values} />)
        ) : (
          <p className="muted">No raid mobs yet. Officers add them in Taxonomy &gt; Raids &amp; Events.</p>
        )}
      </Fold>
    </>
  );
}
