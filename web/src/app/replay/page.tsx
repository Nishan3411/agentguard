"use client";

import { type KeyboardEvent, useEffect, useState } from "react";

import { ActionForm, Load, Mark, Trace } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, clock, dateTime, decidedBy } from "@/lib/format";
import type { ActionDetail, PolicyVersion, Replay, SessionRow } from "@/lib/types";

interface Detail {
  id: string;
  external_id: string;
  agent: string;
  steps: ActionDetail[];
}

export default function ReplayPage() {
  const sessions = useApi<SessionRow[]>("/sessions", ["action"]);
  const versions = useApi<PolicyVersion[]>("/policies", ["policy"]);
  const [chosen, setChosen] = useState<string | null>(null);
  const id = chosen ?? sessions.data?.[0]?.id ?? null;
  const detail = useApi<Detail>(id ? `/sessions/${id}` : null);
  const [step, setStep] = useState(0);
  const [source, setSource] = useState("");
  const [replay, setReplay] = useState<Replay | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setStep(0);
    setReplay(null);
  }, [id]);
  useEffect(() => {
    const active = versions.data?.find((v) => v.active);
    if (active && !source) api<{ source: string }>(`/policies/${active.id}`).then((p) => setSource(p.source), () => undefined);
  }, [versions.data, source]);

  async function loadVersion(version: string) {
    try {
      setSource((await api<{ source: string }>(`/policies/${version}`)).source);
      setReplay(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  async function run() {
    if (!id) return;
    setBusy(true);
    setError(null);
    try {
      setReplay(await api<Replay>(`/sessions/${id}/replay`, "POST", { source }));
    } catch (e) {
      setReplay(null);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function keys(event: KeyboardEvent, count: number) {
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!move) return;
    event.preventDefault();
    const next = Math.min(count - 1, Math.max(0, step + move));
    setStep(next);
    (event.currentTarget.children[next] as HTMLElement | undefined)?.focus();
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Replay</h1>
          <p>Step through a session, then ask how a different policy would have decided the same actions. Nothing is run again.</p>
        </div>
        {sessions.data && sessions.data.length > 0 && (
          <label>
            Session
            <select value={id ?? ""} onChange={(e) => setChosen(e.target.value)}>
              {sessions.data.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.external_id} ({s.agent}, {s.actions} actions, {ago(s.last_at)})
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <Load
        from={sessions}
        empty={
          <>
            <strong>No session to replay</strong>Sessions appear once an agent has made a request.
          </>
        }
      >
        {() => (
          <Load from={detail}>
            {(d) => {
              const current = d.steps[step];
              const after = replay?.steps[step];
              return (
                <>
                  <div className="cols list">
                    <div className="stack">
                      <div className="row">
                        <button onClick={() => setStep(step - 1)} disabled={step === 0}>
                          Previous
                        </button>
                        <button onClick={() => setStep(step + 1)} disabled={step >= d.steps.length - 1}>
                          Next
                        </button>
                        <span className="num muted" aria-live="polite">
                          {step + 1} of {d.steps.length}
                        </span>
                      </div>
                      <div className="sheet picker steps" role="group" aria-label="Steps" onKeyDown={(e) => keys(e, d.steps.length)}>
                        {d.steps.map((s, i) => (
                          <button key={s.id} aria-pressed={i === step} onClick={() => setStep(i)} title={dateTime(s.ts)}>
                            <span className="n">{i + 1}</span>
                            <span>
                              <strong>{s.tool}</strong> <span className="muted num small">{clock(s.ts)}</span>
                            </span>
                            <span className="row" style={{ gap: 8 }}>
                              <Mark decision={s.decision} />
                              {replay?.steps[i]?.changed && (
                                <>
                                  <span className="muted">now</span>
                                  <Mark decision={replay.steps[i].after.decision} />
                                </>
                              )}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="stack">
                      {after && current && (
                        <section className="sheet" aria-label="Result under the edited policy">
                          <div className="pad stack">
                            <div className="compare">
                              <span>
                                Then <Mark decision={after.before.decision} />
                              </span>
                              <span>
                                With the edited policy <Mark decision={after.after.decision} />
                              </span>
                              <span className={after.changed ? "tag warn" : "tag"}>{after.changed ? "changed" : "same decision"}</span>
                            </div>
                            <p>
                              <code>{decidedBy(after.after.layer, after.after.rule_id)}</code>: {after.after.reason}
                            </p>
                            {!after.faithful && (
                              <p className="warning">The original decision used a value that is stored masked, so this comparison may be wrong for this step.</p>
                            )}
                            {after.fixed && <p className="notice">This step was decided by {decidedBy(after.before.layer, null)}, which a policy does not change.</p>}
                            {after.after.trace && (
                              <details>
                                <summary>Evaluation under the edited policy</summary>
                                <Trace trace={after.after.trace} winner={after.after.rule_id} />
                              </details>
                            )}
                          </div>
                        </section>
                      )}
                      {current && <ActionForm action={current} />}
                    </div>
                  </div>
                  <section className="sheet">
                    <header>
                      <h2>Try another policy on this session</h2>
                      <label className="row" style={{ display: "flex" }}>
                        Start from
                        <select onChange={(e) => loadVersion(e.target.value)} defaultValue="" style={{ width: "auto" }}>
                          <option value="" disabled>
                            choose a version
                          </option>
                          {versions.data?.map((v) => (
                            <option key={v.id} value={v.id}>
                              version {v.id}
                              {v.active ? " (active)" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    </header>
                    <div className="pad stack">
                      <textarea
                        className="code"
                        rows={14}
                        spellCheck={false}
                        aria-label="Policy to try"
                        value={source}
                        onChange={(e) => {
                          setSource(e.target.value);
                          setReplay(null);
                        }}
                      />
                      {error && (
                        <div className="error" role="alert">
                          {error}
                        </div>
                      )}
                      <div className="row">
                        <button className="primary" onClick={run} disabled={busy || !source}>
                          Re-evaluate session
                        </button>
                        {replay && (
                          <span role="status">
                            {replay.changed} of {replay.steps.length} decisions would change.
                          </span>
                        )}
                      </div>
                    </div>
                  </section>
                </>
              );
            }}
          </Load>
        )}
      </Load>
    </>
  );
}
