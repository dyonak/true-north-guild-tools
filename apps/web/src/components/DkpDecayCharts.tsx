"use client";

import { useMemo, useState } from "react";
import { simulateDecay, type DecayPoint, type DecayRules } from "@tn/core/decay-math";

export const MONTHS = 24;
// Slots 1 and 3 of the site's chart palette (see PieChart): validated together on the panel surface.
const LINE = "#338ced";
const PROTECTED = "#00a888";

const W = 440;
const H = 230;
const M = { top: 18, right: 14, bottom: 26, left: 44 };
const PW = W - M.left - M.right;
const PH = H - M.top - M.bottom;

export const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** A round step that gives about four grid lines up to max. */
export function niceStep(max: number) {
  const raw = Math.max(max, 1) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / pow;
  return (lead <= 1 ? 1 : lead <= 2 ? 2 : lead <= 2.5 ? 2.5 : lead <= 5 ? 5 : 10) * pow;
}

interface Scenario {
  title: string;
  subtitle: string;
  points: DecayPoint[];
  showProtected: boolean;
  floor: number | null;
  /** This is what the form's switches currently add up to. */
  current: boolean;
}

export function Chart({ s, top, step, hover, setHover }: { s: Scenario; top: number; step: number; hover: number | null; setHover: (m: number | null) => void }) {
  const x = (month: number) => M.left + (month / MONTHS) * PW;
  const y = (v: number) => M.top + PH - (Math.max(0, Math.min(v, top)) / top) * PH;
  const line = s.points.map((p, i) => `${i ? "L" : "M"}${x(p.month).toFixed(1)},${y(p.balance).toFixed(1)}`).join("");
  const area = s.showProtected && s.points.some((p) => p.protectedAmount > 0)
    ? `M${x(0)},${y(0)}${s.points.map((p) => `L${x(p.month).toFixed(1)},${y(p.protectedAmount).toFixed(1)}`).join("")}L${x(MONTHS)},${y(0)}Z`
    : null;
  const first = s.points[0]!;
  const last = s.points[MONTHS]!;
  const at = hover === null ? null : s.points[hover]!;
  // The widest protected point, to hang the band's label on.
  const widest = s.points.reduce((a, b) => (b.protectedAmount > a.protectedAmount ? b : a));
  const bandMid = y(widest.protectedAmount / 2);
  // Room for the words, and not on top of the floor line.
  const bandLabel = area && y(0) - y(widest.protectedAmount) > 16 && (s.floor === null || Math.abs(bandMid - y(s.floor)) > 9);
  // The floor's label sits under its line, clear of the balance line that comes down to rest on it.
  const floorBelow = s.floor !== null && y(0) - y(s.floor) > 16;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-6; v += step) ticks.push(v);

  return (
    <figure className={s.current ? "decay-chart current" : "decay-chart"}>
      <figcaption>
        <strong>{s.title}</strong>
        {s.current ? <span className="decay-badge">Your current settings</span> : null}
        <span className="small muted">{s.subtitle}</span>
      </figcaption>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${s.title}: ${fmt(first.balance)} DKP at the start, ${fmt(last.balance)} DKP after ${MONTHS} months`}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          setHover(Math.max(0, Math.min(MONTHS, Math.round(((px - M.left) / PW) * MONTHS))));
        }}
        onMouseLeave={() => setHover(null)}
      >
        {ticks.map((v) => (
          <g key={v}>
            <line x1={M.left} x2={W - M.right} y1={y(v)} y2={y(v)} className={v === 0 ? "axis" : "grid"} />
            <text x={M.left - 6} y={y(v) + 3.5} textAnchor="end" className="tick">
              {fmt(v)}
            </text>
          </g>
        ))}
        {[0, 6, 12, 18, 24].map((m) => (
          <text key={m} x={x(m)} y={H - 8} textAnchor={m === MONTHS ? "end" : m === 0 ? "start" : "middle"} className="tick">
            {m === 0 ? "Start" : `${m} mo`}
          </text>
        ))}
        {area ? <path d={area} fill={PROTECTED} fillOpacity={0.3} stroke={PROTECTED} strokeWidth={1} /> : null}
        {bandLabel ? (
          <text x={Math.min(x(widest.month) + 8, W - M.right - 84)} y={bandMid + 4} className="note">
            Protected DKP
          </text>
        ) : null}
        {s.floor !== null && s.floor <= top ? (
          <>
            <line x1={M.left} x2={W - M.right} y1={y(s.floor)} y2={y(s.floor)} className="floor" />
            <text x={W - M.right - 2} y={floorBelow ? y(s.floor) + 13 : y(s.floor) - 5} textAnchor="end" className="note">
              {fmt(s.floor)} DKP floor
            </text>
          </>
        ) : null}
        <path d={line} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        {at === null ? (
          <>
            <circle cx={x(0)} cy={y(first.balance)} r={3.5} fill={LINE} className="ring" />
            <circle cx={x(MONTHS)} cy={y(last.balance)} r={3.5} fill={LINE} className="ring" />
            <text x={x(0) + 6} y={y(first.balance) - 8} className="value">
              {fmt(first.balance)}
            </text>
            <text x={x(MONTHS)} y={y(last.balance) - 9} textAnchor="end" className="value">
              {fmt(last.balance)}
            </text>
          </>
        ) : (
          <>
            <line x1={x(at.month)} x2={x(at.month)} y1={M.top} y2={M.top + PH} className="cross" />
            <circle cx={x(at.month)} cy={y(at.balance)} r={4} fill={LINE} className="ring" />
            <text x={at.month > MONTHS / 2 ? x(at.month) - 8 : x(at.month) + 8} y={M.top + 10} textAnchor={at.month > MONTHS / 2 ? "end" : "start"} className="value">
              {at.month === 0 ? "Start" : `Month ${at.month}`}: {fmt(at.balance)} DKP
            </text>
            {s.showProtected && at.protectedAmount > 0 ? (
              <text x={at.month > MONTHS / 2 ? x(at.month) - 8 : x(at.month) + 8} y={M.top + 24} textAnchor={at.month > MONTHS / 2 ? "end" : "start"} className="note">
                {fmt(at.protectedAmount)} protected
              </text>
            ) : null}
          </>
        )}
      </svg>
    </figure>
  );
}

const PRESETS = [
  { label: "Stops raiding after 6 months", start: "300", perWeek: "10", earnMonths: "6" },
  { label: "Active raider", start: "300", perWeek: "30", earnMonths: "24" },
] as const;

/**
 * Settings > DKP > DKP Decay: four charts of an example member's DKP over two
 * years (no decay, decay, decay with recent DKP protected, and with the floor
 * as well), redrawn from the form as it is edited. The example member is only
 * for these charts and isn't saved.
 */
export function DkpDecayCharts({ rules, enabled, who }: { rules: DecayRules; enabled: boolean; who: string }) {
  const [start, setStart] = useState<string>(PRESETS[0].start);
  const [perWeek, setPerWeek] = useState<string>(PRESETS[0].perWeek);
  const [earnMonths, setEarnMonths] = useState<string>(PRESETS[0].earnMonths);
  const [hover, setHover] = useState<number | null>(null);

  const num = (v: string, max: number) => Math.max(0, Math.min(max, Math.round(Number(v)) || 0));
  const example = useMemo(() => ({ start: num(start, 100_000), perWeek: num(perWeek, 10_000), earnMonths: num(earnMonths, MONTHS), months: MONTHS }), [start, perWeek, earnMonths]);

  const scenarios = useMemo<Scenario[]>(() => {
    const each = rules.period === "weekly" ? "week" : "month";
    const stretch = `${rules.protectLength} ${rules.protectLength === 1 ? rules.protectUnit.slice(0, -1) : rules.protectUnit}`;
    const rate = `${rules.percent}% ${rules.period}`;
    const decayOnly = { ...rules, protectRecent: false, floorEnabled: false };
    const withProtect = { ...rules, protectRecent: true, floorEnabled: false };
    const withBoth = { ...rules, protectRecent: true, floorEnabled: true };
    const now = !enabled ? 0 : rules.protectRecent ? (rules.floorEnabled ? 3 : 2) : rules.floorEnabled ? -1 : 1;
    return [
      { title: "1. No decay", subtitle: "DKP stays forever", points: simulateDecay(example, null), showProtected: false, floor: null },
      { title: `2. ${rate} decay`, subtitle: `The whole balance loses ${rules.percent}% each ${each}`, points: simulateDecay(example, decayOnly), showProtected: false, floor: null },
      { title: `3. Decay, last ${stretch} protected`, subtitle: `DKP earned in the last ${stretch} doesn't decay`, points: simulateDecay(example, withProtect), showProtected: true, floor: null },
      { title: `4. ${stretch} protected, ${fmt(rules.floor)} floor`, subtitle: `No decay at or below ${fmt(rules.floor)} DKP`, points: simulateDecay(example, withBoth), showProtected: true, floor: rules.floor },
    ].map((s, i) => ({ ...s, current: i === now }));
  }, [rules, enabled, example]);

  // One scale for all four, so they compare at a glance.
  const max = Math.max(...scenarios.flatMap((s) => s.points.map((p) => p.balance)), rules.floor, 1);
  const step = niceStep(max);
  const top = Math.ceil(max / step) * step;
  const floorOnly = enabled && rules.floorEnabled && !rules.protectRecent;

  return (
    <div className="decay-charts">
      <h4>What these settings do over two years</h4>
      <p className="small muted">
        An example {who}&apos;s DKP month by month, with no spending. The charts follow the options above as you change them, before you save. The example
        is only for these charts and isn&apos;t saved.
      </p>
      <div className="row decay-example">
        <label>
          Starts with
          <span className="suffix">
            <input type="number" min={0} max={100000} step={1} value={start} onChange={(e) => setStart(e.target.value)} style={{ width: "6rem" }} aria-label="Example starting DKP" />
            DKP
          </span>
        </label>
        <label>
          Earns each week
          <span className="suffix">
            <input type="number" min={0} max={10000} step={1} value={perWeek} onChange={(e) => setPerWeek(e.target.value)} style={{ width: "5rem" }} aria-label="Example DKP earned each week" />
            DKP
          </span>
        </label>
        <label>
          Keeps earning for
          <span className="suffix">
            <input type="number" min={0} max={MONTHS} step={1} value={earnMonths} onChange={(e) => setEarnMonths(e.target.value)} style={{ width: "5rem" }} aria-label="Example months of earning" />
            of {MONTHS} months
          </span>
        </label>
        {PRESETS.map((p) => (
          <button
            key={p.label}
            type="button"
            className="secondary small"
            onClick={() => {
              setStart(p.start);
              setPerWeek(p.perWeek);
              setEarnMonths(p.earnMonths);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div className="decay-grid">
        {scenarios.map((s) => (
          <Chart key={s.title.slice(0, 2)} s={s} top={top} step={step} hover={hover} setHover={setHover} />
        ))}
      </div>
      {floorOnly ? (
        <p className="small muted">Your current settings have the floor without protection for recent DKP, which is none of these four: chart 4 shows the floor together with protection.</p>
      ) : null}
      <details>
        <summary className="small">Show the numbers</summary>
        <table className="decay-table">
          <thead>
            <tr>
              <th>Month</th>
              {scenarios.map((s) => (
                <th key={s.title.slice(0, 2)}>{s.title}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {scenarios[0]!.points.map((p) => (
              <tr key={p.month}>
                <td>{p.month === 0 ? "Start" : p.month}</td>
                {scenarios.map((s) => (
                  <td key={s.title.slice(0, 2)}>{fmt(s.points[p.month]!.balance)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
