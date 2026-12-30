"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import { useShell } from "@/components/shell";
import { when } from "@/components/table";
import { DECISIONS, Head, Load, SplitBar, WORD } from "@/components/ui";
import { useApi } from "@/lib/api";
import { span } from "@/lib/format";
import { useStored } from "@/lib/state";
import type { Analytics, Decision, Point } from "@/lib/types";

const RANGES: [number, string][] = [[24, "24 hours"], [168, "7 days"], [720, "30 days"]];
type Split = Record<Decision, number>;
const sum = (s?: Split) => (s ? s.allow + s.deny + s.require_approval : 0);

export default function Risk() {
  const [hours, setHours] = useStored("ag-risk-range", 168);
  const data = useApi<Analytics>(`/analytics?hours=${hours}`, ["action", "approval"]);
  return (
    <>
      <Head
        title="Risk"
        end={
          <div className="seg" role="group" aria-label="Time range">
            {RANGES.map(([h, name]) => (
              <button key={h} aria-pressed={h === hours} onClick={() => setHours(h)}>
                {name}
              </button>
            ))}
          </div>
        }
      >
        Where agents came close to doing harm, and how fast people answered.
      </Head>
      <Load from={data}>
        {(d) =>
          !d.total ? (
            <div className="panel empty">
              <strong>No actions in this time</strong>Choose a longer range.
            </div>
          ) : (
            <>
              <section className="panel">
                <header>
                  <h2>Injection score of each action</h2>
                  <span className="soft">
                    {sum(d.injection.medium) + sum(d.injection.high)} of {d.total} reached medium or high
                  </span>
                </header>
                <Scores points={d.points} hours={d.hours} until={d.until} />
                <p className="note">
                  The score comes from phrase rules and a small classifier. It misses attacks, above all ones that quote ordinary text, so read a low score as “nothing obvious” and not as “safe”. It can only make a decision stricter. Permissions and rules do the protecting.
                </p>
              </section>
              <div className="cols">
                <section className="panel flush">
                  <header>
                    <h2>By agent</h2>
                  </header>
                  <Splits rows={d.agents.map((a) => ({ name: a.name, of: a, href: `/activity/?agent=${encodeURIComponent(a.name)}` }))} head="Agent" />
                </section>
                <section className="panel flush">
                  <header>
                    <h2>By marking of the content</h2>
                  </header>
                  <Splits rows={(["restricted", "confidential", "internal", "public"] as const).filter((l) => d.labels[l]).map((l) => ({ name: l, of: d.labels[l]! }))} head="Marking" />
                </section>
              </div>
              <Answers data={d.approvals} />
            </>
          )
        }
      </Load>
    </>
  );
}

const H = 230;
const L = 44;
function Scores({ points, hours, until }: { points: Point[]; hours: number; until: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<Point | null>(null);
  const { open } = useShell();
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const size = new ResizeObserver(() => setWidth(el.clientWidth));
    size.observe(el);
    return () => size.disconnect();
  }, []);
  const x = (p: Point) => L + ((p.ts - (until - hours * 3600)) / (hours * 3600)) * (width - L - 8);
  const y = (v: number) => 12 + (1 - v) * (H - 40);
  const top = [...points].sort((a, b) => b.score - a.score).filter((p) => p.score >= 0.2).slice(0, 8);
  const days = hours > 24 ? Math.round(hours / 24) : 0;
  return (
    <>
      <div className="scores" ref={box} onPointerLeave={() => setAt(null)}>
        <svg width={width || "100%"} height={H} role="img" aria-label={`Injection score from 0 to 1 for ${points.length} actions over time. The highest are listed below.`}>
          <rect x={L} y={y(1)} width={Math.max(0, width - L - 8)} height={y(0.8) - y(1)} className="high" />
          <rect x={L} y={y(0.8)} width={Math.max(0, width - L - 8)} height={y(0.5) - y(0.8)} className="medium" />
          {[0, 0.5, 0.8, 1].map((v) => (
            <g key={v}>
              <line x1={L} x2={width - 8} y1={y(v)} y2={y(v)} />
              <text x={L - 8} y={y(v) + 4} textAnchor="end">{v}</text>
            </g>
          ))}
          <text x={L + 8} y={y(0.8) - 6}>high from 0.8</text>
          <text x={L + 8} y={y(0.5) - 6}>medium from 0.5</text>
          <text x={L} y={H - 6}>{days ? `${days} days ago` : `${hours} hours ago`}</text>
          <text x={width - 8} y={H - 6} textAnchor="end">now</text>
          {width > 0 && points.map((p) => <circle key={p.id} cx={x(p)} cy={y(p.score)} r={p === at ? 7 : p.score >= 0.5 ? 5.5 : 3.5} className={p.decision} onPointerEnter={() => setAt(p)} onClick={() => open(p.id)} />)}
        </svg>
        {at && (
          <div className="tip" style={{ left: Math.max(0, Math.min(width - 240, x(at) - 120)), top: Math.min(H - 90, y(at.score) + 14) }}>
            <b>{at.tool}</b>
            {at.agent}, {when(at.ts)}
            <span className="soft">score {at.score.toFixed(2)}, {WORD[at.decision].toLowerCase()}</span>
          </div>
        )}
      </div>
      <div className="legend">
        {DECISIONS.map((d) => (
          <span key={d}>
            <i className={`dot ${d}`} /> {WORD[d]}
          </span>
        ))}
      </div>
      {top.length > 0 && (
        <details>
          <summary>The {top.length} highest scores</summary>
          <table>
            <thead>
              <tr>
                <th className="num">Score</th>
                <th>Action</th>
                <th>Outcome</th>
                <th>Time</th>
              </tr>
            </thead>
            <tbody>
              {top.map((p) => (
                <tr key={p.id}>
                  <td className="num">{p.score.toFixed(2)}</td>
                  <td>
                    <button className="link" onClick={() => open(p.id)}>{p.tool}</button>
                    <div className="soft small">{p.agent}</div>
                  </td>
                  <td>{WORD[p.decision]}</td>
                  <td className="nowrap">{when(p.ts)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </>
  );
}

function Splits({ rows, head }: { rows: { name: string; of: Split; href?: string }[]; head: string }) {
  const max = Math.max(1, ...rows.map((r) => sum(r.of)));
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            <th>{head}</th>
            <th className="hide-sm" style={{ width: "38%" }}><span className="sr">Share</span></th>
            {DECISIONS.map((d) => <th key={d} className="num">{WORD[d]}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name}>
              <td>{r.href ? <Link href={r.href}>{r.name}</Link> : r.name}</td>
              <td className="hide-sm" style={{ verticalAlign: "middle" }}><SplitBar of={r.of} max={max} /></td>
              {DECISIONS.map((d) => <td key={d} className="num">{r.of[d]}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const ENDS: [string, string][] = [["consumed", "approved and used"], ["approved", "approved, not used yet"], ["rejected", "rejected"], ["expired", "ran out of time"], ["cancelled", "withdrawn by the agent"], ["pending", "still waiting"]];
function Answers({ data }: { data: Analytics["approvals"] }) {
  const total = Object.values(data.status).reduce((a, b) => a + b, 0);
  return (
    <section className="panel">
      <h2>How people answered</h2>
      {!total ? (
        <p className="soft">No request was held in this time.</p>
      ) : (
        <div className="answers">
          <dl className="facts">
            <div><dt>Median time to answer</dt><dd className="big">{data.median_seconds === null ? "none yet" : span(data.median_seconds)}</dd></div>
            <div><dt>Slowest answer</dt><dd className="big">{data.slowest_seconds === null ? "none yet" : span(data.slowest_seconds)}</dd></div>
          </dl>
          <ul>
            {ENDS.filter(([k]) => data.status[k]).map(([k, name]) => (
              <li key={k}>
                <b className="num">{data.status[k]}</b> <span>{name}</span>
                <i style={{ width: `${(data.status[k]! / total) * 100}%` }} className={k} aria-hidden="true" />
              </li>
            ))}
          </ul>
          <table>
            <thead><tr><th>Person</th><th className="num">Approved</th><th className="num">Rejected</th></tr></thead>
            <tbody>{data.people.map((p) => <tr key={p.name}><td>{p.name}</td><td className="num">{p.approved}</td><td className="num">{p.rejected}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
