"use client";

import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";

import type { Decision, Point } from "@/lib/types";
import { useShell } from "./shell";
import { when } from "./table";
import { DECISIONS, Sign, WORD } from "./ui";

const H = 330;
const HOLD = 92; // height of the band in the middle, where requests wait
const TOP = 18;
const FOOT = 28;
const hex = (x: number, y: number, w: number, h: number) =>
  `M${x - w / 4} ${y - h / 2}h${w / 2}l${w / 4} ${h / 2}l${-w / 4} ${h / 2}h${-w / 2}l${-w / 4} ${-h / 2}z`;
const TICKS: Record<number, [step: number, format: Intl.DateTimeFormatOptions]> = {
  1: [600, { hour: "2-digit", minute: "2-digit", hour12: false }],
  24: [10800, { hour: "2-digit", minute: "2-digit", hour12: false }],
  168: [86400, { weekday: "short", day: "numeric" }],
};

/** Every action once: above the line it went through, on the line a person decides, below it was refused. */
export function Boundary({ points, hours, until }: { points: Point[]; hours: number; until: number }) {
  const { open } = useShell();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  const [focus, setFocus] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = new ResizeObserver(() => setWidth(el.clientWidth));
    size.observe(el);
    return () => size.disconnect();
  }, []);

  const drawn = useMemo(() => {
    if (!width) return null;
    const from = until - hours * 3600;
    const cell = width < 600 ? 11 : 14;
    const count = Math.max(1, Math.floor(width / cell));
    const step = width / count;
    const sorted = [...points].sort((a, b) => a.ts - b.ts);
    const stacks = Array.from({ length: count }, (): Record<Decision, number> => ({ allow: 0, require_approval: 0, deny: 0 }));
    const placed = sorted.map((p) => {
      const col = Math.min(count - 1, Math.max(0, Math.floor(((p.ts - from) / (hours * 3600)) * count)));
      return { p, col, n: stacks[col]![p.decision]++ };
    });
    const most = (d: Decision) => Math.max(1, ...stacks.map((s) => s[d]));
    const line = TOP + (H - TOP - FOOT - HOLD) * 0.6; // more goes through than is refused, usually
    const low = line + HOLD;
    const unit: Record<Decision, number> = {
      allow: Math.min(13, (line - TOP - 6) / most("allow")),
      require_approval: Math.min(13, (HOLD - 14) / most("require_approval")),
      deny: Math.min(13, (H - FOOT - low - 6) / most("deny")),
    };
    const marks = placed.map(({ p, col, n }) => {
      const u = unit[p.decision];
      const x = (col + 0.5) * step;
      const held = stacks[col]!.require_approval;
      const y = p.decision === "allow" ? line - 5 - u * (n + 0.5) : p.decision === "deny" ? low + 5 + u * (n + 0.5) : line + HOLD / 2 + (n - (held - 1) / 2) * u;
      return { p, x, y, d: hex(x, y, Math.min(step - 1.5, 13), Math.max(2, u - 1.8)) };
    });
    const [gap, format] = TICKS[hours] ?? TICKS[24]!;
    const ticks: { x: number; text: string }[] = [];
    const zone = new Date(until * 1000).getTimezoneOffset() * 60;
    const every = width < 600 && hours !== 1 ? gap * 2 : gap;
    for (let t = Math.ceil((from - zone) / every) * every + zone; t < until; t += every) {
      const x = ((t - from) / (hours * 3600)) * width;
      if (x > 24 && x < width - 30) ticks.push({ x, text: new Date(t * 1000).toLocaleString([], format) });
    }
    return { marks, line, low, ticks };
  }, [points, width, hours, until]);

  const picked = at === null ? undefined : drawn?.marks[at];
  const keys = (e: KeyboardEvent) => {
    if (!drawn?.marks.length) return;
    const last = drawn.marks.length - 1;
    const now = at ?? last + 1;
    const next = { ArrowRight: now + 1, ArrowLeft: now - 1, Home: 0, End: last }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      setAt(Math.max(0, Math.min(last, next)));
    } else if (e.key === "Enter" && picked) {
      e.preventDefault();
      open(picked.p.id);
    }
  };
  return (
    <div
      className="boundary"
      ref={box}
      tabIndex={0}
      role="group"
      aria-label={`${points.length} actions over time. Arrow keys move from action to action, Enter opens one. The table below has the same numbers.`}
      onKeyDown={keys}
      onFocus={() => setFocus(true)}
      onBlur={() => {
        setFocus(false);
        setAt(null);
      }}
      onPointerLeave={() => !focus && setAt(null)}
    >
      <svg width={width || "100%"} height={H} aria-hidden="true">
        {drawn && (
          <>
            <rect x={0} y={drawn.line} width={width} height={HOLD} className="band" />
            <line x1={0} x2={width} y1={drawn.line} y2={drawn.line} />
            <line x1={0} x2={width} y1={drawn.low} y2={drawn.low} />
            {drawn.ticks.map((t) => (
              <g key={t.x}>
                <line className="tick" x1={t.x} x2={t.x} y1={H - FOOT} y2={H - FOOT + 5} />
                <text x={t.x} y={H - 6} textAnchor="middle">
                  {t.text}
                </text>
              </g>
            ))}
            {drawn.marks.map((m, i) => (
              <path key={m.p.id} d={m.d} className={m.p.decision} data-on={i === at ? "" : undefined} onPointerEnter={() => setAt(i)} onClick={() => open(m.p.id)} />
            ))}
          </>
        )}
      </svg>
      {picked && (
        <div className="tip" style={{ left: Math.max(4, Math.min(width - 244, picked.x - 120)), top: picked.y > H / 2 ? picked.y - 104 : picked.y + 16 }}>
          <b className="row" style={{ gap: 7 }}>
            <Sign decision={picked.p.decision} /> {picked.p.tool}
          </b>
          {picked.p.agent}, {when(picked.p.ts)}
          <span className="soft">{WORD[picked.p.decision]} by {picked.p.rule_id ?? picked.p.layer.replaceAll("_", " ")}</span>
        </div>
      )}
      <span className="sr" aria-live="polite">
        {focus && picked && at !== null && `${at + 1} of ${points.length}: ${picked.p.tool} by ${picked.p.agent}, ${WORD[picked.p.decision]}, ${when(picked.p.ts)}`}
      </span>
    </div>
  );
}

/** The same numbers as text. */
export function BoundaryTable({ points, hours, until }: { points: Point[]; hours: number; until: number }) {
  const size = hours <= 1 ? 600 : hours <= 24 ? 3600 : 86400;
  const zone = new Date(until * 1000).getTimezoneOffset() * 60;
  const rows = new Map<number, Record<Decision, number>>();
  for (const p of points) {
    const start = Math.floor((p.ts - zone) / size) * size + zone;
    const row = rows.get(start) ?? { allow: 0, require_approval: 0, deny: 0 };
    row[p.decision]++;
    rows.set(start, row);
  }
  return (
    <details>
      <summary>The same as a table</summary>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th>From</th>
              {DECISIONS.map((d) => (
                <th key={d} className="num">
                  {WORD[d]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...rows].sort((a, b) => b[0] - a[0]).map(([start, row]) => (
              <tr key={start}>
                <td>{new Date(start * 1000).toLocaleString([], size === 86400 ? { weekday: "long", month: "short", day: "numeric" } : { weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false })}</td>
                {DECISIONS.map((d) => (
                  <td key={d} className="num">
                    {row[d]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
