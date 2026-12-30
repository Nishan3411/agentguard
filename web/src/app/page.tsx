"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { Boundary, BoundaryTable } from "@/components/boundary";
import { useCan, useShell } from "@/components/shell";
import { ActionTable } from "@/components/table";
import { DECISIONS, Head, Load, Sign, SplitBar, WORD } from "@/components/ui";
import { useApi } from "@/lib/api";
import { decidedBy, finding } from "@/lib/format";
import { useStored } from "@/lib/state";
import type { ActionRow, Agent, Analytics } from "@/lib/types";

const RANGES: [number, string][] = [[1, "1 hour"], [24, "24 hours"], [168, "7 days"]];

export default function Overview() {
  const [hours, setHours] = useStored("ag-range", 24);
  const data = useApi<Analytics>(`/analytics?hours=${hours}`, ["action", "approval"]);
  const recent = useApi<{ items: ActionRow[] }>("/actions?limit=8", ["action", "approval"]);
  const agents = useApi<Agent[]>("/agents", ["agents", "action"]);
  const { overview, askLockdown } = useShell();
  const admin = useCan("admin");
  const router = useRouter();
  const nothing = recent.data && !recent.data.items.length;

  return (
    <>
      <Head
        title="The boundary"
        end={
          <>
            <div className="seg" role="group" aria-label="Time range">
              {RANGES.map(([h, name]) => (
                <button key={h} aria-pressed={h === hours} onClick={() => setHours(h)}>
                  {name}
                </button>
              ))}
            </div>
            {admin && overview && !overview.lockdown && (
              <button className="danger" onClick={askLockdown}>
                Start lockdown
              </button>
            )}
          </>
        }
      >
        Each mark is one action an agent asked for. Select one to see why.
      </Head>
      {nothing ? (
        <Start agents={agents.data ?? []} />
      ) : (
        <>
          <Load from={data}>
            {(d) => (
              <>
                <section className="panel flush lanes" aria-label="Actions over time">
                  <div className="lane-names pad">
                    {DECISIONS.map((x) => (
                      <Link key={x} href={`/activity/?decision=${x}`}>
                        <Sign decision={x} size={22} />
                        <b className="num">{d.agents.reduce((n, a) => n + a[x], 0).toLocaleString()}</b>
                        <span>{x === "allow" ? "went through" : x === "deny" ? "refused" : "held for a person"}</span>
                      </Link>
                    ))}
                  </div>
                  <div className="lane-chart">
                    <Boundary points={d.points} hours={d.hours} until={d.until} />
                    {!d.total && <p className="soft">No agent asked for anything in this time. Choose a longer range.</p>}
                    {d.points.length < d.total && <p className="soft small">The newest {d.points.length.toLocaleString()} of {d.total.toLocaleString()} actions are drawn. The counts cover all of them.</p>}
                    <BoundaryTable points={d.points} hours={d.hours} until={d.until} />
                  </div>
                </section>
                <div className="cols">
                  <section className="panel flush">
                    <header>
                      <h2>What stopped them</h2>
                      <Link href="/policies/">Policy builder</Link>
                    </header>
                    <Reasons rules={d.rules.filter((r) => r.decision !== "allow")} />
                  </section>
                  <section className="panel flush">
                    <header>
                      <h2>Agents</h2>
                      <Link href="/agents/">All agents</Link>
                    </header>
                    <Load from={agents}>
                      {(list) => {
                        const max = Math.max(1, ...d.agents.map((a) => a.allow + a.deny + a.require_approval));
                        return (
                          <div className="scroll">
                            <table>
                              <thead>
                                <tr>
                                  <th>Agent</th>
                                  <th className="hide-sm" style={{ width: "34%" }}>Outcomes</th>
                                  <th>Carries from recent reading</th>
                                </tr>
                              </thead>
                              <tbody>
                                {list.map((a) => {
                                  const of = d.agents.find((x) => x.name === a.name) ?? { allow: 0, require_approval: 0, deny: 0 };
                                  return (
                                    <tr key={a.id} className="pick" onClick={() => router.push(`/agents/?id=${a.id}`)}>
                                      <td>
                                        <Link href={`/agents/?id=${a.id}`} onClick={(e) => e.stopPropagation()}>
                                          {a.name}
                                        </Link>
                                        {a.status === "disabled" && <div className="tag bad">disabled</div>}
                                      </td>
                                      <td className="hide-sm">
                                        <SplitBar of={of} max={max} />
                                        <span className="soft small num">
                                          {DECISIONS.filter((x) => of[x]).map((x) => `${of[x]} ${WORD[x].toLowerCase()}`).join(", ") || "no actions"}
                                        </span>
                                      </td>
                                      <td>
                                        <Exposed agent={a} />
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        );
                      }}
                    </Load>
                  </section>
                </div>
              </>
            )}
          </Load>
          <section className="panel flush">
            <header>
              <h2>Latest actions</h2>
              <Link href="/activity/">Live activity</Link>
            </header>
            <Load from={recent}>{({ items }) => <ActionTable rows={items} short />}</Load>
          </section>
        </>
      )}
      {overview && (
        <p className="soft small">
          Policy version {overview.policy.version} ({overview.policy.name}).{" "}
          {overview.latency_ms && `Deciding took ${overview.latency_ms.p50.toFixed(1)} ms at the median and ${overview.latency_ms.p95.toFixed(1)} ms at the 95th percentile, over the last ${overview.latency_ms.n} actions, measured inside this gateway. `}
          {!overview.classifier && "The injection classifier is not loaded, so only the phrase rules look for injections."}
        </p>
      )}
    </>
  );
}

function Exposed({ agent }: { agent: Agent }) {
  const e = agent.exposure;
  const list = [e.label !== "public" && `${e.label} data`, ...e.sensitive_types.map(finding), e.injection_level !== "low" && "suspected injection"].filter(Boolean);
  if (!list.length) return <span className="soft">nothing sensitive</span>;
  return (
    <span className="tags">
      {list.map((x) => (
        <span key={String(x)} className={x === "suspected injection" ? "tag bad" : "tag warn"}>
          {x}
        </span>
      ))}
    </span>
  );
}

function Reasons({ rules }: { rules: Analytics["rules"] }) {
  const max = Math.max(1, ...rules.map((r) => r.n));
  if (!rules.length) return <p className="soft pad">Nothing was held or refused in this time.</p>;
  return (
    <ol className="reasons">
      {rules.slice(0, 7).map((r) => (
        <li key={`${r.layer}${r.rule_id}${r.decision}`}>
          <Sign decision={r.decision} />
          <div>
            <code>{decidedBy(r.layer, r.rule_id)}</code>
            <p className="soft small">{r.reason}</p>
            <i className={r.decision} style={{ width: `${(r.n / max) * 100}%` }} aria-hidden="true" />
          </div>
          <b className="num">{r.n}</b>
        </li>
      ))}
    </ol>
  );
}

/** Shown until the first action arrives. */
function Start({ agents }: { agents: Agent[] }) {
  const granted = agents.some((a) => a.grants.length);
  const steps: [boolean, string, string, string, string][] = [
    [agents.length > 0, "Register an agent", "It gets a key. The gateway keeps only a hash of it.", "/agents/", "Agents"],
    [granted, "Give it a permission", "Name the tool and what its arguments may be. Everything else is refused.", "/permissions/", "Permissions"],
    [false, "Send the first request", "Wrap one function, or put the proxy in front of an MCP server.", "/sdk/", "Developer SDK"],
  ];
  return (
    <section className="panel">
      <h2>No agent has asked for anything yet</h2>
      <ol className="start">
        {steps.map(([done, title, text, href, name], i) => (
          <li key={title} data-done={done ? "" : undefined}>
            <b>{done ? <Sign decision="allow" size={20} /> : i + 1}</b>
            <div>
              <h3>{title}{done && <span className="sr"> (done)</span>}</h3>
              <p className="soft">{text}</p>
            </div>
            <Link className={!done && steps.findIndex((s) => !s[0]) === i ? "button primary" : "button"} href={href}>
              {name}
            </Link>
          </li>
        ))}
      </ol>
      <p className="soft">
        Or look around with a week of invented office work: stop the gateway, run <code>AGENTGUARD_DATA_DIR=.agentguard-demo python -m demo.history</code>, and start it with the same setting.
      </p>
    </section>
  );
}
