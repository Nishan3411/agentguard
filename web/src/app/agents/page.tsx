"use client";

import { type FormEvent, useState } from "react";

import { useCan } from "@/components/shell";
import { Dialog, Load } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { ago, dateTime, finding } from "@/lib/format";
import type { Agent, Grant, Json } from "@/lib/types";

const NEW_GRANT = `{
  "tool": "email.send",
  "mode": "policy",
  "args": {
    "to": { "type": "email", "allowed_domains": ["*.acme.example"] },
    "subject": { "type": "string", "max_length": 200 },
    "body": { "type": "string", "multiline": true }
  },
  "rate_per_minute": 30
}`;

function describe(constraint: Record<string, Json>): string {
  const { type, required, ...rest } = constraint;
  const parts = Object.entries(rest)
    .filter(([, v]) => v !== false && !(Array.isArray(v) && !v.length))
    .map(([k, v]) => `${k.replaceAll("_", " ")} ${Array.isArray(v) ? v.join(", ") : typeof v === "object" ? "set" : String(v)}`);
  return `${String(type)}${required === false ? ", optional" : ""}${parts.length ? `; ${parts.join("; ")}` : ""}`;
}

type Open = { kind: "new" } | { kind: "key"; name: string; key: string } | { kind: "grant"; text: string } | { kind: "rotate" } | { kind: "remove"; tool: string } | null;

export default function Agents() {
  const agents = useApi<Agent[]>("/agents", ["agents", "approval"]);
  const admin = useCan("admin");
  const [chosen, setChosen] = useState<string | null>(null);
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const agent = agents.data?.find((a) => a.id === chosen) ?? agents.data?.[0];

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
  const saveGrant = (a: Agent, text: string) =>
    act(async () => {
      let spec: unknown;
      try {
        spec = JSON.parse(text);
      } catch {
        throw new Error("This is not valid JSON.");
      }
      await api(`/agents/${a.id}/grants`, "PUT", spec);
      return null;
    });
  const setStatus = (a: Agent) =>
    act(async () => {
      await api(`/agents/${a.id}/status`, "POST", { status: a.status === "active" ? "disabled" : "active" });
      return null;
    });

  return (
    <>
      <div className="head">
        <div>
          <h1>Agents</h1>
          <p>An agent can use only the tools it is granted, and only with arguments that fit the grant.</p>
        </div>
        {admin && (
          <button className="primary" onClick={() => show({ kind: "new" })}>
            Register agent
          </button>
        )}
      </div>
      {error && !open && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <Load
        from={agents}
        empty={
          <>
            <strong>No agent is registered</strong>Register one to get its API key.
          </>
        }
      >
        {(items) => (
          <div className="cols list">
            <div className="sheet picker" role="group" aria-label="Agents">
              {items.map((a) => (
                <button key={a.id} aria-pressed={a.id === agent?.id} onClick={() => setChosen(a.id)}>
                  <strong>{a.name}</strong>
                  <span className="muted small">
                    {a.status === "disabled" ? "Disabled" : a.last_seen_at ? `Last request ${ago(a.last_seen_at)}` : "No request yet"}
                  </span>
                </button>
              ))}
            </div>
            {agent && (
              <article className="sheet">
                <header>
                  <div>
                    <h2>{agent.name}</h2>
                    <span className="muted small">{agent.description || "No description"}</span>
                  </div>
                  {admin && (
                    <div className="row">
                      <button onClick={() => show({ kind: "rotate" })}>Rotate key</button>
                      <button className={agent.status === "active" ? "danger" : ""} disabled={busy} onClick={() => setStatus(agent)}>
                        {agent.status === "active" ? "Disable agent" : "Enable agent"}
                      </button>
                    </div>
                  )}
                </header>
                <dl className="fields">
                  <div className={`field w3 ${agent.status === "disabled" ? "alert" : ""}`}>
                    <dt>Status</dt>
                    <dd>{agent.status === "active" ? "Active" : "Disabled, all requests denied"}</dd>
                  </div>
                  <div className="field w3">
                    <dt>Tags</dt>
                    <dd>{agent.tags.join(", ") || "none"}</dd>
                  </div>
                  <div className="field w6">
                    <dt>Recent exposure</dt>
                    <dd>
                      {[
                        agent.exposure.label !== "public" && `${agent.exposure.label} data`,
                        ...agent.exposure.sensitive_types.map(finding),
                        agent.exposure.injection_level !== "low" && "suspected prompt injection",
                      ]
                        .filter(Boolean)
                        .join(", ") || "nothing sensitive"}
                    </dd>
                  </div>
                  <div className="field w12">
                    <dt>Active keys</dt>
                    <dd>
                      {agent.keys.map((k) => (
                        <div key={k.id}>
                          <code>ag_{k.id}_…</code> <span className="muted small">created {dateTime(k.created_at)}{k.expires_at && `, stops working ${dateTime(k.expires_at)}`}</span>
                        </div>
                      ))}
                    </dd>
                  </div>
                </dl>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Granted tool</th>
                        <th>Allowed arguments</th>
                        <th>Limits</th>
                        {admin && (
                          <th>
                            <span className="sr">Change</span>
                          </th>
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {agent.grants.map((g: Grant) => (
                        <tr key={g.tool}>
                          <td>
                            <code>{g.tool}</code>
                          </td>
                          <td className="wrap">
                            {Object.entries(g.args).map(([name, c]) => (
                              <div key={name}>
                                <code>{name}</code> <span className="muted small">{describe(c)}</span>
                              </div>
                            ))}
                            {!Object.keys(g.args).length && <span className="muted">none</span>}
                            {g.allow_extra_args && <span className="tag warn">also undeclared arguments</span>}
                          </td>
                          <td className="small">
                            {g.mode === "approval" && <div>approval every time</div>}
                            {g.rate_per_minute ? `${g.rate_per_minute} a minute` : g.mode !== "approval" && <span className="muted">policy only</span>}
                          </td>
                          {admin && (
                            <td className="nowrap">
                              <button className="plain" onClick={() => show({ kind: "grant", text: JSON.stringify(g, null, 2) })}>
                                Edit<span className="sr"> {g.tool}</span>
                              </button>
                              <button className="plain" onClick={() => show({ kind: "remove", tool: g.tool })}>
                                Remove<span className="sr"> {g.tool}</span>
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {!agent.grants.length && <div className="empty">This agent has no grants, so every request is denied.</div>}
                </div>
                {admin && (
                  <div className="pad">
                    <button onClick={() => show({ kind: "grant", text: NEW_GRANT })}>Add grant</button>
                  </div>
                )}
              </article>
            )}
          </div>
        )}
      </Load>

      {open?.kind === "new" && (
        <Dialog title="Register agent" onClose={() => show(null)}>
          <form onSubmit={create} style={{ padding: 0 }}>
            <label>
              Name <span className="hint">Lower-case letters, digits, - and _</span>
              <input name="name" required pattern="[a-z0-9][a-z0-9_\-]{0,62}" autoFocus />
            </label>
            <label>
              Description
              <input name="description" maxLength={300} />
            </label>
            <label>
              Tags <span className="hint">Separated by commas. Policies can match them.</span>
              <input name="tags" />
            </label>
            {error && <div className="error">{error}</div>}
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
        <Dialog title={`API key for ${open.name}`} onClose={() => show(null)}>
          <p>Copy it now. The gateway stores only a hash and cannot show it again.</p>
          <div className="secret">{open.key}</div>
          <div className="row end">
            <button onClick={() => navigator.clipboard.writeText(open.key)}>Copy key</button>
            <button className="primary" onClick={() => show(null)}>
              Done
            </button>
          </div>
        </Dialog>
      )}
      {open?.kind === "rotate" && agent && (
        <Dialog title={`Rotate the key of ${agent.name}`} onClose={() => show(null)}>
          <form onSubmit={(e) => rotate(e, agent)} style={{ padding: 0 }}>
            <label>
              Current keys stop working
              <select name="grace" defaultValue="0">
                <option value="0">immediately</option>
                <option value="600">in 10 minutes</option>
                <option value="86400">in 24 hours</option>
              </select>
            </label>
            {error && <div className="error">{error}</div>}
            <div className="row end">
              <button type="button" onClick={() => show(null)}>
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                Rotate key
              </button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "grant" && agent && (
        <Dialog title={`Grant for ${agent.name}`} onClose={() => show(null)}>
          <p className="muted small">
            Argument types: string, number, integer, boolean, enum, email, url, path, object, list, any. A grant for the same tool is replaced.
          </p>
          <textarea
            className="code"
            rows={16}
            aria-label="Grant as JSON"
            spellCheck={false}
            value={open.text}
            onChange={(e) => setOpen({ kind: "grant", text: e.target.value })}
          />
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <div className="row end">
            <button onClick={() => show(null)}>Cancel</button>
            <button className="primary" disabled={busy} onClick={() => saveGrant(agent, open.text)}>
              Save grant
            </button>
          </div>
        </Dialog>
      )}
      {open?.kind === "remove" && agent && (
        <Dialog title={`Remove the grant for ${open.tool}?`} onClose={() => show(null)}>
          <p>
            {agent.name} will be denied every use of <code>{open.tool}</code>.
          </p>
          {error && <div className="error">{error}</div>}
          <div className="row end">
            <button onClick={() => show(null)}>Cancel</button>
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api(`/agents/${agent.id}/grants?tool=${encodeURIComponent(open.tool)}`, "DELETE");
                  return null;
                })
              }
            >
              Remove grant
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
