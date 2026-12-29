"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";

import { ActionForm, Load, Mark, SignalTags, statusText } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { clock, dateTime, decidedBy } from "@/lib/format";
import type { ActionDetail, ActionRow } from "@/lib/types";

function Activity() {
  const params = useSearchParams();
  const [id, setId] = useState<string | null>(params.get("id"));
  const [decision, setDecision] = useState("");
  const [typed, setTyped] = useState("");
  const [q, setQ] = useState("");
  const [older, setOlder] = useState<ActionRow[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);

  const query = new URLSearchParams({ limit: "40", ...(decision && { decision }), ...(q && { q }) }).toString();
  const list = useApi<{ items: ActionRow[]; more: boolean }>(`/actions?${query}`, ["action", "approval"]);
  const detail = useApi<ActionDetail>(id ? `/actions/${id}` : null, ["action", "approval"]);

  useEffect(() => {
    setOlder([]);
    setMore(null);
  }, [query]);

  function open(next: string) {
    setId(next);
    history.replaceState(null, "", `/activity/?id=${next}`);
    requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: "nearest" }));
  }

  async function loadOlder(before: number) {
    try {
      const page = await api<{ items: ActionRow[]; more: boolean }>(`/actions?${query}&before=${before}`);
      setOlder((rows) => [...rows, ...page.items]);
      setMore(page.more);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Activity</h1>
          <p>Every action an agent proposed, updated live. Select one to see its arguments and the rule that decided it.</p>
        </div>
        <div className="row">
          <label>
            <span className="sr">Search tool, reason or arguments</span>
            <input type="search" placeholder="Search" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </label>
          <label>
            <span className="sr">Decision</span>
            <select value={decision} onChange={(e) => setDecision(e.target.value)}>
              <option value="">All decisions</option>
              <option value="allow">Allowed</option>
              <option value="require_approval">Held</option>
              <option value="deny">Denied</option>
            </select>
          </label>
        </div>
      </div>
      <div ref={detailRef}>{id && <Load from={detail}>{(a) => <ActionForm action={a} />}</Load>}</div>
      <section className="sheet">
        <Load from={list}>
          {(page) => {
            const known = new Set(page.items.map((i) => i.id));
            const rows = [...page.items, ...older.filter((o) => !known.has(o.id))];
            const last = rows.at(-1);
            if (!last) {
              return (
                <div className="empty">
                  <strong>{q || decision ? "No action matches" : "No activity yet"}</strong>
                  {q || decision ? "Change the search or the decision filter." : "Actions appear here as agents make them."}
                </div>
              );
            }
            return (
              <>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Time</th>
                        <th>Decision</th>
                        <th>Action</th>
                        <th>Decided by</th>
                        <th>Signals</th>
                        <th>State</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((a) => (
                        <tr key={a.id} className="pick" aria-selected={a.id === id} onClick={() => open(a.id)}>
                          <td className="num nowrap" title={dateTime(a.ts)}>
                            {clock(a.ts)}
                          </td>
                          <td>
                            <Mark decision={a.decision} />
                          </td>
                          <td className="wrap">
                            <button
                              className="link"
                              onClick={(e) => {
                                e.stopPropagation();
                                open(a.id);
                              }}
                            >
                              {a.tool}
                            </button>
                            <div className="muted small">
                              {a.agent}, {[...a.destinations.domains, ...a.destinations.paths].join(", ") || "no destination"}
                            </div>
                          </td>
                          <td>
                            <code>{decidedBy(a.layer, a.rule_id)}</code>
                          </td>
                          <td>
                            <SignalTags signals={a.signals} />
                          </td>
                          <td className="small">{statusText(a.status)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {(more ?? page.more) && (
                  <div className="pad">
                    <button onClick={() => loadOlder(last.seq)}>Load older actions</button>
                  </div>
                )}
                {error && <div className="error">{error}</div>}
              </>
            );
          }}
        </Load>
      </section>
    </>
  );
}

export default function Page() {
  return (
    <Suspense>
      <Activity />
    </Suspense>
  );
}
