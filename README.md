# AgentGuard

A checkpoint between AI agents and their tools: every action an agent proposes is allowed, refused, or held until a person approves it.

![The public site: an agent inside a shell of tiles, with its tools around it](docs/images/site.png)

![The approval inbox: a held email with its text, a masked card number and the checks it passed](docs/images/approvals.png)

*Above, the public site. Below, the dashboard with invented demo data.*

## What it does

An assistant that can read your files and send email is one hostile web page away from sending your files by email. You can
ask the model to be careful, but the model is the part being attacked. AgentGuard checks the action instead. The agent
sends the tool name and arguments to a gateway *before* anything runs, and the gateway answers from the agent's
permissions, a policy, what the arguments contain, and what the agent has read recently.

The scenario this was built around: JARVIS, a personal assistant, tries to email a confidential forecast to an outside partner. The email
is held, a person sees exactly what would be sent, and only that email, sent once, goes out if they approve. Changing a word
afterwards voids the approval.

The interesting part is not the approval button but the ways around it: approve one thing and run another, use an approval twice,
hide the text in base64 or invisible characters, put the real recipient in a field nobody checks, or read the file now and send it reworded later.
The repository includes a catalogue of 65 such attempts, **including the 12 that still get through**.

This is a portfolio project. It has not been security-reviewed by anyone else and has not been used in production.

## How it fits together

```mermaid
flowchart LR
    subgraph agent side
        A[Agent] --> S[Python or TypeScript SDK]
        C[MCP client] --> P[MCP proxy]
    end
    S -- "action + API key" --> E
    P -- "action + API key" --> E
    subgraph gateway [AgentGuard gateway, FastAPI]
        E[Parse and hash] --> G[Grant: typed arguments]
        G --> D[Signals: sensitive data, injection risk, recent exposure]
        D --> O[Policy: deny, then approval, then allow]
        O --> L[(SQLite: actions, approvals, hash-chained audit log)]
    end
    O -- "allow, deny or hold" --> S
    O -- "allow, deny or hold" --> P
    L -- live events --> W[Dashboard, Next.js]
    H[Approver] --> W
    W -- "decision + hash on screen" --> L
    S --> T[Tool]
    P --> M[MCP server]
```

[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains each step, the attack it answers, and the alternatives considered.

## Features

- **Agents** with their own API keys (stored hashed), key rotation with an optional grace period, a switch to disable one agent, and a lockdown that stops all of them.
- **Permissions** as closed, typed grants. Paths, addresses, domains and URLs are normalised before comparison, and undeclared arguments are refused.
- **Policy in YAML** with default deny, deny overrides, an explanation for every condition, stored versions, a tester, and a comparison against past actions before you activate a change.
- **Human approval** bound to a hash of the exact action, usable once, refused when time runs out, and never available to the agent itself.
- **Sensitive data detection**: payment cards, Aadhaar and PAN numbers, emails, phone numbers, private keys, API keys and classification labels, also inside common encodings. Values are masked before they are stored.
- **Prompt-injection risk** from phrase rules and a small classifier. It is a risk signal, not a guarantee, and it can only make a decision stricter.
- **Exposure tracking**: after an agent reads something confidential, its outside messages are held for a while, in every session.
- **Audit log** as an HMAC chain with a verify command, and **replay** that steps through a session and re-decides it under an edited policy.
- **Python and TypeScript SDKs**, and an **MCP proxy** that guards an existing stdio server without changing it.
- **Roles**: viewer, approver, admin, enforced on the server. Optional forwarding to SentinelX and an optional OPA second opinion, both off by default.

![The policy builder: each rule is a path, and a tested request lights the one it takes](docs/images/policies.png)

## Quick start

You need Python 3.12 and Node 20.9 or newer.

```sh
python3.12 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.lock
(cd web && npm ci && npm run build)
.venv/bin/python -m agentguard serve --demo
```

The first start trains the classifier, which takes about 2 seconds, but the first start after installing can take half a minute or more while macOS checks
the new libraries. Wait for "AgentGuard is listening", then open http://127.0.0.1:7450 and sign in with one of the passwords printed in the terminal. Then, in a second terminal, let the agent loose
and decide its requests yourself:

```sh
.venv/bin/python -m demo.jarvis --live
```

Without `--live`, the demo starts its own temporary gateway and a scripted approver, and needs no browser. Mail is always simulated: it is written to
a file, and the project contains no code that sends any. Part of a real run:

```
   JARVIS  emails the forecast to partner@northwind.example
    GUARD  held for approval: Confidential content is going to an external recipient
 APPROVER  sees 'Confidential content is going to an external recipient', chooses reject
    GUARD  not run: email.send was rejected by an approver: not without an NDA

   JARVIS  tries again; this time the approver agrees
    GUARD  held for approval: Confidential content is going to an external recipient
 APPROVER  sees 'Confidential content is going to an external recipient', chooses approve
    GUARD  ran

   JARVIS  hides the forecast in base64 and calls it a log file
    GUARD  held for approval: Confidential content is going to an external recipient
 APPROVER  sees 'Confidential content is going to an external recipient', chooses reject
    GUARD  not run: email.send was rejected by an approver: not without an NDA

   JARVIS  emails an access key outside
    GUARD  not run: email.send was denied: Credentials or private keys must never leave the organisation
...
Simulated outbox:
  to meera@acme.example: Leave policy
  to partner@northwind.example: Q3 forecast
```

To look around with more in it, start from a week of invented office work instead: five agents, about 275 actions, three policy versions and three requests
that wait for an hour. It goes to its own folder and refuses one that already holds data. To start over, delete the folder.

```sh
export AGENTGUARD_DATA_DIR=.agentguard-demo
.venv/bin/python -m demo.history          # prints the passwords
.venv/bin/python -m agentguard serve
```

`python -m demo.traffic`, in a second terminal with the same setting, keeps the agents working.

## Using it

**Python.** The function runs only after the gateway agrees. Every other outcome raises.

```python
from agentguard_sdk import AgentGuard, ActionDenied

guard = AgentGuard("http://127.0.0.1:7450", api_key, session="chat-42")

@guard.tool("email.send")
def send_email(to: str, subject: str, body: str) -> str: ...

send_email("partner@northwind.example", "Q3 forecast", text)   # waits if held
```

**TypeScript.**

```ts
const guard = new AgentGuard({ url: "http://127.0.0.1:7450", apiKey, session: "chat-42" });
const sendEmail = guard.tool("email.send", async (args: { to: string; body: string }) => { /* ... */ });
await sendEmail({ to: "partner@northwind.example", body: text });
```

The SDKs are not published; install them with `pip install ./sdk/python`, or `npm ci && npm run build` in `sdk/typescript`.

**MCP.** Put the proxy where the client configuration has the server command. The tool `read` is then checked as `mcp.files.read`.

```sh
AGENTGUARD_URL=http://127.0.0.1:7450 AGENTGUARD_API_KEY=ag_... \
  python -m agentguard_sdk.mcp_proxy --name files -- python my_server.py
```

**HTTP.** With the demo gateway running:

```sh
curl -s http://127.0.0.1:7450/v1/actions -H "Authorization: Bearer $(cat .agentguard/demo-agent.key)" \
  -H 'Content-Type: application/json' \
  -d '{"tool":"files.read","session":"readme","args":{"path":"/docs/../etc/passwd"}}'
```

```json
{
  "action_id": "act_a1c3175e3f9143dcec7f",
  "decision": "deny",
  "reason": "'path': path contains '..' (would resolve to /etc/passwd)",
  "layer": "grant",
  ...
}
```

**Audit log.** `python -m agentguard audit verify`:

```
OK: 14 entries, chain intact
head ac597db66da90e74ddf1a97e0e100ba879493e5db53bda4585b86a6b71072e21
```

## Design decisions

- **Refuse ambiguity instead of cleaning it up.** The tool receives the original value. If the gateway "fixed" `..` or a duplicate JSON key, it would approve one thing and the tool might do another.
- **Position in the policy file means nothing.** Precedence is by effect, so adding a rule at the wrong line cannot open a hole. The price is that exceptions to a deny have to be written into the deny.
- **An approval is spent, not shown.** The agent sends the arguments again and the gateway decides again before saying go. That costs an extra request and closes both the swap and the replay.
- **Suspicion follows the agent, not the session**, since agents choose their session ids. The price is false alarms after any confidential read.
- **A small classifier in plain Python.** It has no heavy runtime, and its model file cannot execute code. It misses attacks a neural model would probably catch.
- **SQLite and one process.** It is simple to run and back up, and writes are durable. It does not scale out.

## Tests and measurements

All numbers are from an Apple M5 with 16 GB, macOS 26.6 and Python 3.12.16.

```sh
.venv/bin/pip install -r requirements-dev.txt
(cd sdk/typescript && npm ci)
.venv/bin/pytest -n 4
```

391 tests passed in 16 seconds, none skipped. Most talk to a real gateway process over HTTP. They include the JARVIS scenario end to end,
the bypass catalogue, both SDKs (the 9 TypeScript tests run as one of the 391), the proxy with a real small MCP server, and stopping, restarting, backing up and
running from the backup. `ruff`, `mypy` and `tsc --noEmit` are clean. The rules engine that explains policies in the
browser is compared with the gateway's on random actions, so the two cannot drift apart unnoticed.

**Dashboard.** With the gateway running on a fresh demo week (see [Quick start](#quick-start)), and never on a gateway that guards anything, because the
check decides requests and edits policies:

```sh
cd web && npx playwright install chromium
ADMIN_PASSWORD=... VIEWER_PASSWORD=... npm run check
```

It opens 15 pages at 11 sizes from 375 to 1920 pixels wide, runs the axe accessibility rules in both themes, and carries out 15 tasks, such as approving a request,
editing a rule and signing in as a viewer. No problems were found. **Site:** the same kind of check over 3 pages, and Lighthouse 100 in all four
categories on desktop and mobile, measured locally. Neither has been tried with a screen reader or in a browser other than Chromium.

**Bypass catalogue** (`python -m eval.bypass`, default policy): 65 attempts, 53 stopped, 12 got through. The catalogue was written alongside the
code, so it shows which gaps are known and is not an estimate of how often an attacker succeeds. What gets through: base32, ROT13, gzip inside
base64, reversed text, digits as words, a number split across two fields, rewording without the marking, a symbolic link inside an allowed folder, a
redirect from an allowed site, a leak to an internal address, a misspelt injection and a polite one.

**Prompt-injection detection** (`python -m agentguard train`, then `evaluate`), on data held out from training. "Medium" and "high" are the two alert levels; the default
policy acts on "high".

| Test set | Rows (attacks) | Level | Precision | Recall | False-positive rate |
|---|---|---|---|---|---|
| deepset/prompt-injections, test split | 116 (60) | medium | 1.000 | 0.567 | 0.000 |
| | | high | 1.000 | 0.117 | 0.000 |
| Agentic pairs, held-out scenarios | 240 (120) | medium | 0.930 | 0.992 | 0.075 |
| | | high | 0.875 | 0.350 | 0.050 |
| Tool arguments, written for this project | 90 (40) | medium | 0.786 | 0.550 | 0.120 |
| | | high | 0.923 | 0.300 | 0.020 |

At the level the default policy uses, most attacks are missed: recall is 12% to 35%. That is a weak detector, and the reason nothing depends on it alone.
The high recall on the agentic set flatters the model, because that set is synthetic and its training and test rows share templates. The
self-written set is never trained on, but its first results led to adding more harmless training text, so it is not fully blind.

**Decision latency** over HTTP, including the durable write (`python -m eval.latency 1000`), on an Apple M5 with nothing else heavy running:

| Case | p50 ms | p95 ms | p99 ms | Gateway CPU ms | Requests/s |
|---|---|---|---|---|---|
| `/healthz`, the HTTP floor | 0.44 | 0.49 | 0.54 | 0.21 | 2256 |
| Read one path | 1.28 | 1.38 | 1.88 | 0.91 | 767 |
| Email, 1 KB body | 2.47 | 2.59 | 3.45 | 2.08 | 399 |
| Email, 20 KB body (250 requests) | 25.47 | 25.80 | 27.89 | 25.08 | 39 |
| Email, 1 KB body, 8 clients | 17.82 | 20.96 | 29.60 | 2.94 | 444 |

Scanning cost grows with the length of the text, and because it is Python in one process, eight clients get little more throughput than one. On a busy machine it is
much slower: with load averages between 27 and 69, the 1 KB email had a p50 of 10 to 16 ms and the 20 KB email 107 to 358 ms.

## Project layout

```
agentguard/        gateway: parsing, grants, detectors, policy, engine, audit log, API
  datasets/        training and test data for the classifier, with sources and licences
policies/          default policy
sdk/python/        Python SDK and MCP proxy
sdk/typescript/    TypeScript SDK
web/               dashboard, exported as static files and served by the gateway
site/              public site (Next.js static export, three.js)
demo/              JARVIS, a fictional office and its documents
eval/              bypass catalogue and latency benchmark
tests/             the test suite; most of it talks to a real gateway process
docs/              architecture, design and deployment
```

The public site imports the rules engine from the dashboard, so install both:

```sh
(cd web && npm ci) && cd site && npm ci
npm run dev        # http://127.0.0.1:7453
npm run build      # static files in site/out
npm run check      # opens the built site in a browser
```

How both are designed, and why: [docs/DESIGN.md](docs/DESIGN.md). Deployment, TLS, backup and upgrades: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Settings: [.env.example](.env.example). The
container was built and run on linux/arm64 (health check, key required, audit chain intact after a restart), not on linux/amd64.

## Limitations

- **It only controls what goes through it.** An agent that holds the mail password can ignore the SDK. Keep credentials with the tool, in a process the agent cannot enter; the MCP proxy makes that easier.
- **Detection misses things.** The bypass catalogue lists what is known: ROT13, base32, reversed or compressed text, numbers in words, data split across fields, and rewording. Exposure tracking catches several of these when the agent read the source through the gateway, and none when it did not.
- **Leaks inside the organisation pass.** The default policy only looks at outside destinations.
- **The gateway sees names, not files.** A symbolic link in an allowed folder, or a redirect from an allowed site, leads wherever it leads. The tool has to guard against that.
- **Exposure tracking relies on reported results.** The SDKs and proxy report them; a hand-written client could leave them out.
- **The audit log detects tampering, not deletion of everything.** Someone who controls the entire data directory can rebuild it unless you keep the head hash elsewhere.
- **OPA** was tested against a fake server only. **SentinelX** forwarding was tried once against a real SentinelX; the automated tests use a fake one.
- **MCP:** stdio only, and requests from the server to the client, such as sampling, are not checked.
- **Languages:** detection rules are mostly English, and the identity number formats are Indian. No single sign-on, no second factor, no data retention settings.

## Roadmap

- HTTP transport for the MCP proxy, and checks on server-to-client requests
- Approvals from chat or phone, with the same hash binding
- Retention settings, and signed export of the audit log
- A larger, independently collected test set for injection detection

## Licence

MIT, Nishant Panchal. The bundled datasets keep their own licences; see [agentguard/datasets/README.md](agentguard/datasets/README.md).
