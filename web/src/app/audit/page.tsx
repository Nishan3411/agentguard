"use client";

import { Fragment, useState } from "react";

import { useShell } from "@/components/shell";
import { Head, JsonView, Load } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { dateTime, save } from "@/lib/format";
import { useParam } from "@/lib/state";
import type { AuditEntry } from "@/lib/types";

interface Check { ok: boolean; entries: number; head: string; error: string | null }
interface Page { items: AuditEntry[]; more: boolean }
const KINDS: [string, string][] = [["", "All entries"], ["action.", "Actions"], ["approval.", "Approvals"], ["claim.refused", "Refused approvals"], ["agent.", "Agents"], ["grant.", "Permissions"], ["policy.", "Policies"], ["label.", "Folder markings"], ["user.", "People"], ["system.", "System"]];
const summary = (e: AuditEntry): string => [e.payload.tool, e.payload.agent, e.payload.username, e.payload.prefix, e.payload.reason, e.payload.note].filter((v) => typeof v === "string" && v).join(", ");

export default function Audit() {
  const [kind, setKind] = useParam("kind");
  const [before, setBefore] = useState<number[]>([]);
  const cursor = before.at(-1);
  const log = useApi<Page>(`/audit?limit=50${kind && `&kind=${kind}`}${cursor ? `&before=${cursor}` : ""}`, cursor ? [] : ["audit"]);
  const { open: openAction, say, fail } = useShell();
  const [open, setOpen] = useState<number | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const [busy, setBusy] = useState(false);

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
  const verify = () => run(async () => setCheck(await api<Check>("/audit/verify", "POST")));
  const download = () =>
    run(async () => {
      const rows: AuditEntry[] = [];
      let from = "";
      while (rows.length < 5000) {
        const page = await api<Page>(`/audit?limit=200${kind && `&kind=${kind}`}${from}`);
        rows.push(...page.items);
        if (!page.more || !page.items.length) break;
        from = `&before=${page.items.at(-1)!.seq}`;
      }
      save("agentguard-audit", rows as unknown as Record<string, unknown>[], "json");
      say(`${rows.length} entries saved.`);
    });

  return (
    <>
      <Head
        title="Audit trail"
        end={
          <>
            <button disabled={busy} onClick={download}>
              Export JSON
            </button>
            <button className="primary" onClick={verify} disabled={busy}>
              {busy ? "Checking" : "Check the chain"}
            </button>
          </>
        }
      >
        Every entry carries a keyed hash of the one before it, so a changed, removed or reordered entry breaks the chain. Sensitive values are masked before they are written.
      </Head>
      {check && (
        <div className={check.ok ? "chain" : "chain broken"} role="status">
          <svg viewBox="0 0 120 24" aria-hidden="true">
            {[0, 1, 2, 3, 4].map((i) => (
              <path key={i} d={`M${8 + i * 23} 3h13l6 9l-6 9h-13l-6 -9z`} opacity={!check.ok && i > 2 ? 0.25 : 1} />
            ))}
          </svg>
          <div>
            <strong>{check.ok ? `All ${check.entries.toLocaleString()} entries are intact.` : `The chain is broken: ${check.error}.`}</strong>
            <p className="wrap">
              Newest hash <code>{check.head}</code>
              {check.ok && ". Keep a copy of it somewhere else: with it you can later prove that the end of the log was not cut off."}
            </p>
          </div>
        </div>
      )}
      <section className="panel flush">
        <header>
          <label className="inline">
            Show
            <select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setBefore([]);
              }}
            >
              {KINDS.map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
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
                <table className="audit">
                  <thead>
                    <tr>
                      <th>Entry</th>
                      <th className="hide-sm">Time</th>
                      <th>Event</th>
                      <th className="hide-sm">By</th>
                      <th>Details</th>
                      <th className="hide-sm">Hash</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((e) => {
                      const flip = () => setOpen(open === e.seq ? null : e.seq);
                      const action = typeof e.payload.action === "string" && e.payload.action.startsWith("act_") ? e.payload.action : null;
                      return (
                        <Fragment key={e.seq}>
                          <tr className="pick" aria-selected={open === e.seq} onClick={flip}>
                            <td>
                              <button
                                className="link num"
                                aria-expanded={open === e.seq}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  flip();
                                }}
                              >
                                {e.seq}
                              </button>
                            </td>
                            <td className="nowrap hide-sm soft">{dateTime(e.ts)}</td>
                            <td>
                              <code>{e.kind}</code>
                            </td>
                            <td className="hide-sm">{e.actor.replace(":", " ")}</td>
                            <td className="wrap">{summary(e)}</td>
                            <td className="hide-sm">
                              <code title={e.hash}>{e.hash.slice(0, 10)}</code>
                            </td>
                          </tr>
                          {open === e.seq && (
                            <tr>
                              <td colSpan={6}>
                                <JsonView value={{ time: new Date(e.ts * 1000).toISOString(), by: e.actor, ...e.payload, previous_hash: e.prev_hash, hash: e.hash }} label={`Entry ${e.seq}`} />
                                {action && (
                                  <button className="link" onClick={() => openAction(action)}>
                                    Open the action
                                  </button>
                                )}
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })}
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
    </>
  );
}
