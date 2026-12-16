"use client";

import { useMemo, useState } from "react";

export interface PieDatum {
  label: string;
  value: number;
}

// Categorical slots, stepped for the dark surface (validated: CVD and contrast pass on #182029).
// Assigned in this fixed order by rank; anything past the 7th folds into "Other" in neutral gray.
const COLORS = ["#338ced", "#e76624", "#00a888", "#d28e05", "#e24d8b", "#0aac23", "#9887ef"];
const OTHER_COLOR = "#5c6b7a";
const MAX_SLICES = COLORS.length;

const SIZE = 220;
const R = 96;
const C = SIZE / 2;
const POP = 6;

interface Slice {
  label: string;
  value: number;
  color: string;
  start: number;
  end: number;
  /** For "Other": what it folds together. */
  members?: PieDatum[];
}

function point(angle: number, r: number) {
  // 0 rad = 12 o'clock, clockwise.
  return [C + r * Math.sin(angle), C - r * Math.cos(angle)] as const;
}

function arcPath(s: Slice) {
  const [x0, y0] = point(s.start, R);
  const [x1, y1] = point(s.end, R);
  const large = s.end - s.start > Math.PI ? 1 : 0;
  return `M${C},${C} L${x0},${y0} A${R},${R} 0 ${large} 1 ${x1},${y1} Z`;
}

const pct = (v: number, total: number) => {
  const p = (v / total) * 100;
  return p >= 10 || p === 0 ? `${Math.round(p)}%` : `${p.toFixed(1)}%`;
};

/**
 * A pie with a legend. Hovering or focusing a slice or its legend row lifts that
 * slice, dims the rest, and shows its count and share. The legend lists every
 * figure, so nothing depends on hover.
 */
export function PieChart({ title, data, unit = "characters", emptyText }: { title: string; data: PieDatum[]; unit?: string; emptyText: string }) {
  const [active, setActive] = useState<number | null>(null);
  const [tip, setTip] = useState<{ x: number; y: number } | null>(null);

  const { slices, total } = useMemo(() => {
    const sorted = data.filter((d) => d.value > 0).sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
    const total = sorted.reduce((n, d) => n + d.value, 0);
    // Only fold when it saves at least two slices; one "Other" for one item is pointless.
    const fold = sorted.length > MAX_SLICES + 1;
    const head = fold ? sorted.slice(0, MAX_SLICES) : sorted;
    const tail = fold ? sorted.slice(MAX_SLICES) : [];
    const items: Omit<Slice, "start" | "end">[] = head.map((d, i) => ({ ...d, color: COLORS[i] ?? OTHER_COLOR }));
    if (tail.length) items.push({ label: "Other", value: tail.reduce((n, d) => n + d.value, 0), color: OTHER_COLOR, members: tail });
    let a = 0;
    const slices = items.map((s) => {
      const start = a;
      a += (s.value / total) * Math.PI * 2;
      return { ...s, start, end: a };
    });
    return { slices, total };
  }, [data]);

  if (!total) {
    return (
      <div className="pie-card">
        <h3>{title}</h3>
        <p className="muted small">{emptyText}</p>
      </div>
    );
  }

  const cur = active !== null ? slices[active] : null;

  return (
    <div className="pie-card">
      <h3>{title}</h3>
      <div className="pie-body">
        <div className="pie-wrap" onPointerLeave={() => { setActive(null); setTip(null); }}>
          <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`${title}: ${slices.map((s) => `${s.label} ${s.value}`).join(", ")}`}>
            {slices.map((s, i) => {
              const mid = (s.start + s.end) / 2;
              const lift = active === i ? POP : 0;
              const dx = lift * Math.sin(mid);
              const dy = -lift * Math.cos(mid);
              const share = (s.end - s.start) / (Math.PI * 2);
              const [lx, ly] = point(mid, R * 0.64);
              return (
                <g
                  key={s.label}
                  className={`pie-slice${active !== null && active !== i ? " dim" : ""}`}
                  style={{ transform: `translate(${dx}px, ${dy}px)` }}
                  tabIndex={0}
                  aria-label={`${s.label}: ${s.value} ${unit}, ${pct(s.value, total)}`}
                  onPointerMove={(e) => {
                    setActive(i);
                    const box = (e.currentTarget.ownerSVGElement?.parentElement as HTMLElement).getBoundingClientRect();
                    setTip({ x: e.clientX - box.left, y: e.clientY - box.top });
                  }}
                  onFocus={() => { setActive(i); setTip({ x: C + (R + 10) * Math.sin(mid), y: C - (R + 10) * Math.cos(mid) }); }}
                  onBlur={() => { setActive(null); setTip(null); }}
                >
                  {slices.length === 1 ? (
                    <circle cx={C} cy={C} r={R} fill={s.color} />
                  ) : (
                    <path d={arcPath(s)} fill={s.color} />
                  )}
                  {share >= 0.08 ? (
                    <text x={slices.length === 1 ? C : lx} y={slices.length === 1 ? C : ly} className="pie-pct" textAnchor="middle" dominantBaseline="central">
                      {pct(s.value, total)}
                    </text>
                  ) : null}
                </g>
              );
            })}
          </svg>
          {cur && tip ? (
            <div className="pie-tip" style={{ left: tip.x, top: tip.y }} role="status">
              <strong>{cur.value}</strong> <span className="muted">{unit} · {pct(cur.value, total)}</span>
              <div className="pie-tip-name">
                <span className="key" style={{ background: cur.color }} />
                {cur.label}
              </div>
              {cur.members ? (
                <div className="muted small">
                  {cur.members.map((m) => `${m.label} ${m.value}`).join(", ")}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <ul className="pie-legend">
          {slices.map((s, i) => (
            <li
              key={s.label}
              className={active === i ? "on" : active !== null ? "dim" : undefined}
              onPointerEnter={() => { setActive(i); setTip(null); }}
              onPointerLeave={() => setActive(null)}
              title={s.members ? s.members.map((m) => `${m.label} ${m.value}`).join(", ") : undefined}
            >
              <span className="swatch" style={{ background: s.color }} />
              <span className="name">{s.label}</span>
              <span className="val">{s.value}</span>
              <span className="muted share">{pct(s.value, total)}</span>
            </li>
          ))}
        </ul>
      </div>
      <p className="muted small pie-foot">{total} {unit}</p>
    </div>
  );
}
