"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ActionView, target } from "@/components/action";
import { useCan, useShell } from "@/components/shell";
import { Countdown, Head, Load, RowMenu, statusText } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, dateTime, span } from "@/lib/format";
import { useParam } from "@/lib/state";
import type { ActionDetail, Analytics } from "@/lib/types";

export default function Approvals() {
  const pending = useApi<ActionDetail[]>("/approvals", ["approval", "action"]);
  const [shown, setShown] = useState(12);
  const history = useApi<ActionDetail[]>(`/approvals?status=closed&limit=${shown}`, ["approval", "action"]);
  const week = useApi<Analytics>("/analytics?hours=168", ["approval"]);
  const canDecide = useCan("approver");
  const { open } = useShell();
  const [id, setId] = useParam("id");
  // The page picks the first request once. Afterwards it never moves to another one by
  // itself, or a click could approve something nobody read.
  const [settled, setSettled] = useState(false);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ bad?: boolean; text: string } | null>(null);

  const first = pending.data?.[0]?.id;
  useEffect(() => {
    if (settled || !pending.data) return;
    if (!id && first) setId(first);
    if (id || first) setSettled(true);
  }, [settled, pending.data, first, id, setId]);
  useEffect(() => setNote(""), [id]);

  async function decide(action: ActionDetail, decision: "approve" | "reject") {
    setBusy(true);
    setMessage(null);
    try {
      // The fingerprint is of the action on this screen. If another one waits, the gateway refuses.
      await api(`/approvals/${action.approval_id}`, "POST", { decision, action_hash: action.action_hash, note });
      setMessage({ text: `${decision === "approve" ? "Approved once" : "Rejected"}: ${action.tool} by ${action.agent}.` });
      setId(null);
    } catch (e) {
      setMessage({ bad: true, text: (e as Error).message });
    } finally {
      setBusy(false);
      pending.reload();
      history.reload();
    }
  }
  const a = week.data?.approvals;
  return (
    <>
      <Head title="Approval inbox">
        An approval covers one action with exactly these arguments and works once. A request nobody answers is refused when its time is up.
      </Head>
      {message && (
        <div className={message.bad ? "error" : "note"} role={message.bad ? "alert" : "status"}>
          {message.text}
        </div>
      )}
      <Load
        from={pending}
        empty={
          <>
            <strong>Nothing waits for you</strong>A new request appears here the moment an agent makes it.
          </>
        }
      >
        {(items) => {
          const current = items.find((i) => i.id === id);
          return (
            <div className="cols inbox">
              <div className="panel flush picker queue" role="group" aria-label="Waiting requests">
                {items.map((x) => (
                  <button key={x.id} aria-pressed={x.id === current?.id} onClick={() => setId(x.id)}>
                    <strong>{x.tool}</strong>
                    <span className="soft">{x.agent}</span>
                    <span className="wrap">{target(x) || "nobody outside"}</span>
                    {x.approval && <Countdown until={x.approval.expires_at} />}
                  </button>
                ))}
              </div>
              {current ? (
                <section className="panel reading" key={current.id}>
                  <ActionView action={current}>
                    <div className="decide">
                      {canDecide ? (
                        <>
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
                        </>
                      ) : (
                        <p>Your role can read requests. An approver or an administrator decides them.</p>
                      )}
                    </div>
                  </ActionView>
                  <Link href={`/replay/?session=${current.session_id}&at=${current.id}`}>What this agent did before, step by step</Link>
                </section>
              ) : (
                <div className="panel empty">
                  <strong>{id ? "That request is closed" : "Choose the next request"}</strong>
                  {id ? "It ran out of time, was withdrawn, or someone else decided it." : "The page does not pick one for you after a decision, so nothing is approved unread."}
                </div>
              )}
            </div>
          );
        }}
      </Load>
      {(pending.data || pending.error) && (
      <section className="panel flush">
        <header>
          <h2>Closed requests</h2>
          {a?.median_seconds != null && (
            <span className="soft">
              Last 7 days: answered in {span(a.median_seconds)} at the median, {a.status.expired ?? 0} ran out of time
            </span>
          )}
        </header>
        <Load from={history} empty="No request has been closed yet.">
          {(items) => (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th className="hide-sm">Asked</th>
                    <th>Action</th>
                    <th>Outcome</th>
                    <th className="hide-sm">Decided by</th>
                    <th className="hide-sm">Note</th>
                    <th><span className="sr">More</span></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((x) => (
                    <tr key={x.id} className="pick" onClick={() => open(x.id)}>
                      <td className="nowrap soft hide-sm" title={dateTime(x.ts)}>
                        {ago(x.ts)}
                      </td>
                      <td>
                        <button
                          className="link"
                          onClick={(e) => {
                            e.stopPropagation();
                            open(x.id);
                          }}
                        >
                          {x.tool}
                        </button>
                        <div className="soft small wrap">
                          <span className="only-sm">{ago(x.ts)}, </span>
                          {x.agent}, {target(x) || "nobody outside"}
                        </div>
                      </td>
                      <td>{statusText(x.status)}</td>
                      <td className="hide-sm">
                        {x.approval?.decided_by ?? <span className="soft">nobody</span>}
                        {x.approval?.decided_at && <div className="soft small">after {span(x.approval.decided_at - x.ts)}</div>}
                      </td>
                      <td className="wrap hide-sm">{x.approval?.note}</td>
                      <td>
                        <RowMenu label={x.tool} items={[["Open", () => open(x.id)]]} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {items.length === shown && (
                <div className="pad" style={{ padding: "8px 20px 12px" }}>
                  <button onClick={() => setShown(shown === 12 ? 50 : 200)}>Show more</button>
                </div>
              )}
            </div>
          )}
        </Load>
      </section>
      )}
    </>
  );
}
