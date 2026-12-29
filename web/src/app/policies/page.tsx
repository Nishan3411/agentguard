"use client";

import { useEffect, useState } from "react";

import { useCan } from "@/components/shell";
import { Findings, Load, Mark, SignalTags, Stamp, Trace } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, decidedBy } from "@/lib/format";
import type { Agent, Decision, Finding, PolicyVersion, Replay, Signals, TraceEntry } from "@/lib/types";

interface Dry {
  decision: Decision;
  layer: string;
  rule_id: string | null;
  reason: string;
  trace: TraceEntry[];
  facts: { signals: Signals };
  findings: Finding[];
}
interface Full {
  source: string;
  rules: { id: string; effect: Decision; tools: string[]; reason: string }[];
}

const SAMPLE = `{
  "to": "partner@northwind.example",
  "subject": "Q3 forecast",
  "body": "CONFIDENTIAL: revenue is down 11 percent."
}`;

export default function Policies() {
  const versions = useApi<PolicyVersion[]>("/policies", ["policy"]);
  const agents = useApi<Agent[]>("/agents");
  const admin = useCan("admin");
  const active = versions.data?.find((v) => v.active);
  const [chosen, setChosen] = useState<number | null>(null);
  const version = chosen ?? active?.id ?? null;
  const full = useApi<Full>(version ? `/policies/${version}` : null);
  const [draft, setDraft] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [agent, setAgent] = useState("");
  const [tool, setTool] = useState("email.send");
  const [args, setArgs] = useState(SAMPLE);
  const [dry, setDry] = useState<Dry | null>(null);
  const [impact, setImpact] = useState<Replay | null>(null);
  const [message, setMessage] = useState<{ kind: "error" | "notice"; text: string; where: "edit" | "test" } | null>(null);
  const [busy, setBusy] = useState(false);
  const source = draft ?? full.data?.source ?? "";
  const edited = draft !== null && draft !== full.data?.source;
  const agentId = agent || agents.data?.[0]?.id || "";

  useEffect(() => {
    setDry(null);
    setImpact(null);
  }, [source]);

  async function act(where: "edit" | "test", work: () => Promise<string | null>) {
    setBusy(true);
    setMessage(null);
    try {
      const text = await work();
      if (text) setMessage({ kind: "notice", text, where });
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message, where });
    } finally {
      setBusy(false);
    }
  }
  const save = (activate: boolean) =>
    act("edit", async () => {
      const made = await api<{ id: number }>("/policies", "POST", { source, note, activate });
      versions.reload();
      setChosen(made.id);
      setDraft(null);
      setNote("");
      return `Saved as version ${made.id}${activate ? " and activated" : ""}.`;
    });
  const activate = (id: number) =>
    act("edit", async () => {
      await api(`/policies/${id}/activate`, "POST", {});
      versions.reload();
      return `Version ${id} is active.`;
    });
  const compare = () =>
    act("edit", async () => {
      setImpact(await api<Replay>("/policy-impact", "POST", { source }));
      return null;
    });
  const test = () =>
    act("test", async () => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(args);
      } catch {
        throw new Error("The arguments are not valid JSON.");
      }
      setDry(await api<Dry>("/policy-test", "POST", { agent_id: agentId, tool, args: parsed, source }));
      return null;
    });

  const shown = (where: "edit" | "test") =>
    message?.where === where && (
      <div className={message.kind} role={message.kind === "error" ? "alert" : "status"}>
        {message.text}
      </div>
    );

  return (
    <>
      <div className="head">
        <div>
          <h1>Policies</h1>
          <p>Deny beats approval, approval beats allow, and anything no rule allows is denied. The order of rules does not matter.</p>
        </div>
      </div>
      <Load from={versions}>
        {(list) => (
          <div className="cols wide">
            <section className="sheet">
              <header>
                <h2>{edited ? `Draft based on version ${version}` : `Version ${version}`}</h2>
                <label className="row" style={{ display: "flex" }}>
                  Show
                  <select
                    style={{ width: "auto" }}
                    value={version ?? ""}
                    onChange={(e) => {
                      setChosen(Number(e.target.value));
                      setDraft(null);
                    }}
                  >
                    {list.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.id}
                        {v.active ? " (active)" : ""}: {v.note || "no note"}, {ago(v.created_at)}
                      </option>
                    ))}
                  </select>
                </label>
              </header>
              <div className="pad stack">
                <Load from={full}>
                  {() => (
                    <textarea
                      className="code"
                      rows={26}
                      spellCheck={false}
                      readOnly={!admin}
                      aria-label="Policy source"
                      value={source}
                      onChange={(e) => setDraft(e.target.value)}
                    />
                  )}
                </Load>
                {shown("edit")}
                {impact && (
                  <div className={impact.changed ? "warning" : "notice"} role="status">
                    {impact.changed} of the last {impact.total} actions would be decided differently.
                    <ul>
                      {impact.steps.slice(0, 8).map((s) => (
                        <li key={s.id} className="row" style={{ gap: 8 }}>
                          <a href={`/activity/?id=${s.id}`}>{s.tool}</a>
                          <Mark decision={s.before.decision} /> to <Mark decision={s.after.decision} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {admin && (
                  <>
                    {edited && (
                      <label>
                        What changed <span className="hint">Kept with the version</span>
                        <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} />
                      </label>
                    )}
                    <div className="row">
                      {edited ? (
                        <>
                          <button className="primary" disabled={busy} onClick={() => save(true)}>
                            Save and activate
                          </button>
                          <button disabled={busy} onClick={() => save(false)}>
                            Save draft
                          </button>
                          <button className="plain" onClick={() => setDraft(null)}>
                            Discard changes
                          </button>
                        </>
                      ) : (
                        version !== active?.id &&
                        version && (
                          <button className="primary" disabled={busy} onClick={() => activate(version)}>
                            Activate version {version}
                          </button>
                        )
                      )}
                      <button disabled={busy || !source} onClick={compare}>
                        Compare with past actions
                      </button>
                    </div>
                  </>
                )}
              </div>
            </section>
            <div className="stack" style={{ gap: "var(--gap)" }}>
              <section className="sheet">
                <header>
                  <h2>Test without running</h2>
                </header>
                <div className="pad stack">
                  <label>
                    Agent
                    <select value={agentId} onChange={(e) => setAgent(e.target.value)}>
                      {agents.data?.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Tool
                    <input value={tool} onChange={(e) => setTool(e.target.value)} spellCheck={false} />
                  </label>
                  <label>
                    Arguments
                    <textarea className="code" rows={7} spellCheck={false} value={args} onChange={(e) => setArgs(e.target.value)} />
                  </label>
                  <button className="primary" disabled={busy || !agentId || !source} onClick={test}>
                    Test this action
                  </button>
                  {shown("test")}
                  {dry && (
                    <div className="stack" role="status">
                      <div className="row" style={{ justifyContent: "space-between" }}>
                        <Stamp decision={dry.decision} by={decidedBy(dry.layer, dry.rule_id)} />
                        <SignalTags signals={dry.facts.signals} />
                      </div>
                      <p>{dry.reason}</p>
                      <Findings items={dry.findings} />
                      <Trace trace={dry.trace} winner={dry.layer === "policy" ? dry.rule_id : null} />
                    </div>
                  )}
                </div>
              </section>
              {full.data && !edited && (
                <section className="sheet">
                  <header>
                    <h2>Rules in version {version}</h2>
                  </header>
                  <table>
                    <tbody>
                      {full.data.rules.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <Mark decision={r.effect} />
                          </td>
                          <td className="wrap">
                            <code>{r.id}</code>
                            <div className="muted small">{r.reason}</div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </section>
              )}
            </div>
          </div>
        )}
      </Load>
    </>
  );
}
