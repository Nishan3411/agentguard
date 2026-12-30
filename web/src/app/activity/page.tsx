"use client";

import { useEffect, useRef, useState } from "react";

import { useShell } from "@/components/shell";
import { ActionTable } from "@/components/table";
import { DECISIONS, Head, Load, WORD } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { save } from "@/lib/format";
import { useParam, useStored } from "@/lib/state";
import type { ActionRow, Agent } from "@/lib/types";

interface View { name: string; q: string; decision: string; agent: string }
interface Page { items: ActionRow[]; more: boolean }

export default function Activity() {
  const { say, fail } = useShell();
  const agents = useApi<Agent[]>("/agents");
  const [q, setQ] = useParam("q");
  const [decision, setDecision] = useParam("decision");
  const [agent, setAgent] = useParam("agent");
  const [typed, setTyped] = useState(q);
  const [views, setViews] = useStored<View[]>("ag-views", []);
  const [paused, setPaused] = useState(false);
  const [older, setOlder] = useState<ActionRow[]>([]);
  const [more, setMore] = useState<boolean | null>(null);
  const [naming, setNaming] = useState(false);
  const written = useRef(q);

  useEffect(() => {
    if (q !== written.current) setTyped((written.current = q)); // came from a link or the palette
  }, [q]);
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = typed.trim();
      if (next !== written.current) setQ((written.current = next));
    }, 250);
    return () => clearTimeout(timer);
  }, [typed, setQ]);

  const query = new URLSearchParams({ limit: "50", ...(decision && { decision }), ...(q && { q }), ...(agent && { agent }) }).toString();
  const list = useApi<Page>(`/actions?${query}`, paused ? [] : ["action", "approval"]);
  const reload = list.reload;
  useEffect(() => {
    setOlder([]);
    setMore(null);
  }, [query]);
  const filtered = Boolean(q || decision || agent);
  const clear = () => {
    setTyped((written.current = ""));
    setQ(null);
    setDecision(null);
    setAgent(null);
  };
  const apply = (v: View) => {
    setTyped((written.current = v.q));
    setQ(v.q);
    setDecision(v.decision);
    setAgent(v.agent);
  };
  const same = (v: View) => v.q === q && v.decision === decision && v.agent === agent;

  async function further(before: number) {
    try {
      const page = await api<Page>(`/actions?${query}&before=${before}`);
      setOlder((rows) => [...rows, ...page.items]);
      setMore(page.more);
    } catch (e) {
      fail(e);
    }
  }
  /** Everything that matches, up to 2,000, not only what is on the screen. */
  async function download(kind: "csv" | "json") {
    try {
      const rows: ActionRow[] = [];
      let before = "";
      while (rows.length < 2000) {
        const page = await api<Page>(`/actions?${query.replace("limit=50", "limit=200")}${before}`);
        rows.push(...page.items);
        if (!page.more || !page.items.length) break;
        before = `&before=${page.items.at(-1)!.seq}`;
      }
      save("agentguard-actions", rows.map((a) => ({ time: new Date(a.ts * 1000).toISOString(), id: a.id, agent: a.agent, session: a.session, tool: a.tool, decision: a.decision, layer: a.layer, rule: a.rule_id, reason: a.reason, status: a.status, policy_version: a.policy_version, content: a.signals.label, sensitive: a.signals.sensitive.types.join(" "), injection: a.signals.injection.level, destinations: [...a.destinations.emails, ...a.destinations.domains, ...a.destinations.paths].join(" ") })), kind);
      say(`${rows.length} actions saved.`);
    } catch (e) {
      fail(e);
    }
  }

  return (
    <>
      <Head
        title="Live activity"
        end={
          <>
            <button
              aria-pressed={paused}
              onClick={() => {
                if (paused) reload();
                setPaused(!paused);
              }}
            >
              {paused ? "Resume" : "Pause"}
            </button>
            <button onClick={() => download("csv")}>Export CSV</button>
            <button onClick={() => download("json")}>Export JSON</button>
          </>
        }
      >
        {paused ? "Paused. New actions are still checked and recorded, the list just stands still." : "New actions appear at the top as agents ask."}
      </Head>
      <div className="row filters">
        <label style={{ flex: "1 1 240px" }}>
          <span className="sr">Search tools, reasons and arguments</span>
          <input type="search" placeholder="Tool, reason or argument" value={typed} onChange={(e) => setTyped(e.target.value)} style={{ width: "100%" }} />
        </label>
        <div className="seg" role="group" aria-label="Outcome">
          {["", ...DECISIONS].map((d) => (
            <button key={d} aria-pressed={decision === d} onClick={() => setDecision(d)}>
              {d ? WORD[d as keyof typeof WORD] : "All"}
            </button>
          ))}
        </div>
        <label>
          <span className="sr">Agent</span>
          <select value={agent} onChange={(e) => setAgent(e.target.value)}>
            <option value="">All agents</option>
            {agents.data?.map((a) => (
              <option key={a.id} value={a.name}>
                {a.name}
              </option>
            ))}
          </select>
        </label>
        {filtered && (
          <button className="plain" onClick={clear}>
            Clear
          </button>
        )}
      </div>
      {(views.length > 0 || filtered) && (
        <div className="row views">
          <span className="soft">Saved views</span>
          {views.map((v) => (
            <span key={v.name} className="view" data-on={same(v) ? "" : undefined}>
              <button className="link" onClick={() => apply(v)}>
                {v.name}
              </button>
              <button className="plain" aria-label={`Remove the view ${v.name}`} onClick={() => setViews(views.filter((x) => x !== v))}>
                ×
              </button>
            </span>
          ))}
          {filtered && !views.some(same) &&
            (naming ? (
              <form
                className="row"
                onSubmit={(e) => {
                  e.preventDefault();
                  const name = String(new FormData(e.currentTarget).get("name")).trim();
                  if (!name) return;
                  setViews([...views.filter((v) => v.name !== name), { name, q, decision, agent }]);
                  setNaming(false);
                }}
              >
                <input name="name" aria-label="Name of the view" placeholder="Name" maxLength={40} autoFocus required />
                <button>Save</button>
              </form>
            ) : (
              <button className="link" onClick={() => setNaming(true)}>
                Save this view
              </button>
            ))}
        </div>
      )}
      <section className="panel flush" aria-label="Actions">
        <Load from={list}>
          {(page) => {
            const known = new Set(page.items.map((i) => i.id));
            const rows = [...page.items, ...older.filter((o) => !known.has(o.id))];
            const last = rows.at(-1);
            if (!last) {
              return (
                <div className="empty">
                  <strong>{filtered ? "No action matches" : "No activity yet"}</strong>
                  {filtered ? <button className="link" onClick={clear}>Clear the filters</button> : "Actions appear here as agents make them."}
                </div>
              );
            }
            return (
              <>
                <ActionTable rows={rows} />
                {(more ?? page.more) && (
                  <div className="pad" style={{ paddingBottom: 12 }}>
                    <button onClick={() => further(last.seq)}>Load older actions</button>
                  </div>
                )}
              </>
            );
          }}
        </Load>
      </section>
    </>
  );
}
