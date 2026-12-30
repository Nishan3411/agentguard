"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Graph } from "@/components/graph";
import { RuleEditor, RuleList } from "@/components/rule";
import { useCan, useShell } from "@/components/shell";
import { Dialog, Findings, Icon, Load, Mark, Sign, SignalTags, Trace, WORD } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, decidedBy } from "@/lib/format";
import { type Effect, type Rule, splice } from "@/lib/policy";
import type { Agent, Decision, Finding, PolicyVersion, Replay, Signals, TraceEntry } from "@/lib/types";

interface Parsed { name: string; vars: Record<string, unknown>; rules: Rule[] }
interface Dry { decision: Decision; layer: string; rule_id: string | null; reason: string; trace: TraceEntry[]; facts: { signals: Signals }; findings: Finding[] }
type View = "graph" | "list" | "text";
type Dock = "rule" | "test" | "compare" | "versions";
const DOCK: [Dock, string][] = [["rule", "Rule"], ["test", "Test an action"], ["compare", "Compare with the past"], ["versions", "Versions"]];
const EXAMPLES: [string, string, unknown][] = [
  ["Ordinary mail to a partner", "email.send", { to: "partner@northwind.example", subject: "Meeting", body: "Can we meet on Thursday?" }],
  ["Confidential text to a partner", "email.send", { to: "partner@northwind.example", subject: "Q3 forecast", body: "CONFIDENTIAL: revenue is down 11 percent." }],
  ["A card number to a customer", "email.send", { to: "kim@customer.example", subject: "Your card", body: "We charged 4111 1111 1111 1111 today." }],
  ["Read a finance report", "files.read", { path: "/docs/finance/q3.md" }],
  ["A shell command", "shell.exec", { command: "rm -rf /srv" }],
];
const STASH = "ag-draft";

export default function Policies() {
  const versions = useApi<PolicyVersion[]>("/policies", ["policy"]);
  const agents = useApi<Agent[]>("/agents");
  const admin = useCan("admin");
  const { say, fail } = useShell();
  const active = versions.data?.find((v) => v.active)?.id ?? null;
  const [chosen, setChosen] = useState<number | null>(null);
  const version = chosen ?? active;
  const full = useApi<{ source: string }>(version ? `/policies/${version}` : null);
  const base = full.data?.source ?? null;

  // The text is the policy. Graph, list and form only read it and rewrite single rules in it.
  const [past, setPast] = useState<string[]>([]);
  const [future, setFuture] = useState<string[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [parsed, setParsed] = useState<{ of: string; policy: Parsed } | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  const [view, setView] = useState<View>("graph");
  const [dock, setDock] = useState<Dock>("rule");
  const [selected, setSelected] = useState<string | null>(null);
  const [dry, setDry] = useState<Dry | null>(null);
  const [impact, setImpact] = useState<Replay | null>(null);
  const [saving, setSaving] = useState<"draft" | "activate" | null>(null);
  const [busy, setBusy] = useState(false);
  const edited = source !== null && base !== null && source !== base;
  const queued = useRef<{ id: string | null; next: Rule | null } | null>(null);
  const dockRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (matchMedia("(max-width: 760px)").matches) setView("list");
    try {
      const kept = JSON.parse(sessionStorage.getItem(STASH) ?? "null") as { version: number; source: string } | null;
      if (kept) {
        setChosen(kept.version);
        setSource(kept.source);
      }
    } catch {
      /* nothing kept */
    }
  }, []);
  useEffect(() => {
    if (base !== null) setSource((s) => s ?? base);
  }, [base]);
  useEffect(() => {
    if (edited) sessionStorage.setItem(STASH, JSON.stringify({ version, source }));
    else if (base !== null && source !== null) sessionStorage.removeItem(STASH);
  }, [edited, version, source, base]);
  useEffect(() => {
    if (source === null) return;
    setDry(null);
    setImpact(null);
    let stale = false;
    const timer = setTimeout(() => {
      api<Parsed>("/policy-parse", "POST", { source }).then(
        (policy) => {
          if (stale) return;
          setParsed({ of: source, policy });
          setWrong(null);
        },
        (e: Error) => !stale && setWrong(e.message),
      );
    }, view === "text" ? 350 : 0);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // Changing the view does not change the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  const change = useCallback(
    (next: string) => {
      if (source === null || next === source) return;
      setPast((p) => [...p.slice(-99), source]);
      setFuture([]);
      setSource(next);
    },
    [source],
  );
  const undo = useCallback(() => {
    const last = past.at(-1);
    if (last === undefined || source === null) return;
    setPast(past.slice(0, -1));
    setFuture([source, ...future]);
    setSource(last);
  }, [past, future, source]);
  const redo = useCallback(() => {
    const next = future[0];
    if (next === undefined || source === null) return;
    setFuture(future.slice(1));
    setPast([...past, source]);
    setSource(next);
  }, [past, future, source]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z" || (e.target as HTMLElement).closest("input, textarea")) return;
      e.preventDefault();
      (e.shiftKey ? redo : undo)();
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, [undo, redo]);

  const rules = useMemo(() => parsed?.policy.rules ?? [], [parsed]);
  const fresh = parsed?.of === source && !wrong; // line numbers belong to exactly this text
  const rule = rules.find((r) => r.id === selected);
  const flow = fresh && rule && !rule.lines; // written on one line or in a flow list: only the text view can edit it safely
  const pick = (id: string) => {
    setSelected(id);
    setDock("rule");
  };
  const write = (old: Rule | null, next: Rule | null) => {
    if (source === null || !parsed) return;
    setSelected(next?.id ?? null);
    if (!fresh) {
      queued.current = { id: old?.id ?? null, next }; // line numbers are on their way
      return;
    }
    if (old && !old.lines) return;
    change(splice(source, old ? old.lines! : null, next));
    // Show it at once; the gateway's reading of the new text replaces this a moment later.
    const list = old ? rules.flatMap((r) => (r === old ? (next ? [next] : []) : [r])) : [...rules, next!];
    setParsed({ of: "", policy: { ...parsed.policy, rules: list } });
  };
  useEffect(() => {
    const q = queued.current;
    if (!fresh || !q) return;
    queued.current = null;
    write(q.id ? (rules.find((r) => r.id === q.id) ?? null) : null, q.next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fresh]);
  const free = (name: string) => {
    let id = name;
    for (let i = 2; rules.some((r) => r.id === id); i++) id = `${name}-${i}`;
    return id;
  };
  const add = () => {
    write(null, { id: free("new-rule"), effect: "require_approval", tools: ["email.*"], agents: ["*"], tags: ["*"], when: null, reason: "Describe why", approval_ttl: null });
    setDock("rule");
  };
  const show = (id: number) => {
    if (edited && !confirm("Leave the unsaved changes?")) return;
    sessionStorage.removeItem(STASH);
    setChosen(id);
    setSource(null);
    setPast([]);
    setFuture([]);
    setSelected(null);
  };
  async function run(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  }
  const compare = () => run(async () => setImpact(await api<Replay>("/policy-impact", "POST", { source })));
  const activate = (id: number) =>
    run(async () => {
      const before = active;
      await api(`/policies/${id}/activate`, "POST", {});
      versions.reload();
      say(`Version ${id} is active.`, before ? () => api(`/policies/${before}/activate`, "POST", {}).then(versions.reload) : undefined);
    });
  const store = (note: string, on: boolean) =>
    run(async () => {
      const before = active;
      const made = await api<{ id: number }>("/policies", "POST", { source, note, activate: on });
      sessionStorage.removeItem(STASH);
      versions.reload();
      setChosen(made.id);
      setPast([]);
      setFuture([]);
      setSaving(null);
      say(on ? `Version ${made.id} is saved and active.` : `Saved as version ${made.id}. The active policy did not change.`, on && before ? () => api(`/policies/${before}/activate`, "POST", {}).then(versions.reload) : undefined);
    });
  const winner = dry?.layer === "policy" ? dry.rule_id : null;
  const seen = dry ? { trace: dry.trace, winner } : {};

  return (
    <>
      <div className="head tight">
        <h1>Policy builder</h1>
        <p>Refuse beats hold, hold beats allow, and what no rule allows is refused. The order of the rules does not matter.</p>
      </div>
      {!versions.data && !versions.error && <div className="builder" style={{ height: "80vh" }} />}
      {(versions.data || versions.error) && <Load from={versions}>
        {(list) => (
          <section className="builder" aria-label="Policy builder">
            <div className="bar">
              <label>
                <span className="sr">Version</span>
                <select value={version ?? ""} onChange={(e) => show(Number(e.target.value))}>
                  {list.map((v) => (
                    <option key={v.id} value={v.id}>
                      Version {v.id}
                      {v.active ? ", active" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <div className="seg" role="group" aria-label="View">
                {(["graph", "list", "text"] as const).map((v) => (
                  <button key={v} aria-pressed={view === v} className={v === "graph" ? "hide-sm" : undefined} onClick={() => setView(v)}>
                    {v[0]!.toUpperCase() + v.slice(1)}
                  </button>
                ))}
              </div>
              {admin && (
                <>
                  <button className="plain" onClick={undo} disabled={!past.length} aria-label="Undo">
                    <Icon d="M8 5 4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3" />
                  </button>
                  <button className="plain" onClick={redo} disabled={!future.length} aria-label="Redo">
                    <Icon d="M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3" />
                  </button>
                  <button onClick={add} disabled={!fresh}>
                    Add rule
                  </button>
                </>
              )}
              <span className="grow" />
              {edited && (
                <>
                  <button className="plain" onClick={() => { change(base!); setSelected(null); }}>
                    Discard
                  </button>
                  <button disabled={!fresh || busy} onClick={() => setSaving("draft")}>
                    Save draft
                  </button>
                  <button className="primary" disabled={!fresh || busy} onClick={() => setSaving("activate")}>
                    Save and activate
                  </button>
                </>
              )}
              {!edited && admin && version !== active && version && (
                <button className="primary" disabled={busy} onClick={() => activate(version)}>
                  Activate version {version}
                </button>
              )}
            </div>
            {wrong && (
              <div className="error" role="alert">
                {wrong} {view !== "text" && "The picture shows the last text that could be read."}
              </div>
            )}
            {!full.data && !full.error && <div className="graph" role="status"><span className="sr">Loading</span></div>}
            {(full.data || full.error) && <Load from={full}>
              {() =>
                view === "text" ? (
                  <textarea className="code source-text" spellCheck={false} readOnly={!admin} aria-label="Policy text" value={source ?? ""} onChange={(e) => change(e.target.value)} />
                ) : !parsed ? (
                  <div className="graph" />
                ) : view === "graph" ? (
                  <Graph rules={rules} selected={selected} onSelect={pick} onEffect={admin ? (r, effect: Effect) => write(r, { ...r, effect, approval_ttl: effect === "require_approval" ? r.approval_ttl : null }) : undefined} {...seen} reached={dry?.decision} />
                ) : (
                  <RuleList rules={rules} selected={selected} onSelect={(id) => { pick(id); requestAnimationFrame(() => dockRef.current?.scrollIntoView({ block: "nearest" })); }} {...seen} />
                )
              }
            </Load>}
            <section className="dock" ref={dockRef} aria-label="Details">
              <div className="tabs" role="tablist" onKeyDown={(e) => {
                const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
                if (!d) return;
                const i = (DOCK.findIndex((t) => t[0] === dock) + d + DOCK.length) % DOCK.length;
                setDock(DOCK[i]![0]);
                (e.currentTarget.children[i] as HTMLElement).focus();
              }}>
                {DOCK.map(([key, name]) => (
                  <button key={key} role="tab" id={`tab-${key}`} aria-selected={dock === key} aria-controls="dock" tabIndex={dock === key ? 0 : -1} onClick={() => setDock(key)}>
                    {name}
                  </button>
                ))}
              </div>
              <div role="tabpanel" id="dock" aria-labelledby={`tab-${dock}`}>
                {dock === "rule" &&
                  (rule ? (
                    <>
                      {flow && <p className="note">This rule is written on one line, so the form cannot change it without touching its neighbours. Use the text view.</p>}
                      <RuleEditor key={rule.id} rule={rule} ids={rules.filter((r) => r !== rule).map((r) => r.id)} locked={!admin || Boolean(flow)} onChange={(r) => write(rule, r)} onRemove={() => write(rule, null)} onCopy={() => write(null, { ...rule, id: free(`${rule.id}-copy`), lines: null })} />
                    </>
                  ) : (
                    <p className="soft">Select a rule to read or change it. {admin && "In the graph you can also drag the handle at the end of a rule to another outcome."} Conditions that stand in a row must all hold; of conditions that stand side by side, one is enough.</p>
                  ))}
                {dock === "test" && <Test agents={agents.data ?? []} source={source} disabled={!fresh} dry={dry} onDry={(d) => { setDry(d); if (d && d.layer === "policy") setSelected(d.rule_id); }} onError={fail} />}
                {dock === "compare" && <Compare impact={impact} busy={busy} disabled={!fresh} onRun={compare} same={!edited && version === active} />}
                {dock === "versions" && (
                  <div className="scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Version</th>
                          <th>What changed</th>
                          <th className="hide-sm">Saved by</th>
                          <th>When</th>
                          <th><span className="sr">Actions</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {list.map((v) => (
                          <tr key={v.id} aria-selected={v.id === version}>
                            <td className="nowrap">
                              {v.id} {Boolean(v.active) && <span className="tag">active</span>}
                            </td>
                            <td className="wrap">{v.note || <span className="soft">no note</span>}</td>
                            <td className="hide-sm">{v.created_by.replace("user:", "")}</td>
                            <td className="nowrap">{ago(v.created_at)}</td>
                            <td className="nowrap">
                              {v.id !== version && (
                                <button className="link" onClick={() => show(v.id)}>
                                  Open<span className="sr"> version {v.id}</span>
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          </section>
        )}
      </Load>}
      {saving && source !== null && <Save mode={saving} source={source} rules={rules} base={version} busy={busy} onClose={() => setSaving(null)} onSave={store} />}
    </>
  );
}

function Test({ agents, source, disabled, dry, onDry, onError }: { agents: Agent[]; source: string | null; disabled: boolean; dry: Dry | null; onDry: (d: Dry | null) => void; onError: (e: unknown) => void }) {
  const [agent, setAgent] = useState("");
  const [tool, setTool] = useState(EXAMPLES[1]![1]);
  const [args, setArgs] = useState(JSON.stringify(EXAMPLES[1]![2], null, 2));
  const [bad, setBad] = useState<string | null>(null);
  const id = agent || agents.find((a) => a.name === "jarvis")?.id || agents[0]?.id || "";
  const tools = [...new Set(agents.flatMap((a) => a.grants.map((g) => g.tool)))].filter((t) => !t.includes("*"));
  async function run() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(args);
      setBad(null);
    } catch {
      setBad("The arguments are not valid JSON.");
      return;
    }
    try {
      onDry(await api<Dry>("/policy-test", "POST", { agent_id: id, tool, args: parsed, source }));
    } catch (e) {
      onDry(null);
      onError(e);
    }
  }
  return (
    <div className="cols test">
      <div className="stack">
        <label>
          Example
          <select
            defaultValue="1"
            onChange={(e) => {
              const x = EXAMPLES[Number(e.target.value)]!;
              setTool(x[1]);
              setArgs(JSON.stringify(x[2], null, 2));
              onDry(null);
            }}
          >
            {EXAMPLES.map(([name], i) => (
              <option key={name} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <div className="two">
          <label>
            Agent
            <select value={id} onChange={(e) => setAgent(e.target.value)}>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tool
            <input className="mono" list="tools" value={tool} onChange={(e) => setTool(e.target.value)} spellCheck={false} />
          </label>
          <datalist id="tools">
            {tools.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </div>
        <label>
          Arguments
          <textarea className="code" rows={6} spellCheck={false} value={args} onChange={(e) => setArgs(e.target.value)} />
        </label>
        {bad && <p className="error" role="alert">{bad}</p>}
        <div className="row">
          <button className="primary" disabled={disabled || !id} onClick={run}>
            Test
          </button>
          <span className="soft">Nothing runs and nothing is recorded.</span>
        </div>
      </div>
      <div className="stack" role="status">
        {dry ? (
          <>
            <p className="reason row">
              <Sign decision={dry.decision} size={30} />
              <span style={{ flex: 1 }}>
                <strong>{WORD[dry.decision]}</strong> by <code>{decidedBy(dry.layer, dry.rule_id)}</code>. {dry.reason}
              </span>
            </p>
            {dry.layer !== "policy" && <p className="note">This was decided before the policy, so changing a rule does not change it.</p>}
            <div><SignalTags signals={dry.facts.signals} /></div>
            <Findings items={dry.findings} />
            <Trace trace={dry.trace} winner={dry.layer === "policy" ? dry.rule_id : null} />
          </>
        ) : (
          <p className="soft">The path the request takes is drawn in the graph. The test includes the agent&apos;s permission and what it read recently.</p>
        )}
      </div>
    </div>
  );
}

function Compare({ impact, busy, disabled, onRun, same }: { impact: Replay | null; busy: boolean; disabled: boolean; onRun: () => void; same: boolean }) {
  const { open } = useShell();
  return (
    <div className="stack">
      <div className="row">
        <button className="primary" disabled={busy || disabled} onClick={onRun}>
          {busy ? "Deciding again" : "Decide past actions again"}
        </button>
        <span className="soft">{same ? "This is the active policy, so differences come from older versions." : "Shows what this text would have changed. Nothing runs."}</span>
      </div>
      {impact && (
        <>
          <p className="reason" role="status">
            <strong>{impact.changed}</strong> of the last {impact.total} actions would be decided differently.
            {impact.unfaithful > 0 && ` For ${impact.unfaithful} the original values are stored masked, so their result can be wrong.`}
          </p>
          {impact.steps.length > 0 && (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Then</th>
                    <th>With this text</th>
                    <th className="hide-sm">Because</th>
                  </tr>
                </thead>
                <tbody>
                  {impact.steps.map((s) => (
                    <tr key={s.id} className="pick" onClick={() => open(s.id)}>
                      <td>
                        <button className="link" onClick={(e) => { e.stopPropagation(); open(s.id); }}>
                          {s.tool}
                        </button>
                        <div className="soft small">{ago(s.ts)}</div>
                      </td>
                      <td><Mark decision={s.before.decision} /></td>
                      <td><Mark decision={s.after.decision} /></td>
                      <td className="wrap hide-sm">
                        <code>{decidedBy(s.after.layer, s.after.rule_id)}</code> {s.after.reason}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const bare = (r: Rule) => JSON.stringify({ ...r, lines: null });
/** What will change, before it does. */
function Save({ mode, source, rules, base, busy, onClose, onSave }: { mode: "draft" | "activate"; source: string; rules: Rule[]; base: number | null; busy: boolean; onClose: () => void; onSave: (note: string, activate: boolean) => void }) {
  const [old, setOld] = useState<Rule[] | null>(null);
  const [impact, setImpact] = useState<Replay | null>(null);
  useEffect(() => {
    if (base) api<{ source: string }>(`/policies/${base}`).then((p) => api<Parsed>("/policy-parse", "POST", { source: p.source })).then((p) => setOld(p.rules), () => undefined);
    api<Replay>("/policy-impact", "POST", { source }).then(setImpact, () => undefined);
  }, [base, source]);
  const added = old && rules.filter((r) => !old.some((o) => o.id === r.id));
  const gone = old && old.filter((o) => !rules.some((r) => r.id === o.id));
  const changed = old && rules.filter((r) => old.some((o) => o.id === r.id && bare(o) !== bare(r)));
  const softer = old && changed && [...changed.filter((r) => RANK[r.effect] < RANK[old.find((o) => o.id === r.id)!.effect]), ...gone!.filter((r) => r.effect !== "allow")];
  return (
    <Dialog title={mode === "activate" ? "Save and activate" : "Save as a draft"} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSave(String(new FormData(e.currentTarget).get("note")), mode === "activate");
        }}
      >
        {old && (
          <ul className="changes">
            {added?.map((r) => <li key={r.id}>New rule <code>{r.id}</code></li>)}
            {changed?.map((r) => <li key={r.id}>Changed <code>{r.id}</code></li>)}
            {gone?.map((r) => <li key={r.id}>Removed <code>{r.id}</code></li>)}
            {!added?.length && !changed?.length && !gone?.length && <li>No rule changed, only comments, names or variables.</li>}
          </ul>
        )}
        {softer && softer.length > 0 && <p className="warning">Less strict than before: {softer.map((r) => r.id).join(", ")}.</p>}
        <p role="status">{impact ? `${impact.changed} of the last ${impact.total} actions would have been decided differently.` : "Deciding past actions again"}</p>
        <label>
          What changed <span className="hint">Kept with the version</span>
          <input name="note" maxLength={200} autoFocus />
        </label>
        {mode === "activate" && <p className="soft">It applies to the next action of every agent. You can go back to the version before at any time.</p>}
        <div className="row end">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button className="primary" disabled={busy}>
            {mode === "activate" ? "Save and activate" : "Save draft"}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
const RANK: Record<Effect, number> = { allow: 0, require_approval: 1, deny: 2 };
