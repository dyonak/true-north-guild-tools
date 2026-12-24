"use client";

import { useMemo, useState } from "react";
import { decayProtectText, decayRateText, simulateDecay, type DecayRules } from "@tn/core/decay-math";
import { Chart, fmt, MONTHS, niceStep } from "./DkpDecayCharts";

const START = 300;
/** With an extended break, the example stops earning after this many months. */
const BREAK_AFTER = 6;

/**
 * DKP Guide > DKP Decay: one example member's DKP over two years under the
 * guild's saved decay settings. Readers pick the weekly DKP and can add an
 * extended break; nothing is saved.
 */
export function DkpDecayExample({ rules, who }: { rules: DecayRules; who: string }) {
  const [weekly, setWeekly] = useState("10");
  const [onBreak, setOnBreak] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const perWeek = Math.max(0, Math.min(10_000, Math.round(Number(weekly)) || 0));

  const { steady, withBreak } = useMemo(() => {
    const example = { start: START, perWeek, months: MONTHS };
    return { steady: simulateDecay({ ...example, earnMonths: MONTHS }, rules), withBreak: simulateDecay({ ...example, earnMonths: BREAK_AFTER }, rules) };
  }, [rules, perWeek]);
  const points = onBreak ? withBreak : steady;

  // One scale with and without the break, so ticking the box shows the difference.
  const max = Math.max(...steady.map((p) => p.balance), ...withBreak.map((p) => p.balance), rules.floorEnabled ? rules.floor : 0, 1);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const parts = [`${decayRateText(rules)} decay`];
  if (rules.protectRecent) parts.push(`last ${decayProtectText(rules)} protected`);
  if (rules.floorEnabled) parts.push(`${fmt(rules.floor)} DKP floor`);

  return (
    <div className="decay-charts decay-single">
      <p>
        An example {who} who starts with {START} DKP and doesn&apos;t spend any, under the current settings. Change the weekly DKP to match yours.
      </p>
      <div className="row decay-example">
        <label>
          Weekly DKP
          <span className="suffix">
            <input type="number" min={0} max={10000} step={1} value={weekly} onChange={(e) => setWeekly(e.target.value)} style={{ width: "6rem" }} />
            DKP
          </span>
        </label>
        <label className="check">
          <input type="checkbox" checked={onBreak} onChange={(e) => setOnBreak(e.target.checked)} /> Simulate extended break
        </label>
      </div>
      <Chart
        s={{
          title: parts.join(", "),
          subtitle: onBreak ? `Earns ${fmt(perWeek)} DKP a week for ${BREAK_AFTER} months, then stops` : `Earns ${fmt(perWeek)} DKP every week`,
          points,
          showProtected: rules.protectRecent,
          floor: rules.floorEnabled ? rules.floor : null,
          current: false,
        }}
        top={top}
        step={step}
        hover={hover}
        setHover={setHover}
      />
      <details>
        <summary className="small">Show the numbers</summary>
        <table className="decay-table">
          <thead>
            <tr>
              <th>Month</th>
              <th>DKP</th>
              {rules.protectRecent ? <th>Protected</th> : null}
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.month}>
                <td>{p.month === 0 ? "Start" : p.month}</td>
                <td>{fmt(p.balance)}</td>
                {rules.protectRecent ? <td>{fmt(p.protectedAmount)}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
