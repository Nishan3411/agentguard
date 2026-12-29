"use client";

import { useState } from "react";

import type { Decision, Overview } from "@/lib/types";

const SERIES: { key: Decision; label: string; color: string }[] = [
  { key: "allow", label: "Allowed", color: "var(--allow)" },
  { key: "require_approval", label: "Held", color: "var(--hold)" },
  { key: "deny", label: "Denied", color: "var(--deny)" },
];
const W = 760;
const H = 190;
const PAD = { left: 40, right: 4, top: 10, bottom: 24 };

function niceMax(value: number): number {
  if (value <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 4, 5, 8, 10].map((m) => m * step).find((m) => m >= value) ?? value;
}

const hour = (ts: number) => new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });

export function DecisionChart({ buckets }: { buckets: Overview["buckets"] }) {
  const [over, setOver] = useState<number | null>(null);
  const totals = buckets.map((b) => b.allow + b.require_approval + b.deny);
  const max = niceMax(Math.max(...totals));
  const plot = H - PAD.top - PAD.bottom;
  const band = (W - PAD.left - PAD.right) / buckets.length;
  const bar = Math.min(24, band - 6);
  const picked = over === null ? undefined : buckets[over];

  return (
    <div className="chart stack" style={{ position: "relative" }}>
      <div className="legend">
        {SERIES.map((s) => (
          <span key={s.key}>
            <i style={{ background: s.color }} />
            {s.label}
          </span>
        ))}
      </div>
      <div style={{ position: "relative" }} onMouseLeave={() => setOver(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Decisions per hour over the last 24 hours. The table below has the same numbers.">
          {[0, 0.5, 1].map((f) => {
            const y = PAD.top + plot * (1 - f);
            return (
              <g key={f}>
                <line x1={PAD.left} x2={W - PAD.right} y1={y} y2={y} stroke={f ? "#dde5db" : "var(--rule-strong)"} />
                <text x={PAD.left - 8} y={y + 4} textAnchor="end">
                  {max * f}
                </text>
              </g>
            );
          })}
          {buckets.map((b, i) => {
            const x = PAD.left + i * band + (band - bar) / 2;
            const parts = SERIES.filter((s) => b[s.key] > 0);
            let y = PAD.top + plot;
            return (
              <g key={b.start}>
                {parts.map((s, j) => {
                  const h = Math.max(3, (b[s.key] / max) * plot);
                  y -= h;
                  const gap = j > 0 ? 2 : 0; // surface gap between segments
                  const last = j === parts.length - 1;
                  const r = last ? Math.min(4, h) : 0;
                  const height = h - gap;
                  return (
                    <path
                      key={s.key}
                      fill={s.color}
                      d={`M${x} ${y + height}V${y + r}q0 ${-r} ${r} ${-r}H${x + bar - r}q${r} 0 ${r} ${r}V${y + height}Z`}
                    />
                  );
                })}
                <rect
                  className="band"
                  x={PAD.left + i * band}
                  y={PAD.top}
                  width={band}
                  height={plot}
                  onMouseEnter={() => setOver(i)}
                />
                {i % 4 === 0 && (
                  <text className={i % 8 === 4 ? undefined : "minor"} x={PAD.left + i * band + band / 2} y={H - 6} textAnchor="middle">
                    {hour(b.start)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {picked && over !== null && (
          <div className="tip num" style={{ left: `${((PAD.left + (over + 0.5) * band) / W) * 100}%`, top: 0 }}>
            {hour(picked.start)} to {hour(picked.start + 3600)}
            {SERIES.map((s) => (
              <div key={s.key}>
                {s.label}: {picked[s.key]}
              </div>
            ))}
          </div>
        )}
      </div>
      <details>
        <summary className="small">Show as a table</summary>
        <div className="scroll">
          <table className="num">
            <thead>
              <tr>
                <th>Hour from</th>
                {SERIES.map((s) => (
                  <th key={s.key}>{s.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {buckets
                .filter((_, i) => totals[i])
                .map((b) => (
                  <tr key={b.start}>
                    <td>{hour(b.start)}</td>
                    {SERIES.map((s) => (
                      <td key={s.key}>{b[s.key]}</td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
