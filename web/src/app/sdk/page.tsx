"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { useShell } from "@/components/shell";
import { Head, Load, Sign } from "@/components/ui";
import { useApi } from "@/lib/api";
import { ago } from "@/lib/format";
import { useParam } from "@/lib/state";
import type { Agent } from "@/lib/types";

const WAYS = ["Python", "TypeScript", "MCP", "HTTP"] as const;
type Way = (typeof WAYS)[number];
const RESULTS: [string, string, string][] = [
  ["Allowed", "The function runs.", "decision: allow"],
  ["Held", "The call waits. After an approval it claims it once and runs.", "decision: require_approval"],
  ["Refused, rejected or out of time", "An exception, and the function does not run.", "ActionDenied, ApprovalRejected, ApprovalExpired"],
  ["The gateway cannot be reached", "An exception too. No answer never means yes.", "GatewayUnavailable"],
];

function code(way: Way, url: string, tool: string): string {
  const name = tool.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "run";
  const camel = name.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());
  if (way === "Python") return `import os
from agentguard_sdk import AgentGuard

guard = AgentGuard("${url}", os.environ["AGENTGUARD_API_KEY"],
                   session="chat-42")

@guard.tool("${tool}")
def ${name}(**args):
    ...  # your code, with the credentials the agent never sees

${name}(...)  # returns the result, waits for a person, or raises`;
  if (way === "TypeScript") return `import { AgentGuard } from "agentguard-sdk";

const guard = new AgentGuard({
  url: "${url}",
  apiKey: process.env.AGENTGUARD_API_KEY!,
  session: "chat-42",
});

const ${camel} = guard.tool("${tool}", async (args: Record<string, unknown>) => {
  // your code, with the credentials the agent never sees
});

await ${camel}({ /* ... */ }); // resolves, waits for a person, or rejects`;
  if (way === "MCP") return `# Where your client's configuration has:  python my_server.py
AGENTGUARD_URL=${url} \\
AGENTGUARD_API_KEY=ag_... \\
python -m agentguard_sdk.mcp_proxy --name files -- \\
  python my_server.py

# The server's tool "read" is then checked as mcp.files.read,
# so that is the name the permission needs.`;
  return `curl ${url}/v1/actions \\
  -H "Authorization: Bearer $AGENTGUARD_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"tool": "${tool}", "session": "chat-42", "args": {}}'

# "allow":            run the tool, then report to /v1/actions/{id}/result
# "require_approval": ask GET /v1/approvals/{id}?wait=25 until it is decided,
#                     then POST /v1/actions/{id}/claim and run it once
# "deny":             do not run it`;
}

export default function Sdk() {
  const agents = useApi<Agent[]>("/agents", ["agents", "action"]);
  const { say } = useShell();
  const [way, setWay] = useState<Way>("Python");
  const [chosen, setChosen] = useParam("agent");
  const [url, setUrl] = useState("http://127.0.0.1:7450");
  useEffect(() => setUrl(location.origin), []);
  return (
    <>
      <Head title="Developer SDK">Put the gateway between the agent and the tool. The key belongs to the tool&apos;s process: an agent that holds the mail password itself can walk around any gateway.</Head>
      <Load
        from={agents}
        empty={
          <>
            <strong>First register an agent</strong>
            <Link href="/agents/">Agents</Link>
          </>
        }
      >
        {(list) => {
          const agent = list.find((a) => a.id === chosen) ?? list[0]!;
          const tool = agent.grants.find((g) => !g.tool.includes("*"))?.tool ?? "files.read";
          const text = code(way, url, tool);
          return (
            <div className="cols wide">
              <section className="panel">
                <header>
                  <div className="seg" role="group" aria-label="Language">
                    {WAYS.map((w) => (
                      <button key={w} aria-pressed={w === way} onClick={() => setWay(w)}>
                        {w}
                      </button>
                    ))}
                  </div>
                  <label className="inline">
                    For
                    <select value={agent.id} onChange={(e) => setChosen(e.target.value)}>
                      {list.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  </label>
                </header>
                <pre className="json sample" tabIndex={0} role="region" aria-label={`${way} example`}>
                  {text}
                </pre>
                <div className="row apart">
                  <button onClick={() => void navigator.clipboard.writeText(text).then(() => say("Copied."))}>Copy</button>
                  <span className="soft">
                    {way === "Python" || way === "MCP" ? <>Install from the repository: <code>pip install ./sdk/python</code></> : way === "TypeScript" ? <>Build it once: <code>cd sdk/typescript && npm ci && npm run build</code></> : "No library needed."}
                  </span>
                </div>
              </section>
              <div className="stack" style={{ gap: "var(--gap)" }}>
                <Waiting agent={agent} key={agent.id} />
                <section className="panel">
                  <h2>What your code sees</h2>
                  <dl className="limits tall">
                    {RESULTS.map(([name, about, is]) => (
                      <div key={name}>
                        <dt>{name}</dt>
                        <dd>
                          {about}
                          <br />
                          <code>{is}</code>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              </div>
            </div>
          );
        }}
      </Load>
    </>
  );
}

/** Turns green the moment the first request of this agent arrives. */
function Waiting({ agent }: { agent: Agent }) {
  const [start] = useState(agent.last_seen_at ?? 0);
  const arrived = (agent.last_seen_at ?? 0) > start;
  return (
    <section className="panel" aria-live="polite">
      <h2>{arrived ? "It works" : "Waiting for a request"}</h2>
      <p className="row waiting" data-on={arrived ? "" : undefined}>
        {arrived ? <Sign decision="allow" size={26} /> : <i aria-hidden="true" />}
        <span style={{ flex: 1 }}>{arrived ? `${agent.name} just asked for something.` : `Run your code. This changes when ${agent.name} sends its next request.`}</span>
      </p>
      <p className="soft">
        {agent.last_seen_at ? `Last request ${ago(agent.last_seen_at)}. ` : "It has never sent one. "}
        {!agent.grants.length && <>It has no permission yet, so the first request will be refused. <Link href="/permissions/">Permissions</Link></>}
      </p>
      <Link href={`/activity/?agent=${encodeURIComponent(agent.name)}`}>Its activity</Link>
    </section>
  );
}
