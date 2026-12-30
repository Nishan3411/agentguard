"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import attempts from "@/data/attempts.json";
import { Sign, WORD, type Decision } from "./verdict";

const THROUGH = attempts.filter((a) => a.decision === "allow").length;

/** Every known way around the gateway as one tile. The open ones are holes. */
export function Wall() {
  const [pick, setPick] = useState(attempts.findIndex((a) => a.decision === "allow")), [cols, setCols] = useState(13);
  const grid = useRef<HTMLDivElement>(null), a = attempts[pick]!;
  useEffect(() => { const e = grid.current!, o = new ResizeObserver(() => setCols(e.clientWidth < 560 ? 7 : 11)); o.observe(e); return () => o.disconnect(); }, []);
  const key = (e: React.KeyboardEvent) => {
    const d = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key]; if (!d) return; e.preventDefault();
    const n = Math.max(0, Math.min(attempts.length - 1, pick + d)); setPick(n); (grid.current!.children[n] as HTMLElement).focus();
  };
  const rows = Math.ceil(attempts.length / cols), w = 100 / (cols + 0.5);
  return (
    <section className="wall" id="wall" aria-labelledby="wall-title">
      <header><h2 id="wall-title">{attempts.length} ways around it. {THROUGH} still work.</h2><p>The project keeps a list of attacks on itself and runs it on every change. Filled tiles held. Open tiles are known gaps in the default policy.</p></header>
      <div className="wall-body">
        <div className="hexes" ref={grid} role="group" aria-label="Attempts" onKeyDown={key} style={{ aspectRatio: `${cols + 0.5} / ${(rows - 1) * 0.866 + 1.155}` }}>
          {attempts.map((x, i) => { const r = Math.floor(i / cols), c = i % cols; return <button type="button" key={i} tabIndex={i === pick ? 0 : -1} data-d={x.decision} aria-pressed={i === pick} aria-label={`${x.group}: ${x.name}. ${x.decision === "allow" ? "Got through" : WORD[x.decision as Decision]}`} onClick={() => setPick(i)} onPointerEnter={(e) => { if (e.pointerType === "mouse") setPick(i); }}
            style={{ width: `${w}%`, left: `${(c + (r % 2 ? 0.5 : 0)) * w}%`, top: `${((r * 0.866) / ((rows - 1) * 0.866 + 1.155)) * 100}%` }}><i /></button>; })}
        </div>
        <div className="wall-detail" aria-live="polite">
          <p className="soft">{a.group}</p><h3>{a.name}</h3><pre className="mono">{a.sent}</pre>
          <p className="wall-out" data-d={a.decision === "allow" ? "hole" : a.decision}><Sign d={a.decision as Decision} size={22} /><b>{a.decision === "allow" ? "Got through" : WORD[a.decision as Decision]}</b></p>
          <p>{a.decision === "allow" ? "Nothing in the default policy or the detectors stops this." : a.reason}</p>
        </div>
      </div>
      <p className="fine">The list was written together with the code. It shows which gaps are known, not how often a real attacker would succeed. <Link href="/threats/">Read the full catalogue</Link></p>
    </section>
  );
}
