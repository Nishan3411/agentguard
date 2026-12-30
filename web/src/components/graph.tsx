"use client";

import { type PointerEvent as Drag, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { type Check, type Effect, fieldLabel, OPS, type Rule, shown, type Step, type Tree } from "@/lib/policy";
import { Icon, Sign } from "./ui";

/* Conditions that must all hold stand in a row; alternatives stand side by side, like switches in a circuit. */
interface Leaf { x: number; y: number; w: number; tree: Tree; path: number[] }
interface Wire { d: string; path: number[]; out?: boolean }
interface Plan { w: number; h: number; leaves: Leaf[]; wires: Wire[] }
const LEAF = { w: 218, h: 50 };
const GAP = 30;
const FAN = 30;
const HEAD = { w: 226, h: 58 };
const X0 = 46;
const END = { w: 168, h: 74 };
const curve = (x1: number, y1: number, x2: number, y2: number) => (y1 === y2 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}C${(x1 + x2) / 2} ${y1} ${(x1 + x2) / 2} ${y2} ${x2} ${y2}`);
const moved = (p: Plan, dx: number, dy: number): Plan => ({
  ...p,
  leaves: p.leaves.map((l) => ({ ...l, x: l.x + dx, y: l.y + dy })),
  wires: p.wires.map((w) => ({ ...w, d: w.d.replace(/([MCH ])(-?[\d.]+)(?: (-?[\d.]+))?/g, (_, c: string, a: string, b?: string) => `${c}${Number(a) + dx}${b === undefined ? "" : ` ${Number(b) + dy}`}`) })),
});

function plan(tree: Tree, path: number[]): Plan {
  if ("field" in tree) return { w: LEAF.w, h: LEAF.h, leaves: [{ x: 0, y: 0, w: LEAF.w, tree, path }], wires: [] };
  if ("not" in tree) {
    const inner = moved(plan(tree.not, [...path, 0]), 62, 0);
    return { w: inner.w + 62, h: inner.h, leaves: [{ x: 0, y: inner.h / 2 - LEAF.h / 2, w: 44, tree, path }, ...inner.leaves], wires: [...inner.wires, { d: curve(44, inner.h / 2, 62, inner.h / 2), path }] };
  }
  const parts = ("all" in tree ? tree.all : tree.any).map((t, i) => plan(t, [...path, i]));
  const out: Plan = { w: 0, h: 0, leaves: [], wires: [] };
  if ("all" in tree) {
    out.h = Math.max(LEAF.h, ...parts.map((p) => p.h));
    parts.forEach((p, i) => {
      const at = moved(p, out.w, (out.h - p.h) / 2);
      if (i) out.wires.push({ d: curve(out.w - GAP, out.h / 2, out.w, out.h / 2), path: [...path, i - 1], out: true });
      out.leaves.push(...at.leaves);
      out.wires.push(...at.wires);
      out.w += p.w + (i < parts.length - 1 ? GAP : 0);
    });
    return out;
  }
  const inner = Math.max(LEAF.w, ...parts.map((p) => p.w));
  out.w = inner + FAN * 2;
  out.h = parts.reduce((n, p) => n + p.h + 10, -10);
  let y = 0;
  parts.forEach((p, i) => {
    const at = moved(p, FAN, y);
    out.leaves.push(...at.leaves);
    out.wires.push(...at.wires, { d: curve(0, out.h / 2, FAN, y + p.h / 2), path: [...path, i] }, { d: curve(FAN + p.w, y + p.h / 2, out.w, out.h / 2), path: [...path, i], out: true });
    y += p.h + 10;
  });
  return out;
}

const ORDER: Effect[] = ["deny", "require_approval", "allow"];
export const END_NAME: Record<Effect, string> = { deny: "Refused", require_approval: "A person decides", allow: "Allowed" };
const find = (c: Check | undefined, path: number[]): Check | undefined => path.reduce<Check | undefined>((n, i) => n?.children?.[i], c);
const state = (r: boolean | null | undefined) => (r === undefined ? undefined : r === null ? "unknown" : r ? "yes" : "no");
const any = (l: string[]) => l.length === 1 && l[0] === "*";
export const scope = (r: Rule): string => [any(r.tools) ? "every tool" : r.tools.join(", "), !any(r.agents) && `only ${r.agents.join(", ")}`, !any(r.tags) && `tagged ${r.tags.join(" or ")}`].filter(Boolean).join("; ");

interface Props {
  rules: Rule[];
  selected: string | null;
  onSelect: (id: string) => void;
  onEffect?: (rule: Rule, effect: Effect) => void;
  trace?: Step[] | null;
  winner?: string | null;
  /** The outcome of a test: which end the request reached. */
  reached?: Effect | null;
}

export function Graph({ rules, selected, onSelect, onEffect, trace, winner, reached }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [room, setRoom] = useState(0);
  const [drag, setDrag] = useState<{ rule: Rule; x: number; y: number; over: Effect | null } | null>(null);
  const map = useMemo(() => {
    const rows: { rule: Rule; y: number; h: number; plan: Plan | null; x: number }[] = [];
    const ends: { effect: Effect; y: number }[] = [];
    let y = 12;
    let widest = 0;
    for (const effect of ORDER) {
      const start = y;
      for (const rule of rules.filter((r) => r.effect === effect)) {
        const inner = rule.when ? plan(rule.when, []) : null;
        const h = Math.max(HEAD.h, inner?.h ?? 0);
        const x = X0 + HEAD.w + (inner ? GAP + inner.w : 0);
        rows.push({ rule, y, h, plan: inner && moved(inner, X0 + HEAD.w + GAP, y + (h - inner.h) / 2), x });
        widest = Math.max(widest, x);
        y += h + 14;
      }
      if (y - start < END.h + 14) y = start + END.h + 14;
      ends.push({ effect, y: (start + y - 14) / 2 });
      y += 16;
    }
    const none = y + 20;
    const end = Math.max(widest + 120, Math.min(room, 1500) - END.w - 14); // use a wide window
    return { rows, ends, end, none, w: end + END.w + 12, h: none + 46 };
  }, [rules, room]);

  const fit = () => box.current && setZoom(Math.max(0.55, Math.min(1, (box.current.clientWidth - 2) / map.w)));
  useLayoutEffect(() => {
    setRoom(box.current?.clientWidth ?? 0);
    fit();
    // Only when the graph first gets its size: a later edit must not move what the reader looks at.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return; // plain scrolling stays plain scrolling
      e.preventDefault();
      setZoom((z) => Math.max(0.4, Math.min(1.6, z * Math.exp(-e.deltaY / 300))));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);
  useEffect(() => {
    const row = map.rows.find((r) => r.rule.id === selected);
    const el = box.current;
    if (!row || !el) return;
    const top = row.y * zoom;
    if (top < el.scrollTop || top + row.h * zoom > el.scrollTop + el.clientHeight) el.scrollTo({ top: top - el.clientHeight / 3, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);

  const at = (e: { clientX: number; clientY: number }) => {
    const el = box.current!;
    const r = el.getBoundingClientRect();
    return { x: (e.clientX - r.left + el.scrollLeft) / zoom, y: (e.clientY - r.top + el.scrollTop) / zoom };
  };
  const hit = (p: { x: number; y: number }) => map.ends.find((n) => p.x > map.end - 30 && Math.abs(p.y - n.y) < END.h * 0.7)?.effect ?? null;
  /** Dragging the empty ground moves the view. */
  const ground = (e: Drag<HTMLDivElement>) => {
    if (e.pointerType === "touch" || e.button || (e.target as HTMLElement).closest("button")) return;
    const el = box.current!;
    const from = { x: e.clientX + el.scrollLeft, y: e.clientY + el.scrollTop };
    const go = (m: PointerEvent) => el.scrollTo(from.x - m.clientX, from.y - m.clientY);
    const stop = () => {
      removeEventListener("pointermove", go);
      removeEventListener("pointerup", stop);
    };
    addEventListener("pointermove", go);
    addEventListener("pointerup", stop);
  };
  const steps = new Map(trace?.map((s) => [s.rule, s]));
  const tested = Boolean(trace);

  return (
    <div className="graph-wrap">
      <div className="graph" ref={box} onPointerDown={ground} data-tested={tested ? "" : undefined} data-drag={drag ? "" : undefined} role="group" aria-label="Rules as a graph. Each rule is a button that opens it below. The list view has the same content as text.">
        <div style={{ width: map.w * zoom, height: map.h * zoom, overflow: "hidden" }}>
          <div className="plane" style={{ width: map.w, height: map.h, transform: `scale(${zoom})` }}>
            <svg width={map.w} height={map.h} aria-hidden="true">
              <path className="trunk" d={`M14 20V${map.none}H${map.end}`} />
              {map.rows.map((r) => {
                const y = r.y + r.h / 2;
                const step = steps.get(r.rule.id);
                const end = map.ends.find((n) => n.effect === r.rule.effect)!;
                const group = map.rows.filter((x) => x.rule.effect === r.rule.effect);
                const land = end.y + (group.indexOf(r) - (group.length - 1) / 2) * Math.min(9, 44 / group.length);
                const applies = tested ? (step && !step.skipped ? "yes" : "no") : undefined;
                const through = tested ? (step?.matched ? "yes" : "no") : undefined;
                return (
                  <g key={r.rule.id} className={r.rule.effect} data-sel={r.rule.id === selected ? "" : undefined} data-win={r.rule.id === winner ? "" : undefined}>
                    <path d={curve(14, y, X0, y)} data-s={applies} />
                    {r.plan && <path d={curve(X0 + HEAD.w, y, X0 + HEAD.w + GAP, y)} data-s={applies} />}
                    {r.plan?.wires.map((w, i) => (
                      <path key={i} d={w.d} data-s={tested ? (w.out ? state(find(step?.conditions, w.path)?.result) ?? "no" : applies) : undefined} />
                    ))}
                    <path className="last" d={curve(r.x, y, map.end - 1, land)} data-s={through} />
                  </g>
                );
              })}
              {drag && <path className={`pull ${drag.over ?? drag.rule.effect}`} d={curve(map.rows.find((r) => r.rule.id === drag.rule.id)?.x ?? 0, (() => { const r = map.rows.find((x) => x.rule.id === drag.rule.id); return r ? r.y + r.h / 2 : 0; })(), drag.x, drag.y)} />}
            </svg>
            <span className="source" style={{ top: 0 }} aria-hidden="true" />
            {map.rows.map((r) => {
              const step = steps.get(r.rule.id);
              const y = r.y + r.h / 2;
              return (
                <div key={r.rule.id} data-sel={r.rule.id === selected ? "" : undefined} data-win={r.rule.id === winner ? "" : undefined}>
                  <button type="button" className="rule-head" style={{ left: X0, top: y - HEAD.h / 2, width: HEAD.w, height: HEAD.h }} aria-pressed={r.rule.id === selected} data-s={tested ? (step?.skipped ? "no" : "yes") : undefined} onClick={() => onSelect(r.rule.id)} title={r.rule.reason}>
                    <b>{r.rule.id}</b>
                    <span>{scope(r.rule)}</span>
                    <span className="sr">
                      {END_NAME[r.rule.effect]}. {r.rule.reason}
                    </span>
                  </button>
                  {r.plan?.leaves.map((l, i) => {
                    const got = tested ? state(find(step?.conditions, l.path)?.result) ?? "skip" : undefined;
                    return (
                      <button key={i} type="button" tabIndex={-1} className={"field" in l.tree ? "cond-node" : "cond-node not"} style={{ left: l.x, top: l.y, width: l.w, height: LEAF.h }} data-s={got} onClick={() => onSelect(r.rule.id)}>
                        {"field" in l.tree ? (
                          <>
                            <span>{fieldLabel(l.tree.field)}</span>
                            <b>
                              {OPS[l.tree.op] ?? l.tree.op} {l.tree.op === "exists" ? "" : shown(l.tree.value).replaceAll("_", " ").replace("$internal domains", "our domains")}
                            </b>
                          </>
                        ) : (
                          <b>not</b>
                        )}
                      </button>
                    );
                  })}
                  {onEffect && (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-hidden="true"
                      className={`port ${r.rule.effect}`}
                      style={{ left: r.x + 6, top: y - 13 }}
                      title="Drag to another outcome"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        onSelect(r.rule.id);
                        setDrag({ rule: r.rule, ...at(e), over: null });
                      }}
                      onPointerMove={(e) => {
                        if (!drag) return;
                        const p = at(e);
                        setDrag({ ...drag, ...p, over: hit(p) });
                      }}
                      onPointerUp={() => {
                        if (drag?.over && drag.over !== drag.rule.effect) onEffect(drag.rule, drag.over);
                        setDrag(null);
                      }}
                      onPointerCancel={() => setDrag(null)}
                    />
                  )}
                </div>
              );
            })}
            {map.ends.map((n) => (
              <div key={n.effect} className={`end ${n.effect}`} style={{ left: map.end, top: n.y - END.h / 2, width: END.w, height: END.h }} data-over={drag?.over === n.effect ? "" : undefined} data-hit={reached === n.effect && winner ? "" : undefined}>
                <Sign decision={n.effect} size={24} />
                {END_NAME[n.effect]}
              </div>
            ))}
            <div className="end none" style={{ left: map.end, top: map.none - 22, width: END.w, height: 44 }} data-hit={reached === "deny" && !winner ? "" : undefined}>
              <Sign decision="deny" size={18} />
              No rule: refused
            </div>
          </div>
        </div>
      </div>
      <div className="zoom" role="group" aria-label="Zoom">
        <button onClick={() => setZoom((z) => Math.max(0.4, z / 1.2))} aria-label="Smaller">
          <Icon d="M5 12h14" />
        </button>
        <button onClick={fit}>Fit</button>
        <button onClick={() => setZoom((z) => Math.min(1.6, z * 1.2))} aria-label="Larger">
          <Icon d="M5 12h14M12 5v14" />
        </button>
      </div>
    </div>
  );
}
