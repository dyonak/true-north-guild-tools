import {
  ensureStarterPayoutTypes,
  listEventTypePayouts,
  listEventTypes,
  listMobPayoutValues,
  listMobs,
  listPayoutTypes,
  PAYOUT_RECIPIENTS,
  PAYOUT_TRIGGERS,
  RECIPIENTS_LABEL,
  TRIGGER_LABEL,
  type EventType,
  type EventTypePayout,
  type Mob,
  type MobPayoutValue,
  type PayoutType,
} from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { scoped } from "@/lib/site";
import { requireDkpValues } from "@/lib/viewer";
import { saveEventTypePayoutsAction, saveMobValuesAction, savePayoutTypeAction, setPayoutTypeActiveAction } from "./actions";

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

function PayoutFields({ p }: { p?: PayoutType }) {
  return (
    <>
      <label>
        Name
        <input name="name" defaultValue={p?.name} required maxLength={40} placeholder="Kill" />
      </label>
      <label>
        Pays
        <select name="trigger" defaultValue={p?.trigger ?? "kill"}>
          {PAYOUT_TRIGGERS.map((t) => (
            <option key={t} value={t}>
              {TRIGGER_LABEL[t]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Who gets it
        <select name="recipients" defaultValue={p?.recipients ?? "voice"}>
          {PAYOUT_RECIPIENTS.map((r) => (
            <option key={r} value={r}>
              {RECIPIENTS_LABEL[r]}
            </option>
          ))}
        </select>
      </label>
      <label>
        Default amount
        <input name="defaultAmount" type="number" min={0} max={100000} step={1} defaultValue={p?.defaultAmount ?? 0} required className="num-input" />
      </label>
    </>
  );
}

function PayoutTypesSection({ payouts }: { payouts: PayoutType[] }) {
  return (
    <>
      <div className="panel">
        <ActionForm action={savePayoutTypeAction} resetOnSuccess>
          <div className="row">
            <PayoutFields />
            <Submit>Add</Submit>
          </div>
        </ActionForm>
        <p className="muted small">
          A payout is something an event can pay for. <strong>Kill</strong> pays for each kill recorded at the event (/event kill, /tod for
          the event&apos;s mob, or the first item). <strong>No kill</strong> pays when the event closes without a kill.{" "}
          <strong>On time</strong> and <strong>Each hourly check</strong> pay at those voice checks. <strong>Manual</strong> payouts are given
          by an officer from the event page. &ldquo;In voice at that moment&rdquo; pays whoever is on that check or kill (people can fix
          their own with My attendance); &ldquo;Everyone who attended&rdquo; pays everyone on any of the event&apos;s checks. Points always go
          to the character the member signed up with, or their highest-level character.
        </p>
      </div>
      <table>
        <tbody>
          {payouts.map((p) => (
            <tr key={p.id} className={p.active ? undefined : "muted"}>
              <td>
                <ActionForm action={savePayoutTypeAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <div className="row">
                    <PayoutFields p={p} />
                    <Submit className="secondary small">Save</Submit>
                  </div>
                </ActionForm>
              </td>
              <td>
                <ActionForm action={setPayoutTypeActiveAction}>
                  <input type="hidden" name="id" value={p.id} />
                  <input type="hidden" name="active" value={p.active ? "0" : "1"} />
                  {p.active ? <Submit className="secondary small">Retire</Submit> : <Submit className="small">Restore</Submit>}
                </ActionForm>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function GeneralSection({ types, payouts, applies }: { types: EventType[]; payouts: PayoutType[]; applies: EventTypePayout[] }) {
  if (!types.length) return <p className="muted">No event types yet. Officers add them in Taxonomy &gt; Raids &amp; Events.</p>;
  if (!payouts.length) return <p className="muted">Add a payout type first.</p>;
  return (
    <>
      <p className="muted small">
        Tick the payouts each event type can pay and set its default amount. Leave an amount blank to use the payout&apos;s own default.
        Changes apply to events that start afterwards; running and past events keep the values they started with.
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
                      placeholder={String(p.defaultAmount)}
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
    .map((t) => ({ t, cols: applies.filter((a) => a.eventTypeId === t.id && payouts.has(a.payoutTypeId)).map((a) => ({ p: payouts.get(a.payoutTypeId)!, def: a.amount ?? payouts.get(a.payoutTypeId)!.defaultAmount })) }))
    .filter((r) => r.cols.length);
  return (
    <details className="panel mob-values">
      <summary>
        <strong>{mob.name}</strong>
        <span className="muted small"> {own.size ? `${own.size} own ${own.size === 1 ? "value" : "values"}` : "event type defaults"}</span>
      </summary>
      {rows.length ? (
        <ActionForm action={saveMobValuesAction} keepValues>
          <input type="hidden" name="mobId" value={mob.id} />
          <table className="values-grid">
            <tbody>
              {rows.map(({ t, cols }) => (
                <tr key={t.id}>
                  <th scope="row">{t.name}</th>
                  <td>
                    <div className="row">
                      {cols.map(({ p, def }) => (
                        <label key={p.id}>
                          {p.name}
                          <input
                            name={`v.${t.id}.${p.id}`}
                            type="number"
                            min={0}
                            max={100000}
                            step={1}
                            defaultValue={own.get(`${t.id}.${p.id}`) ?? ""}
                            placeholder={String(def)}
                            className="num-input"
                          />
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
        <p className="muted small">No event type has payouts yet. Set them in General first.</p>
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
        What events pay. Each event uses its raid mob&apos;s own value if it has one, else its event type&apos;s default, else the payout&apos;s
        default; the event&apos;s bonus applies on top. Values are locked into an event when it starts.
      </p>
      <Fold title="General" count={types.length} open>
        <GeneralSection types={types} payouts={active} applies={applies} />
      </Fold>
      <Fold title="Mob Values" count={raidMobs.length}>
        <p className="muted small">
          A raid mob&apos;s own amounts for each event type&apos;s payouts. Blank uses the event type&apos;s default, shown faintly. Kill pays
          the value of the mob that died; the other payouts use the event&apos;s mob.
        </p>
        {raidMobs.length ? (
          raidMobs.map((m) => <MobCard key={m.id} mob={m} types={types} payouts={new Map(active.map((p) => [p.id, p]))} applies={applies} values={values} />)
        ) : (
          <p className="muted">No raid mobs yet. Officers add them in Taxonomy &gt; Raids &amp; Events.</p>
        )}
      </Fold>
      <Fold title="Payout types" count={active.length}>
        <PayoutTypesSection payouts={payouts} />
      </Fold>
    </>
  );
}
