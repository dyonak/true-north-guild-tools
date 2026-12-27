"use client";

import { useState } from "react";

type Opt = { value: string; label: string };

/**
 * An event type's Link to Mob, Awards DKP, Single award raid and who-can-create fields. The Link
 * to Mob wording follows the Awards DKP box as it's toggled: with it off, a
 * mob is only a label and no DKP is awarded whatever values the mob has.
 */
export function EventTypeOptions({
  mobLink,
  awardsDkp,
  singleAward,
  createLevel,
  links,
  linksNoDkp,
  levels,
}: {
  mobLink: string;
  awardsDkp: boolean;
  singleAward: boolean;
  createLevel: string;
  links: Opt[];
  linksNoDkp: Opt[];
  levels: Opt[];
}) {
  const [dkp, setDkp] = useState(awardsDkp);
  return (
    <>
      <label>
        Link to Mob
        <select name="mobLink" defaultValue={mobLink}>
          {(dkp ? links : linksNoDkp).map((l) => (
            <option key={l.value} value={l.value}>
              {l.label}
            </option>
          ))}
        </select>
      </label>
      {dkp ? null : (
        <p className="muted small nodkp-note">
          These events never award DKP, even when the mob picked has DKP values. The mob only shows what the group is going after.
        </p>
      )}
      <div className="row">
        <label className="check" title="Off: events of this type are signup lists for small group content. No attendance, DKP values, bonuses, items, voice channel or Discord event.">
          <input type="checkbox" name="awardsDkp" checked={dkp} onChange={(e) => setDkp(e.target.checked)} /> Awards DKP
        </label>
        {dkp ? (
          <label
            className="check"
            title="For one mob, such as a batphone raid. Members see one attendance list, not checkpoints. Everyone on it gets one award, Kill or No Kill, as the raid is marked with its buttons; unmarked, it's a No Kill when the raid closes 24 hours after its start. On time and Hourly don't pay."
          >
            <input type="checkbox" name="singleAward" defaultChecked={singleAward} /> Single award raid
          </label>
        ) : null}
        <label>
          Who can create these events
          <select name="createLevel" defaultValue={createLevel}>
            {levels.map((l) => (
              <option key={l.value} value={l.value}>
                {l.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </>
  );
}
