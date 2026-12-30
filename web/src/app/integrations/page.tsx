"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { Head, Load } from "@/components/ui";
import { useApi } from "@/lib/api";
import { span } from "@/lib/format";
import type { GatewaySettings } from "@/lib/types";

function Row({ name, on, state, children, set }: { name: string; on: boolean | null; state: string; children: ReactNode; set?: string }) {
  return (
    <li data-on={on === null ? undefined : on ? "yes" : "no"}>
      <div>
        <h2>{name}</h2>
        <p className="state">{state}</p>
      </div>
      <div className="stack">
        <div>{children}</div>
        {set && (
          <pre className="json" tabIndex={0} role="region" aria-label={`Settings for ${name}`}>
            {set}
          </pre>
        )}
      </div>
    </li>
  );
}

export default function Integrations() {
  const settings = useApi<GatewaySettings>("/settings", ["action"]);
  return (
    <>
      <Head title="Integrations">What this gateway is connected to. Connections are set where the gateway starts, not here, so nobody who takes over a browser session can redirect its records.</Head>
      <section className="panel flush">
        <Load from={settings}>
          {(s) => (
            <ul className="wires">
              <Row name="SentinelX" on={Boolean(s.forwarder)} state={s.forwarder ? (s.forwarder.last_error ? "Connected, with a problem" : "Connected") : "Not connected"} set={s.forwarder ? undefined : "SENTINELX_URL=http://127.0.0.1:7200\nSENTINELX_TOKEN=<ingest token>"}>
                {s.forwarder ? (
                  <>
                    <p>{s.forwarder.sent.toLocaleString()} events sent, {s.forwarder.queued} queued, {s.forwarder.dropped} dropped.</p>
                    {s.forwarder.last_error && <p className="error">{s.forwarder.last_error}</p>}
                  </>
                ) : (
                  <p>Sends every audit entry to the SentinelX security console, so an odd agent shows up next to the rest of your logs. If it is down, events wait in a queue, and no decision waits for it.</p>
                )}
              </Row>
              <Row name="Open Policy Agent" on={s.opa} state={s.opa ? "Asked for every action" : "Not connected"} set={s.opa ? undefined : "AGENTGUARD_OPA_URL=http://127.0.0.1:8181/v1/data/agentguard/decision"}>
                <p>A second opinion. It can make a decision stricter and never looser. If it does not answer, the action is refused. It has been tested against a stand-in server, not yet against a real OPA.</p>
              </Row>
              <Row name="MCP servers" on={null} state="Through the proxy" >
                <p>
                  Any server that talks over standard input and output, unchanged. Each tool appears here as <code>mcp.name.tool</code>. Servers over HTTP are not supported yet. <Link href="/sdk/">How to start it</Link>
                </p>
              </Row>
              <Row name="Injection classifier" on={Boolean(s.classifier)} state={s.classifier ? "Loaded" : "Not trained"} set={s.classifier ? undefined : "python -m agentguard train"}>
                {s.classifier ? <p>A small model trained here from {Number(s.classifier.rows).toLocaleString()} texts, {Number(s.classifier.positive).toLocaleString()} of them attacks. It works together with {s.injection_rules.length} phrase rules and only raises suspicion.</p> : <p>Without it only the {s.injection_rules.length} phrase rules look for injections.</p>}
              </Row>
            </ul>
          )}
        </Load>
      </section>
      <section className="panel">
        <h2>Limits in force</h2>
        <Load from={settings}>
          {({ limits: l }) => (
            <dl className="limits tall">
              {(
                [
                  ["A request waits for a person", span(l.approval_ttl), "AGENTGUARD_APPROVAL_TTL, unless the rule says otherwise"],
                  ["An approved action must start within", span(l.claim_window), "fixed"],
                  ["Waiting requests per agent", String(l.max_pending_per_agent), "AGENTGUARD_MAX_PENDING"],
                  ["What an agent read counts for", span(l.taint_window), "AGENTGUARD_TAINT_WINDOW"],
                  ["Whoever registered an agent may approve its actions", l.four_eyes ? "no" : "yes", "AGENTGUARD_FOUR_EYES"],
                  ["A sign-in lasts", span(l.session_hours * 3600), "AGENTGUARD_SESSION_HOURS"],
                  ["Cookies only over HTTPS", l.secure_cookies ? "yes" : "no", "AGENTGUARD_SECURE_COOKIES"],
                ] as const
              ).map(([name, value, set]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    <strong>{value}</strong> <code className="soft">{set}</code>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </Load>
      </section>
    </>
  );
}
