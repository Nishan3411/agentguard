"use client";

import { useState } from "react";

const ways: [name: string, about: string, code: string][] = [
  ["Python", "The function runs only after the gateway agrees. Every other outcome raises an exception.", `from agentguard_sdk import AgentGuard

guard = AgentGuard("http://127.0.0.1:7450", api_key,
                   session="chat-42")

@guard.tool("email.send")
def send_email(to: str, subject: str, body: str) -> str:
    ...

# Waits here if a person has to decide.
send_email("partner@northwind.example", "Q3 forecast", text)`],
  ["TypeScript", "Wrap the function once. Callers do not change.", `import { AgentGuard } from "agentguard-sdk";

const guard = new AgentGuard({
  url: "http://127.0.0.1:7450", apiKey, session: "chat-42",
});

const sendEmail = guard.tool("email.send",
  async (args: { to: string; body: string }) => { /* ... */ });

// Rejects unless the gateway agrees.
await sendEmail({ to: "partner@northwind.example", body: text });`],
  ["MCP", "Put the proxy where your client starts the server. Neither side changes.", `AGENTGUARD_URL=http://127.0.0.1:7450 \\
AGENTGUARD_API_KEY=ag_... \\
python -m agentguard_sdk.mcp_proxy --name files -- \\
  python my_server.py

# The tool "read" is now checked as mcp.files.read`],
  ["HTTP", "Two requests: ask, then claim the approval if there was one.", `curl http://127.0.0.1:7450/v1/actions \\
  -H "Authorization: Bearer $AGENT_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"tool":"files.read","session":"chat-42",
       "args":{"path":"/docs/../etc/passwd"}}'

{"decision":"deny","layer":"grant",
 "reason":"'path': path contains '..'
           (would resolve to /etc/passwd)", ...}`],
];

export function Connect() {
  const [n, setN] = useState(0), way = ways[n]!;
  const key = (e: React.KeyboardEvent) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); const next = (n + d + ways.length) % ways.length; setN(next); (e.currentTarget.children[next] as HTMLElement).focus(); };
  return (
    <section className="connect" id="connect" aria-labelledby="connect-title">
      <div><h2 id="connect-title">Goes where your tools are.</h2><p className="lede">Give the key for the mailbox to the tool, not to the agent. An agent that holds the password can ignore any gateway.</p></div>
      <div className="ways">
        <div role="tablist" aria-label="Ways to connect" onKeyDown={key}>{ways.map(([name], i) => <button type="button" role="tab" key={name} id={`way-${i}`} aria-selected={i === n} aria-controls="way" tabIndex={i === n ? 0 : -1} onClick={() => setN(i)}>{name}</button>)}</div>
        <div role="tabpanel" id="way" aria-labelledby={`way-${n}`}><p>{way[1]}</p><pre className="code" tabIndex={0}>{way[2]}</pre></div>
      </div>
    </section>
  );
}
