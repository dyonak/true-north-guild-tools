"use client";

import { useState } from "react";
import type { GuildSettings } from "@tn/config";
import { DkpDecayCharts } from "./DkpDecayCharts";
import { LocalTime } from "./LocalTime";

type Decay = GuildSettings["dkp"]["decay"];

/**
 * Settings > DKP > DKP Decay. Part of the Settings form: the options grey out
 * while their switch is off (and keep their saved values), and a plain
 * sentence underneath says what the current choices will do.
 */
export function DkpDecayFields({
  decay,
  last,
  next,
  perCharacter,
  protectMax,
  floorMax,
}: {
  decay: Decay;
  last: string | null;
  next: string;
  perCharacter: boolean;
  /** Limits from @tn/config, passed in because that package reads files and can't load in the browser. */
  protectMax: number;
  floorMax: number;
}) {
  const [enabled, setEnabled] = useState(decay.enabled);
  const [period, setPeriod] = useState(decay.period);
  const [percent, setPercent] = useState(String(decay.percent));
  const [protect, setProtect] = useState(decay.protectRecent);
  const [length, setLength] = useState(String(decay.protectLength));
  const [unit, setUnit] = useState(decay.protectUnit);
  const [floorOn, setFloorOn] = useState(decay.floorEnabled);
  const [floor, setFloor] = useState(String(decay.floor));

  const each = period === "weekly" ? "week" : "month";
  const when = period === "weekly" ? "at the start of every Monday" : "on the 1st of every month";
  const who = perCharacter ? "character" : "member";
  const n = Number(length);
  const stretch = `${length || "?"} ${n === 1 ? unit.slice(0, -1) : unit}`;
  // The saved schedule only describes the saved period: after a change the next date isn't known until it is saved.
  const saved = decay.enabled && enabled && period === decay.period;

  // What the boxes hold right now, kept inside the limits; a box that is empty or mid-edit falls back to the saved value.
  const pick = (raw: string, fallback: number, min: number, max: number, whole = true) => {
    const v = Number(raw);
    if (raw.trim() === "" || !Number.isFinite(v) || v < min || v > max) return fallback;
    return whole ? Math.round(v) : Math.round(v * 100) / 100;
  };
  const rules = {
    period,
    percent: pick(percent, decay.percent, 0.01, 100, false),
    protectRecent: protect,
    protectLength: pick(length, decay.protectLength, 1, protectMax),
    protectUnit: unit,
    floorEnabled: floorOn,
    floor: pick(floor, decay.floor, 0, floorMax),
  };

  return (
    <div className="decay">
      <h3>DKP Decay</h3>
      <label className="check">
        <input type="checkbox" name="dkp.decay.enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enable DKP Decay
      </label>
      <fieldset disabled={!enabled} className={enabled ? "decay-options" : "decay-options off"}>
        <div className="row">
          <label>
            Time increment
            <select name="dkp.decay.period" value={period} onChange={(e) => setPeriod(e.target.value === "weekly" ? "weekly" : "monthly")}>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly</option>
            </select>
          </label>
          <label>
            Percent to decay each {each}
            <span className="suffix">
              <input type="number" name="dkp.decay.percent" min={0.01} max={100} step={0.01} required value={percent} onChange={(e) => setPercent(e.target.value)} style={{ width: "6rem" }} />
              %
            </span>
          </label>
        </div>

        <label className="check">
          <input type="checkbox" name="dkp.decay.protectRecent" checked={protect} onChange={(e) => setProtect(e.target.checked)} /> Don&apos;t decay recently earned DKP
        </label>
        <div className={protect ? "row sub" : "row sub off"}>
          <label>
            Protect DKP earned in the last
            <span className="suffix">
              <input type="number" name="dkp.decay.protectLength" min={1} max={protectMax} step={1} required disabled={!protect} value={length} onChange={(e) => setLength(e.target.value)} style={{ width: "5rem" }} />
              <select name="dkp.decay.protectUnit" disabled={!protect} value={unit} onChange={(e) => setUnit(e.target.value === "weeks" ? "weeks" : "months")}>
                <option value="weeks">{n === 1 ? "week" : "weeks"}</option>
                <option value="months">{n === 1 ? "month" : "months"}</option>
              </select>
            </span>
          </label>
        </div>

        <label className="check">
          <input type="checkbox" name="dkp.decay.floorEnabled" checked={floorOn} onChange={(e) => setFloorOn(e.target.checked)} /> Decay Floor
        </label>
        <div className={floorOn ? "row sub" : "row sub off"}>
          <label>
            Stop decaying at
            <span className="suffix">
              <input type="number" name="dkp.decay.floor" min={0} max={floorMax} step={1} required disabled={!floorOn} value={floor} onChange={(e) => setFloor(e.target.value)} style={{ width: "6rem" }} />
              DKP
            </span>
          </label>
        </div>
      </fieldset>

      {enabled ? (
        <p className="small muted">
          With these choices: {when} (guild time), each {who} loses {percent || "?"}% of their DKP
          {protect ? `, not counting what they earned in the last ${stretch}` : ""}.
          {floorOn ? ` A ${who} at or below ${floor || "?"} DKP doesn't decay, and decay never takes anyone below ${floor || "?"}.` : ""} Spending uses a{" "}
          {who}&apos;s oldest DKP first. The amount is rounded to the nearest whole DKP and shows in their DKP transactions as Decay.
          {saved ? (
            <>
              {" "}
              Next decay: <LocalTime iso={next} />.{last ? <> Last decay: <LocalTime iso={last} />.</> : null}
            </>
          ) : (
            <> Decay starts at the end of the {each} in which you save this; nothing earlier is decayed.</>
          )}
        </p>
      ) : (
        <p className="small muted">Off: nobody&apos;s DKP decays. Turn it on to have every balance lose a percent at the end of each week or month.</p>
      )}
      <DkpDecayCharts rules={rules} enabled={enabled} who={who} />
    </div>
  );
}
