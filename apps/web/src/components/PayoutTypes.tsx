import { PAYOUT_RECIPIENTS, PAYOUT_TRIGGERS, RECIPIENTS_LABEL, TRIGGER_LABEL, type PayoutType } from "@tn/core";
import { ActionForm, Submit } from "@/components/ActionForm";
import { savePayoutTypeAction, setPayoutTypeActiveAction } from "@/app/admin/dkp/actions";

/** Payout types (Taxonomy > Raids & Events): what an event can pay for, when, and to whom. Amounts live in DKP Values. */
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
    </>
  );
}

export function PayoutTypesSection({ payouts }: { payouts: PayoutType[] }) {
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
          the event&apos;s mob, or the first item), at the value of the mob that died. <strong>Time of death</strong> pays once per event, when
          /tod or the first item sets the event&apos;s time of death (so a type usually uses Kill or Time of death, not both). <strong>No kill</strong> pays when the event closes without a kill.{" "}
          <strong>On time</strong> and <strong>Each hourly check</strong> pay at those voice checks. <strong>Manual</strong> payouts are given
          by an officer from the event page. How much each pays is set per event type (and per raid mob) in Admin &gt; DKP Values. &ldquo;Everyone in voice or manually added at this trigger&rdquo; pays whoever is on that check or kill (in voice when the
          bot read it, or added with My attendance or by an officer); &ldquo;Everyone at any DKP award trigger for this event&rdquo; pays everyone on any of the
          event&apos;s checks or kills. Points always go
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

