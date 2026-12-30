"use client";

import Link from "next/link";
import { useMemo } from "react";

import { DECISIONS, Drawer, Head, Load, Mark, Sign, SplitBar, WORD } from "@/components/ui";
import { limits } from "@/components/grant";
import { api, useApi } from "@/lib/api";
import { ago } from "@/lib/format";
import { glob, type Rule } from "@/lib/policy";
import { useParam } from "@/lib/state";
import type { Agent, Analytics, Decision } from "@/lib/types";
import { useEffect, useState } from "react";

interface Tool { name: string; of: Record<Decision, number>; last: number | null; asked: string[]; granted: Agent[] }

export default function Tools() {
  const agents = useApi<Agent[]>("/agents", ["agents"]);
  const month = useApi<Analytics>("/analytics?hours=720", ["action"]);
  const [open, setOpen] = useParam("tool");
  const [rules, setRules] = useState<Rule[]>([]);
  const versions = useApi<{ id: number; active: number }[]>("/policies", ["policy"]);
  const active = versions.data?.find((v) => v.active)?.id;
  useEffect(() => {
    if (!active) return;
    api<{ source: string }>(`/policies/${active}`).then((p) => api<{ rules: Rule[] }>("/policy-parse", "POST", { source: p.source })).then((p) => setRules(p.rules), () => undefined);
  }, [active]);

  const tools = useMemo((): Tool[] => {
    const used = month.data?.tools ?? [];
    const list = agents.data ?? [];
    const names = new Set([...used.map((t) => t.tool), ...list.flatMap((a) => a.grants.map((g) => g.tool))]);
    return [...names]
      .map((name) => {
        const u = used.find((t) => t.tool === name);
        return { name, of: { allow: u?.allow ?? 0, require_approval: u?.require_approval ?? 0, deny: u?.deny ?? 0 }, last: u?.last_at ?? null, asked: u?.agents ?? [], granted: list.filter((a) => a.grants.some((g) => glob(name, g.tool))) };
      })
      .sort((a, b) => Number(!b.granted.length) - Number(!a.granted.length) || a.name.localeCompare(b.name));
  }, [agents.data, month.data]);
  const max = Math.max(1, ...tools.map((t) => DECISIONS.reduce((n, d) => n + t.of[d], 0)));
  const tool = tools.find((t) => t.name === open);
  const unknown = tools.filter((t) => !t.granted.length);

  return (
    <>
      <Head title="Tools">Every tool an agent may use or tried to use in the last 30 days. The gateway knows tools only by name: it checks a call, the tool itself runs where your code runs it.</Head>
      {unknown.length > 0 && (
        <p className="note">
          <strong>{unknown.map((t) => t.name).join(", ")}</strong> {unknown.length === 1 ? "was" : "were"} asked for although no agent has permission. That can be a typing mistake in your code, or an agent that was talked into something.
        </p>
      )}
      <section className="panel flush">
        <Load from={month}>
          {() =>
            tools.length ? (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Tool</th>
                      <th>Who may use it</th>
                      <th className="hide-sm" style={{ width: "26%" }}>Outcomes, 30 days</th>
                      <th className="hide-sm">Last asked</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tools.map((t) => (
                      <tr key={t.name} className="pick" onClick={() => setOpen(t.name)}>
                        <td className="nowrap">
                          <button className="link" onClick={(e) => { e.stopPropagation(); setOpen(t.name); }}>
                            <code>{t.name}</code>
                          </button>
                        </td>
                        <td>{t.granted.length ? t.granted.map((a) => a.name).join(", ") : <span className="tag bad">nobody</span>}</td>
                        <td className="hide-sm">
                          {t.last ? (
                            <>
                              <SplitBar of={t.of} max={max} />
                              <span className="soft small num">{DECISIONS.filter((d) => t.of[d]).map((d) => `${t.of[d]} ${WORD[d].toLowerCase()}`).join(", ")}</span>
                            </>
                          ) : (
                            <span className="soft">never used</span>
                          )}
                        </td>
                        <td className="hide-sm nowrap soft">{t.last ? ago(t.last) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="empty">
                <strong>No tool yet</strong>
                <Link href="/permissions/">Give an agent its first permission</Link>
              </div>
            )
          }
        </Load>
      </section>
      {tool && (
        <Drawer title="Tool" onClose={() => setOpen(null)}>
          <h3 className="grant-name">
            <code>{tool.name}</code>
          </h3>
          <dl className="facts">
            {DECISIONS.map((d) => (
              <div key={d}>
                <dt>{WORD[d]}</dt>
                <dd className="big">{tool.of[d]}</dd>
              </div>
            ))}
          </dl>
          <h2>Who may use it</h2>
          {tool.granted.length ? (
            <ul className="grants inset">
              {tool.granted.map((a) => {
                const g = a.grants.find((x) => glob(tool.name, x.tool))!;
                return (
                  <li key={a.id}>
                    <Sign decision={g.mode === "approval" ? "require_approval" : "allow"} />
                    <div>
                      <Link href={`/agents/?id=${a.id}`}>{a.name}</Link>
                      <dl className="limits">
                        {Object.entries(g.args).map(([name, c]) => (
                          <div key={name}>
                            <dt>{name}</dt>
                            <dd>{limits(c)}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>
              Nobody. {tool.asked.length > 0 && `${tool.asked.join(" and ")} asked for it and was refused. `}
              <Link href="/permissions/">Permissions</Link>
            </p>
          )}
          <h2>Rules that look at it</h2>
          <ul className="grants inset">
            {rules.filter((r) => r.tools.some((t) => glob(tool.name, t))).map((r) => (
              <li key={r.id}>
                <Mark decision={r.effect} />
                <div>
                  <code>{r.id}</code>
                  <p className="soft">{r.reason}{r.when && ", if its conditions hold"}</p>
                </div>
              </li>
            ))}
          </ul>
          <Link href={`/activity/?q=${encodeURIComponent(tool.name)}`}>Its activity</Link>
        </Drawer>
      )}
    </>
  );
}
