"use client";

import { useEffect, useState } from "react";

import { useCan } from "@/components/shell";
import { ActionForm, Load, statusText } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, dateTime } from "@/lib/format";
import type { ActionDetail } from "@/lib/types";

function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.round(until - now));
  if (!left) return <span className="tag bad">expired</span>;
  return (
    <span className={left < 60 ? "tag bad num" : "tag num"}>
      {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")} left
    </span>
  );
}

export default function Approvals() {
  const pending = useApi<ActionDetail[]>("/approvals", ["approval", "action"]);
  const history = useApi<ActionDetail[]>("/approvals?status=closed&limit=30", ["approval", "action"]);
  const canDecide = useCan("approver");
  // undefined until the first request is picked. Afterwards the form never moves to
  // another request by itself, or a click could approve something nobody read.
  const [selected, setSelected] = useState<string | null | undefined>(undefined);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: "notice" | "error"; text: string } | null>(null);

  const first = pending.data?.[0]?.id;
  useEffect(() => {
    if (first) setSelected((was) => (was === undefined ? first : was));
  }, [first]);

  function choose(id: string | null) {
    setSelected(id);
    setNote("");
  }

  async function decide(action: ActionDetail, decision: "approve" | "reject") {
    setBusy(true);
    setMessage(null);
    try {
      // The hash is of the action on this screen. If it is not the one waiting, the gateway refuses.
      await api(`/approvals/${action.approval_id}`, "POST", { decision, action_hash: action.action_hash, note });
      setMessage({ kind: "notice", text: `${decision === "approve" ? "Approved" : "Rejected"}: ${action.tool} by ${action.agent}.` });
      choose(null);
    } catch (e) {
      setMessage({ kind: "error", text: (e as Error).message });
    } finally {
      setBusy(false);
      pending.reload();
      history.reload();
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Approvals</h1>
          <p>Each approval covers one action with exactly these arguments, and can be used once. Requests nobody answers are refused when their time runs out.</p>
        </div>
      </div>
      {message && (
        <div className={message.kind} role={message.kind === "error" ? "alert" : "status"}>
          {message.text}
        </div>
      )}
      <Load
        from={pending}
        empty={
          <>
            <strong>Nothing is waiting</strong>New requests appear here the moment an agent makes them.
          </>
        }
      >
        {(items) => {
          const current = items.find((i) => i.id === selected);
          return (
            <div className="cols list">
              <div className="sheet picker" role="group" aria-label="Waiting requests">
                {items.map((a) => (
                  <button key={a.id} aria-pressed={a.id === current?.id} onClick={() => choose(a.id)}>
                    <strong>{a.tool}</strong>
                    <span>
                      {a.agent} to {[...a.destinations.domains, ...a.destinations.paths][0] ?? "no outside party"}
                    </span>
                    {a.approval && <Countdown until={a.approval.expires_at} />}
                  </button>
                ))}
              </div>
              {!current && (
                <div className="sheet empty">
                  <strong>{selected ? "That request is closed" : "Choose a request"}</strong>
                  {selected ? "It expired, was withdrawn or was decided by someone else." : "Select one to read what the agent wants to do."}
                </div>
              )}
              {current && (
                <ActionForm key={current.id} action={current}>
                  {canDecide ? (
                    <div className="stack">
                      <label>
                        Note for the record <span className="hint">Optional. The agent sees it.</span>
                        <input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
                      </label>
                      <div className="row">
                        <button className="primary" disabled={busy} onClick={() => decide(current, "approve")}>
                          Approve once
                        </button>
                        <button className="danger" disabled={busy} onClick={() => decide(current, "reject")}>
                          Reject
                        </button>
                        {current.approval && <Countdown until={current.approval.expires_at} />}
                      </div>
                    </div>
                  ) : (
                    <p className="notice">Your role can view requests. An approver or administrator decides them.</p>
                  )}
                </ActionForm>
              )}
            </div>
          );
        }}
      </Load>
      <section className="sheet">
        <header>
          <h2>Recently closed</h2>
        </header>
        <Load from={history} empty="No request has been closed yet.">
          {(items) => (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Asked</th>
                    <th>Action</th>
                    <th>Outcome</th>
                    <th>Decided by</th>
                    <th>Note</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((a) => (
                    <tr key={a.id}>
                      <td className="nowrap" title={dateTime(a.ts)}>
                        {ago(a.ts)}
                      </td>
                      <td>
                        <a href={`/activity/?id=${a.id}`}>{a.tool}</a>
                        <div className="muted small wrap">
                          {a.agent} to {a.destinations.domains.join(", ") || "no outside party"}
                        </div>
                      </td>
                      <td>{statusText(a.status)}</td>
                      <td>{a.approval?.decided_by ?? <span className="muted">nobody</span>}</td>
                      <td className="wrap">{a.approval?.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Load>
      </section>
    </>
  );
}
