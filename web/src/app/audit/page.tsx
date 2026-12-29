"use client";

import { Fragment, useState } from "react";

import { useCan } from "@/components/shell";
import { JsonView, Load } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { AuditEntry, Label } from "@/lib/types";

interface Check {
  ok: boolean;
  entries: number;
  head: string;
  error: string | null;
}

function summary(entry: AuditEntry): string {
  const p = entry.payload;
  return [p.tool, p.agent, p.username, p.prefix, p.reason, p.note].filter((v) => typeof v === "string" && v).join(", ");
}

export default function Audit() {
  const [kind, setKind] = useState("");
  const [before, setBefore] = useState<number[]>([]);
  const cursor = before.at(-1);
  const log = useApi<{ items: AuditEntry[]; more: boolean }>(
    `/audit?limit=50${kind && `&kind=${kind}`}${cursor ? `&before=${cursor}` : ""}`,
    cursor ? [] : ["audit"],
  );
  const labels = useApi<{ prefix: string; label: Label }[]>("/labels");
  const admin = useCan("admin");
  const [open, setOpen] = useState<number | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      setCheck(await api<Check>("/audit/verify", "POST"));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function change(work: () => Promise<unknown>) {
    try {
      await work();
      setError(null);
      labels.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>Audit log</h1>
          <p>Each entry includes a keyed hash of the one before it, so an edited, removed or reordered entry breaks the chain. Sensitive values are masked before they are written.</p>
        </div>
        <button className="primary" onClick={verify} disabled={busy}>
          {busy ? "Checking" : "Verify chain"}
        </button>
      </div>
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {check && (
        <div className={check.ok ? "notice" : "error"} role="status">
          {check.ok ? `All ${check.entries.toLocaleString()} entries are intact.` : `The chain is broken: ${check.error}.`}
          <div className="small">
            Head <code>{check.head}</code>
          </div>
        </div>
      )}
      <section className="sheet">
        <header>
          <label className="row" style={{ display: "flex" }}>
            Show
            <select
              style={{ width: "auto" }}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setBefore([]);
              }}
            >
              <option value="">all entries</option>
              <option value="action.">actions</option>
              <option value="approval.">approvals</option>
              <option value="claim.refused">refused approvals</option>
              <option value="agent.">agents</option>
              <option value="grant.">grants</option>
              <option value="policy.">policies</option>
              <option value="user.">people</option>
              <option value="system.">system</option>
            </select>
          </label>
          <div className="row">
            <button disabled={!before.length} onClick={() => setBefore(before.slice(0, -1))}>
              Newer
            </button>
            <button disabled={!log.data?.more} onClick={() => setBefore([...before, log.data?.items.at(-1)?.seq ?? 0])}>
              Older
            </button>
          </div>
        </header>
        <Load from={log}>
          {({ items }) =>
            items.length ? (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Entry</th>
                      <th>Time</th>
                      <th>Event</th>
                      <th>By</th>
                      <th>Details</th>
                      <th>Hash</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((e) => (
                      <Fragment key={e.seq}>
                        <tr className="pick" aria-selected={open === e.seq} onClick={() => setOpen(open === e.seq ? null : e.seq)}>
                          <td className="num">
                            <button
                              className="link"
                              aria-expanded={open === e.seq}
                              onClick={(event) => {
                                event.stopPropagation();
                                setOpen(open === e.seq ? null : e.seq);
                              }}
                            >
                              {e.seq}
                            </button>
                          </td>
                          <td className="nowrap num">{dateTime(e.ts)}</td>
                          <td>
                            <code>{e.kind}</code>
                          </td>
                          <td>{e.actor.replace(":", " ")}</td>
                          <td className="wrap">{summary(e)}</td>
                          <td>
                            <code title={e.hash}>{e.hash.slice(0, 10)}</code>
                          </td>
                        </tr>
                        {open === e.seq && (
                          <tr>
                            <td colSpan={6}>
                              <JsonView value={{ ...e.payload, previous_hash: e.prev_hash, hash: e.hash }} label={`Entry ${e.seq}`} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <strong>No entries of this kind</strong>Choose another filter.
              </div>
            )
          }
        </Load>
      </section>
      <section className="sheet">
        <header>
          <div>
            <h2>Document labels</h2>
            <span className="muted small">Files under these folders count as classified, whatever their text says.</span>
          </div>
        </header>
        <Load from={labels} empty="No folder is labelled.">
          {(rows) => (
            <table>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.prefix}>
                    <td>
                      <code>{r.prefix}</code>
                    </td>
                    <td>
                      <span className={r.label === "confidential" || r.label === "restricted" ? "tag warn" : "tag"}>{r.label}</span>
                    </td>
                    {admin && (
                      <td style={{ textAlign: "right" }}>
                        <button className="plain" onClick={() => change(() => api(`/labels?prefix=${encodeURIComponent(r.prefix)}`, "DELETE"))}>
                          Remove<span className="sr"> label on {r.prefix}</span>
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Load>
        {admin && (
          <form
            className="pad row"
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const data = new FormData(form);
              void change(() => api("/labels", "PUT", { prefix: data.get("prefix"), label: data.get("label") })).then(() => form.reset());
            }}
          >
            <label style={{ flex: "1 1 220px" }}>
              Folder
              <input name="prefix" required placeholder="/docs/legal" />
            </label>
            <label>
              Label
              <select name="label" defaultValue="confidential">
                <option>internal</option>
                <option>confidential</option>
                <option>restricted</option>
              </select>
            </label>
            <button style={{ alignSelf: "end" }}>Add label</button>
          </form>
        )}
      </section>
    </>
  );
}
