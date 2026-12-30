"use client";

import { type KeyboardEvent, useEffect, useMemo, useState } from "react";

import { ActionView, target } from "@/components/action";
import { useShell } from "@/components/shell";
import { when } from "@/components/table";
import { Head, Icon, Load, Mark, Sign, Trace, WORD } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, dateTime, decidedBy, finding, span } from "@/lib/format";
import { useParam } from "@/lib/state";
import type { ActionDetail, Decision, PolicyVersion, Replay, SessionRow } from "@/lib/types";

interface Detail { id: string; external_id: string; agent: string; steps: ActionDetail[] }
const SPEEDS = [1, 4, 16];

export default function ReplayPage() {
  const sessions = useApi<SessionRow[]>("/sessions?limit=200", ["action"]);
  const [chosen, setChosen] = useParam("session");
  const [at, setAt] = useParam("at");
  // The first session worth looking at: one where something was stopped.
  const id = chosen || (sessions.data?.find((s) => s.denied + s.held > 0 && s.actions > 2) ?? sessions.data?.[0])?.id || null;
  const detail = useApi<Detail>(id ? `/sessions/${id}` : null);
  return (
    <>
      <Head
        title="Action replay"
        end={
          sessions.data && sessions.data.length > 0 ? (
            <label className="pick-session">
              <span className="sr">Session</span>
              <select
                value={id ?? ""}
                onChange={(e) => {
                  setAt(null);
                  setChosen(e.target.value);
                }}
              >
                {sessions.data.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.external_id}: {s.agent}, {s.actions} actions{s.held + s.denied ? `, ${s.held + s.denied} stopped` : ""}, {ago(s.last_at)}
                  </option>
                ))}
              </select>
            </label>
          ) : undefined
        }
      >
        A session exactly as it was recorded. Nothing runs again, so nothing is sent, deleted or paid while you look.
      </Head>
      <Load
        from={sessions}
        empty={
          <>
            <strong>No session to replay</strong>A session appears once an agent has asked for something.
          </>
        }
      >
        {() => <Load from={detail}>{(d) => <Player key={d.id} session={d} at={at} setAt={setAt} />}</Load>}
      </Load>
    </>
  );
}

function Player({ session, at, setAt }: { session: Detail; at: string; setAt: (id: string | null) => void }) {
  const steps = session.steps;
  const found = steps.findIndex((s) => s.id === at);
  const [step, setStepState] = useState(found < 0 ? 0 : found);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(4);
  const [replay, setReplay] = useState<{ data: Replay; name: string } | null>(null);
  const setStep = (n: number) => {
    const next = Math.max(0, Math.min(steps.length - 1, n));
    setStepState(next);
    setAt(steps[next]?.id ?? null);
  };
  useEffect(() => {
    if (!playing) return;
    if (step >= steps.length - 1) {
      setPlaying(false);
      return;
    }
    // The real pause between two actions, shortened: a night of silence should not take a night.
    const gap = steps[step + 1]!.ts - steps[step]!.ts;
    const timer = setTimeout(() => setStep(step + 1), Math.max(500, Math.min(4000, (gap * 1000) / speed)));
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, step, speed]);
  const current = steps[step];
  const after = replay?.data.steps[step];
  const keys = (e: KeyboardEvent) => {
    const to = { ArrowRight: step + 1, ArrowLeft: step - 1, Home: 0, End: steps.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    setPlaying(false);
    setStep(to);
    const next = Math.max(0, Math.min(steps.length - 1, to));
    (e.currentTarget.querySelectorAll("button")[next] as HTMLElement | undefined)?.focus();
  };
  if (!current) return <div className="panel empty">This session has no actions.</div>;
  return (
    <>
      <section className="panel player" aria-label="Player">
        <div className="row">
          <button className="primary" onClick={() => { if (!playing && step >= steps.length - 1) setStep(0); setPlaying(!playing); }}>
            <Icon d={playing ? "M8 5v14M16 5v14" : "M7 4.500v15l12-7.500z"} size={18} />
            {playing ? "Pause" : "Play"}
          </button>
          <button className="plain" disabled={!step} onClick={() => setStep(step - 1)} aria-label="Previous step">
            <Icon d="M15 5l-7 7 7 7" />
          </button>
          <button className="plain" disabled={step >= steps.length - 1} onClick={() => setStep(step + 1)} aria-label="Next step">
            <Icon d="M9 5l7 7-7 7" />
          </button>
          <span className="num" aria-live={playing ? "off" : "polite"}>
            {step + 1} of {steps.length}
          </span>
          <div className="seg" role="group" aria-label="Speed">
            {SPEEDS.map((s) => (
              <button key={s} aria-pressed={speed === s} onClick={() => setSpeed(s)}>
                {s}×
              </button>
            ))}
          </div>
          <span className="soft">
            {session.agent}, {dateTime(steps[0]!.ts)}, over {span(steps.at(-1)!.ts - steps[0]!.ts)}
          </span>
        </div>
        <div className="track-wrap">
          <ol className="track" onKeyDown={keys} aria-label="Steps. Use the left and right arrow keys.">
            {steps.map((s, i) => {
              const now = replay?.data.steps[i];
              return (
                <li key={s.id} data-past={i <= step ? "" : undefined}>
                  <button className={s.decision} aria-current={i === step ? "step" : undefined} tabIndex={i === step ? 0 : -1} onClick={() => { setPlaying(false); setStep(i); }}>
                    <Sign decision={s.decision} size={20} />
                    <span className="sr">
                      Step {i + 1}: {s.tool}, {WORD[s.decision]}
                    </span>
                  </button>
                  {now && (
                    <span className={`now ${now.after.decision}`} data-changed={now.changed ? "" : undefined} title={`${replay.name}: ${WORD[now.after.decision]}`}>
                      <Sign decision={now.after.decision} size={14} />
                    </span>
                  )}
                  <em>{s.tool}</em>
                  <small>{i ? `+${span(s.ts - steps[i - 1]!.ts)}` : when(s.ts)}</small>
                </li>
              );
            })}
          </ol>
        </div>
        {replay && (
          <p role="status">
            Upper row: as decided then. Lower row: with {replay.name}. <strong>{replay.data.changed}</strong> of {steps.length} would change.{" "}
            <button className="link" onClick={() => setReplay(null)}>
              Remove the comparison
            </button>
          </p>
        )}
      </section>
      <div className="cols side">
        <section className="panel" aria-label={`Step ${step + 1}`}>
          {after && (
            <div className={after.changed ? "note" : "same"}>
              <p className="row">
                <span>Then</span> <Mark decision={after.before.decision} /> <span>with {replay.name}</span> <Mark decision={after.after.decision} />
              </p>
              <p>
                <code>{decidedBy(after.after.layer, after.after.rule_id)}</code> {after.after.reason}
              </p>
              {!after.faithful && <p>The original decision used a value that is stored masked, so this result may be wrong.</p>}
              {after.fixed && <p>{decidedBy(after.before.layer, null)} decided this step, and a policy does not change that.</p>}
              {after.after.trace && (
                <details>
                  <summary>How each rule was evaluated</summary>
                  <Trace trace={after.after.trace} winner={after.after.rule_id} />
                </details>
              )}
            </div>
          )}
          <ActionView action={current} />
        </section>
        <div className="stack" style={{ gap: "var(--gap)" }}>
          <Memory steps={steps} step={step} />
          <WhatIf id={session.id} onResult={setReplay} />
        </div>
      </div>
    </>
  );
}

const LEVEL = { public: 0, internal: 1, confidential: 2, restricted: 3 } as const;
/** What the agent had read before each step. This is why a harmless mail can be held. */
function Memory({ steps, step }: { steps: ActionDetail[]; step: number }) {
  const s = steps[step]!.facts.session;
  const facts = [
    ["Marking of what it read", s.label, LEVEL[s.label] >= 2],
    ["Sensitive values it handled", s.sensitive_types.map(finding).join(", ") || "none", s.sensitive_types.length > 0],
    ["Injection risk of what it read", s.injection_level, s.injection_level !== "low"],
  ] as const;
  const changed = useMemo(() => {
    for (let i = step; i > 0; i--) if (JSON.stringify(steps[i]!.facts.session) !== JSON.stringify(steps[i - 1]!.facts.session)) return i;
    return 0;
  }, [steps, step]);
  return (
    <section className="panel">
      <h2>What it carries at this step</h2>
      <dl className="memory">
        {facts.map(([name, value, hot]) => (
          <div key={name} data-hot={hot ? "" : undefined}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <p className="soft">
        {changed ? <>Picked up in step {changed}, {steps[changed - 1]!.tool}{target(steps[changed - 1]!) && <> of <code className="wrap">{target(steps[changed - 1]!)}</code></>}.</> : "Unchanged since the session began."} It covers everything the agent read in the last while, in any session.
      </p>
    </section>
  );
}

function WhatIf({ id, onResult }: { id: string; onResult: (r: { data: Replay; name: string }) => void }) {
  const versions = useApi<PolicyVersion[]>("/policies", ["policy"]);
  const { fail } = useShell();
  const [pick, setPick] = useState<number | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const version = pick ?? versions.data?.find((v) => v.active)?.id ?? null;
  const full = useApi<{ source: string }>(version ? `/policies/${version}` : null);
  const text = source ?? full.data?.source ?? "";
  async function run() {
    setBusy(true);
    try {
      onResult({ data: await api<Replay>(`/sessions/${id}/replay`, "POST", { source: text }), name: source === null ? `version ${version}` : `your edit of version ${version}` });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <h2>Under another policy</h2>
      <label>
        Policy
        <select
          value={version ?? ""}
          onChange={(e) => {
            setPick(Number(e.target.value));
            setSource(null);
          }}
        >
          {versions.data?.map((v) => (
            <option key={v.id} value={v.id}>
              Version {v.id}
              {v.active ? ", active" : ""}
            </option>
          ))}
        </select>
      </label>
      <details>
        <summary>Edit the text for this comparison</summary>
        <textarea className="code" rows={14} spellCheck={false} aria-label="Policy to try" value={text} onChange={(e) => setSource(e.target.value)} />
      </details>
      <div className="row">
        <button className="primary" disabled={busy || !text} onClick={run}>
          Decide again
        </button>
        {source !== null && (
          <button className="plain" onClick={() => setSource(null)}>
            Reset the text
          </button>
        )}
      </div>
    </section>
  );
}
