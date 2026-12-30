"use client";

import Link from "next/link";
import { useState } from "react";

import { GrantEditor, limits } from "@/components/grant";
import { useCan } from "@/components/shell";
import { Drawer, Head, Load, Sign } from "@/components/ui";
import { useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { Agent, Grant } from "@/lib/types";

/** The part of a permission that a reader compares across agents. */
function gist(g: Grant): string {
  const all = Object.values(g.args);
  const reach = all.flatMap((c) => [...((c.allowed_domains as string[]) ?? []), ...((c.allowed_paths as string[]) ?? [])]);
  const top = all.find((c) => typeof c.max === "number")?.max;
  const said = [...new Set(reach.map((r) => (r === "*" ? "any domain" : r)))];
  return [said.slice(0, 2).join(", ") + (said.length > 2 ? ` and ${said.length - 2} more` : ""), top !== undefined && `up to ${top}`].filter(Boolean).join(", ") || (all.length ? `${all.length} argument${all.length > 1 ? "s" : ""}` : "no arguments");
}

export default function Permissions() {
  const agents = useApi<Agent[]>("/agents", ["agents"]);
  const admin = useCan("admin");
  const [edit, setEdit] = useState<{ agent: Agent; grant: Grant | null } | null>(null);
  return (
    <>
      <Head title="Permissions">An agent can use a tool only if it has a permission for it, and only with arguments that fit. An empty field means: always refused.</Head>
      <Load
        from={agents}
        empty={
          <>
            <strong>No agent is registered</strong>
            <Link href="/agents/">Register the first one</Link>
          </>
        }
      >
        {(list) => {
          const tools = [...new Set(list.flatMap((a) => a.grants.map((g) => g.tool)))].sort();
          return (
            <section className="panel flush">
              <div className="scroll">
                <table className="matrix">
                  <thead>
                    <tr>
                      <th>Tool</th>
                      {list.map((a) => (
                        <th key={a.id}>
                          <Link href={`/agents/?id=${a.id}`}>{a.name}</Link>
                          {a.status === "disabled" && <span className="tag bad">disabled</span>}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tools.map((t) => (
                      <tr key={t}>
                        <th scope="row">
                          <code>{t}</code>
                        </th>
                        {list.map((a) => {
                          const g = a.grants.find((x) => x.tool === t);
                          return (
                            <td key={a.id}>
                              {g ? (
                                <button onClick={() => setEdit({ agent: a, grant: g })}>
                                  <Sign decision={g.mode === "approval" ? "require_approval" : "allow"} />
                                  <span>
                                    {gist(g)}
                                    <em>{g.mode === "approval" ? "a person, every time" : g.rate_per_minute ? `policy, ${g.rate_per_minute} a minute` : "policy"}</em>
                                  </span>
                                </button>
                              ) : (
                                <span className="none">
                                  <span className="sr">refused</span>
                                </span>
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {admin && (
                      <tr>
                        <th scope="row"><span className="sr">Add</span></th>
                        {list.map((a) => (
                          <td key={a.id}>
                            <button className="add" onClick={() => setEdit({ agent: a, grant: null })}>
                              Add<span className="sr"> a permission for {a.name}</span>
                            </button>
                          </td>
                        ))}
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              <div className="legend pad" style={{ paddingBottom: 12 }}>
                <span>
                  <Sign decision="allow" /> the policy decides each use
                </span>
                <span>
                  <Sign decision="require_approval" /> a person decides each use
                </span>
              </div>
            </section>
          );
        }}
      </Load>
      {edit && (admin ? <GrantEditor agent={edit.agent} grant={edit.grant} onClose={() => setEdit(null)} onDone={agents.reload} /> : edit.grant && <GrantReader agent={edit.agent} grant={edit.grant} onClose={() => setEdit(null)} />)}
    </>
  );
}

function GrantReader({ agent, grant, onClose }: { agent: Agent; grant: Grant; onClose: () => void }) {
  return (
    <Drawer title={`Permission for ${agent.name}`} onClose={onClose}>
      <h3 className="grant-name">
        <code>{grant.tool}</code>
      </h3>
      <p>
        {grant.mode === "approval" ? "A person decides every use." : "The policy decides each use."} {grant.rate_per_minute ? `At most ${grant.rate_per_minute} a minute.` : ""} {grant.expires_at ? `Ends ${dateTime(grant.expires_at)}.` : ""}
      </p>
      <dl className="limits">
        {Object.entries(grant.args).map(([name, c]) => (
          <div key={name}>
            <dt>
              <code>{name}</code>
            </dt>
            <dd>{limits(c)}</dd>
          </div>
        ))}
      </dl>
      <p className="soft">An administrator can change it.</p>
    </Drawer>
  );
}
