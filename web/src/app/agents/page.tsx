"use client";

import Link from "next/link";
import { type FormEvent, useState } from "react";

import { GrantEditor, limits } from "@/components/grant";
import { useCan, useShell } from "@/components/shell";
import { ActionTable } from "@/components/table";
import { Dialog, Head, Load, Sign } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, dateTime, finding } from "@/lib/format";
import { useParam } from "@/lib/state";
import type { ActionRow, Agent, Grant } from "@/lib/types";

type Open = { kind: "new" } | { kind: "key"; name: string; key: string } | { kind: "grant"; grant: Grant | null } | { kind: "rotate" } | { kind: "off" } | null;

export default function Agents() {
  const agents = useApi<Agent[]>("/agents", ["agents", "approval", "action"]);
  const admin = useCan("admin");
  const { say } = useShell();
  const [chosen, setChosen] = useParam("id");
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const agent = agents.data?.find((a) => a.id === chosen) ?? agents.data?.[0];
  const recent = useApi<{ items: ActionRow[] }>(agent ? `/actions?limit=8&agent=${encodeURIComponent(agent.name)}` : null, ["action", "approval"]);

  function show(next: Open) {
    setError(null);
    setOpen(next);
  }
  async function act(work: () => Promise<Open>) {
    setBusy(true);
    setError(null);
    try {
      setOpen(await work());
      agents.reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name"));
    const tags = String(form.get("tags")).split(",").map((t) => t.trim()).filter(Boolean);
    void act(async () => {
      const made = await api<{ id: string; api_key: string }>("/agents", "POST", { name, description: form.get("description"), tags });
      setChosen(made.id);
      return { kind: "key", name, key: made.api_key };
    });
  };
  const rotate = (event: FormEvent<HTMLFormElement>, a: Agent) => {
    event.preventDefault();
    const grace = Number(new FormData(event.currentTarget).get("grace"));
    void act(async () => {
      const made = await api<{ api_key: string }>(`/agents/${a.id}/rotate`, "POST", { grace_seconds: grace });
      return { kind: "key", name: a.name, key: made.api_key };
    });
  };
  const setStatus = (a: Agent, status: Agent["status"]) =>
    act(async () => {
      await api(`/agents/${a.id}/status`, "POST", { status });
      say(status === "active" ? `${a.name} works again.` : `${a.name} is disabled. Every request it makes is refused.`, () => api(`/agents/${a.id}/status`, "POST", { status: a.status }).then(agents.reload));
      return null;
    });

  return (
    <>
      <Head
        title="Agents"
        end={
          admin && (
            <button className="primary" onClick={() => show({ kind: "new" })}>
              Register agent
            </button>
          )
        }
      >
        Each agent has its own key, its own permissions and its own switch.
      </Head>
      <Load
        from={agents}
        empty={
          <>
            <strong>No agent is registered</strong>Register one to get its key.
          </>
        }
      >
        {(items) => (
          <div className="cols list">
            <div className="panel flush picker" role="group" aria-label="Agents">
              {items.map((a) => (
                <button key={a.id} aria-pressed={a.id === agent?.id} onClick={() => setChosen(a.id)}>
                  <strong>{a.name}</strong>
                  <span className="soft">{a.status === "disabled" ? "Disabled" : a.last_seen_at ? `Asked ${ago(a.last_seen_at)}` : "No request yet"}</span>
                </button>
              ))}
            </div>
            {agent && (
              <div className="stack" style={{ gap: "var(--gap)" }}>
                <article className="panel">
                  <header>
                    <div>
                      <h2 className="agent-name">{agent.name}</h2>
                      <p className="soft">{agent.description || "No description"}</p>
                    </div>
                    {admin && (
                      <div className="row">
                        <button onClick={() => show({ kind: "rotate" })}>New key</button>
                        {agent.status === "active" ? (
                          <button className="danger" onClick={() => show({ kind: "off" })}>
                            Disable
                          </button>
                        ) : (
                          <button className="primary" disabled={busy} onClick={() => setStatus(agent, "active")}>
                            Enable
                          </button>
                        )}
                      </div>
                    )}
                  </header>
                  {error && !open && (
                    <div className="error" role="alert">
                      {error}
                    </div>
                  )}
                  {agent.status === "disabled" && <p className="warning">Disabled. Every request is refused.</p>}
                  <dl className="facts">
                    <div>
                      <dt>Carries from recent reading</dt>
                      <dd>{[agent.exposure.label !== "public" && `${agent.exposure.label} data`, ...agent.exposure.sensitive_types.map(finding), agent.exposure.injection_level !== "low" && "suspected injection"].filter(Boolean).join(", ") || "nothing sensitive"}</dd>
                    </div>
                    <div>
                      <dt>Tags</dt>
                      <dd>{agent.tags.join(", ") || "none"}</dd>
                    </div>
                    <div>
                      <dt>Registered</dt>
                      <dd>{dateTime(agent.created_at)}</dd>
                    </div>
                    <div>
                      <dt>{agent.keys.length === 1 ? "Key" : "Keys"}</dt>
                      {agent.keys.map((k) => (
                        <dd key={k.id}>
                          <code>ag_{k.id}_…</code>
                          {k.expires_at && <span className="soft"> until {dateTime(k.expires_at)}</span>}
                        </dd>
                      ))}
                    </div>
                  </dl>
                </article>
                <section className="panel flush">
                  <header>
                    <h2>What it may do</h2>
                    {admin && <button onClick={() => show({ kind: "grant", grant: null })}>Add permission</button>}
                  </header>
                  {agent.grants.length ? (
                    <ul className="grants">
                      {agent.grants.map((g) => (
                        <li key={g.tool}>
                          <Sign decision={g.mode === "approval" ? "require_approval" : "allow"} />
                          <div>
                            <code>{g.tool}</code>
                            <span className="soft"> {g.mode === "approval" ? "a person decides every time" : "the policy decides"}{g.rate_per_minute ? `, ${g.rate_per_minute} a minute at most` : ""}{g.expires_at ? `, until ${dateTime(g.expires_at)}` : ""}</span>
                            <dl className="limits">
                              {Object.entries(g.args).map(([name, c]) => (
                                <div key={name}>
                                  <dt>{name}</dt>
                                  <dd>{limits(c)}</dd>
                                </div>
                              ))}
                            </dl>
                            {g.allow_extra_args && <span className="tag bad">accepts unlisted arguments</span>}
                          </div>
                          {admin && (
                            <button className="link" onClick={() => show({ kind: "grant", grant: g })}>
                              Change<span className="sr"> {g.tool}</span>
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="soft pad">Nothing yet, so every request is refused.</p>
                  )}
                </section>
                <section className="panel flush">
                  <header>
                    <h2>What it asked for lately</h2>
                    <Link href={`/activity/?agent=${encodeURIComponent(agent.name)}`}>All its activity</Link>
                  </header>
                  <Load from={recent}>{({ items: rows }) => (rows.length ? <ActionTable rows={rows} short /> : <p className="soft pad">Nothing yet. <Link href="/sdk/">Connect it</Link></p>)}</Load>
                </section>
              </div>
            )}
          </div>
        )}
      </Load>

      {open?.kind === "new" && (
        <Dialog title="Register agent" onClose={() => show(null)}>
          <form onSubmit={create}>
            <label>
              Name <span className="hint">Lower-case letters, digits, - and _</span>
              <input name="name" required pattern="[a-z0-9][a-z0-9_\-]{0,62}" autoFocus />
            </label>
            <label>
              Description
              <input name="description" maxLength={300} />
            </label>
            <label>
              Tags <span className="hint">Separated by commas. Rules can name them.</span>
              <input name="tags" />
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row end">
              <button type="button" onClick={() => show(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Register agent
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "key" && (
        <Dialog title={`Key for ${open.name}`} onClose={() => show(null)}>
          <p>Copy it now. The gateway keeps only a hash and cannot show it again. Give it to the tool or the proxy, not to the model.</p>
          <div className="secret">{open.key}</div>
          <div className="row end">
            <button onClick={() => void navigator.clipboard.writeText(open.key).then(() => say("Key copied."))}>Copy key</button>
            <button className="primary" onClick={() => show(null)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
      {open?.kind === "rotate" && agent && (
        <Dialog title={`New key for ${agent.name}`} onClose={() => show(null)}>
          <form onSubmit={(e) => rotate(e, agent)}>
            <label>
              The current key stops working
              <select name="grace" defaultValue="0">
                <option value="0">immediately</option>
                <option value="600">in 10 minutes</option>
                <option value="86400">in 24 hours</option>
              </select>
            </label>
            {error && <div className="error" role="alert">{error}</div>}
            <div className="row end">
              <button type="button" onClick={() => show(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Make a new key
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "off" && agent && (
        <Dialog title={`Disable ${agent.name}?`} onClose={() => show(null)}>
          <p>Every request it makes is refused until someone enables it again. Requests of it that wait for a person are closed.</p>
          {error && <div className="error" role="alert">{error}</div>}
          <div className="row end">
            <button onClick={() => show(null)}>Cancel</button>
            <button className="danger" disabled={busy} onClick={() => setStatus(agent, "disabled")}>
              Disable agent
            </button>
          </div>
        </Dialog>
      )}
      {open?.kind === "grant" && agent && <GrantEditor agent={agent} grant={open.grant} onClose={() => show(null)} onDone={agents.reload} />}
    </>
  );
}
