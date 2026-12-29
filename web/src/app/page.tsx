"use client";

import Link from "next/link";
import { useState } from "react";

import { DecisionChart } from "@/components/chart";
import { useCan } from "@/components/shell";
import { Dialog, Load, Mark, SignalTags } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { clock, decidedBy } from "@/lib/format";
import type { ActionRow, Overview } from "@/lib/types";

export default function Home() {
  const overview = useApi<Overview>("/overview", ["action", "approval", "lockdown", "policy", "agents"]);
  const recent = useApi<{ items: ActionRow[] }>("/actions?limit=12", ["action", "approval"]);
  const admin = useCan("admin");
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function lock() {
    try {
      await api("/lockdown", "POST", { on: true });
      setConfirm(false);
      overview.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Overview</h1>
          <p>What agents asked to do in the last 24 hours, and what was decided.</p>
        </div>
        {admin && overview.data && !overview.data.lockdown && (
          <button className="danger" onClick={() => setConfirm(true)}>
            Start lockdown
          </button>
        )}
      </div>
      <Load from={overview}>
        {(o) => (
          <>
            <section className="sheet figures num" aria-label="Totals">
              <div className="figure">
                <Mark decision="allow" />
                <strong>{o.counts.allow.toLocaleString()}</strong>
              </div>
              <div className="figure">
                <Mark decision="require_approval" />
                <strong>{o.counts.require_approval.toLocaleString()}</strong>
              </div>
              <div className="figure">
                <Mark decision="deny" />
                <strong>{o.counts.deny.toLocaleString()}</strong>
              </div>
              <div className="figure">
                <span style={{ fontWeight: 600, fontSize: 14 }}>Waiting now</span>
                <strong>{o.pending}</strong>
                {o.pending > 0 && <Link href="/approvals/">Review requests</Link>}
              </div>
            </section>
            <div className="cols wide">
              <section className="sheet">
                <header>
                  <h2>Decisions per hour</h2>
                </header>
                <div className="pad">
                  <DecisionChart buckets={o.buckets} />
                </div>
              </section>
              <section className="sheet">
                <header>
                  <h2>Why actions were stopped</h2>
                </header>
                {o.top_reasons.length ? (
                  <table>
                    <tbody>
                      {o.top_reasons.map((r) => (
                        <tr key={`${r.layer}${r.rule_id}${r.decision}`}>
                          <td className="num" style={{ fontWeight: 600 }}>
                            {r.n}
                          </td>
                          <td className="wrap">
                            <code>{decidedBy(r.layer, r.rule_id)}</code>
                            <div className="muted small">{r.reason}</div>
                          </td>
                          <td>
                            <Mark decision={r.decision} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ) : (
                  <div className="empty">
                    <strong>Nothing was stopped</strong>Held and denied actions are counted here.
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </Load>
      <section className="sheet">
        <header>
          <h2>Latest actions</h2>
          <Link href="/activity/">All activity</Link>
        </header>
        <Load from={recent}>
          {({ items }) =>
            items.length ? (
              <div className="scroll" aria-live="polite">
                <table>
                  <thead>
                    <tr>
                      <th>Time</th>
                      <th>Decision</th>
                      <th>Agent and tool</th>
                      <th>Going to</th>
                      <th>Signals</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((a) => (
                      <tr key={a.id}>
                        <td className="num nowrap">{clock(a.ts)}</td>
                        <td>
                          <Mark decision={a.decision} />
                        </td>
                        <td>
                          <Link href={`/activity/?id=${a.id}`}>{a.tool}</Link>
                          <div className="muted small">{a.agent}</div>
                        </td>
                        <td className="wrap">{[...a.destinations.domains, ...a.destinations.paths].join(", ") || <span className="muted">none</span>}</td>
                        <td>
                          <SignalTags signals={a.signals} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <strong>No agent has asked for anything yet</strong>
                Run <code>python -m demo.jarvis --live</code> to see a full example.
              </div>
            )
          }
        </Load>
      </section>
      {overview.data && (
        <p className="muted small">
          Policy version {overview.data.policy.version} ({overview.data.policy.name}).{" "}
          {overview.data.latency_ms &&
            `Decision time inside the gateway: median ${overview.data.latency_ms.p50.toFixed(1)} ms, 95th percentile ${overview.data.latency_ms.p95.toFixed(1)} ms over the last ${overview.data.latency_ms.n} actions. `}
          {overview.data.classifier ? "Injection classifier loaded. " : "Injection classifier not loaded: phrase rules only. "}
          {overview.data.forwarder && `SentinelX: ${overview.data.forwarder.sent} events sent, ${overview.data.forwarder.queued} queued. `}
          {overview.data.opa && "OPA is consulted."}
        </p>
      )}
      {confirm && (
        <Dialog title="Start lockdown?" onClose={() => setConfirm(false)}>
          <p>Every action from every agent is denied until an administrator ends the lockdown. Approved actions that have not started are blocked too.</p>
          {error && <div className="error">{error}</div>}
          <div className="row end">
            <button onClick={() => setConfirm(false)}>Cancel</button>
            <button className="danger" onClick={lock}>
              Start lockdown
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
