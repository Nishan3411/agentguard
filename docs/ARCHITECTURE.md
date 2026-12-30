# Architecture

How a decision is made, what each part protects against, and why it is built this way. File names are links into the
code; the measurements quoted here are explained in the [README](../README.md#tests-and-measurements).

## The idea

An agent that can read untrusted text can be talked into things. Making the model resist is useful and never complete,
so AgentGuard does not depend on the model at all. It checks the *action*: which agent, which tool, which arguments,
going where, after having read what. The checks are ordinary code with ordinary tests.

Three rules follow, and most of the design comes from them.

1. **Fail closed.** No grant, no matching rule, an unknown type, a full queue, an unreachable gateway: the action does not run.
2. **Decide on exactly what will run.** Ambiguous input is refused, not interpreted, and approvals are bound to a hash.
3. **Detection may only add caution.** No rule says "allow, because it looks harmless".

## A request, step by step

```mermaid
sequenceDiagram
    participant A as Agent (SDK or MCP proxy)
    participant G as Gateway
    participant H as Approver
    A->>G: POST /v1/actions {tool, args, session}
    G->>G: strict parse, hash, assess, decide
    G->>G: one transaction: action, approval, audit entry
    G-->>A: require_approval, approval_id
    A->>G: long poll GET /v1/approvals/ID
    G-->>H: live event
    H->>G: approve, with the hash that was on screen
    G-->>A: approved
    A->>G: POST /v1/actions/ID/claim {tool, args, session}
    G->>G: re-hash, re-decide, spend the approval
    G-->>A: go
    A->>A: run the tool
    A->>G: POST /v1/actions/ID/result
    G->>G: scan the output, remember what the agent has now seen
```

### 1. Parse ([canonical.py](../agentguard/canonical.py))

Two JSON parsers can disagree about `{"to": "a", "to": "b"}`. If the gateway checks one and the tool uses the other, the
check is worthless. Duplicate keys, `NaN`, lone surrogates, integers above 2^53 and oversized trees are refused. What is
left is written in one canonical form, and SHA-256 over agent, session, tool and arguments is the action hash.

### 2. Grant ([permissions.py](../agentguard/permissions.py), [normalize.py](../agentguard/normalize.py))

A grant is a *closed*, typed description of a tool's arguments. An undeclared argument is refused, so nobody has to guess
that some mail tool also accepts `bcc`. Types matter because "matches this pattern" means different things for a path and
a URL:

- `path`: absolute, no `..`, no percent-encoding, no backslash, no control or compatibility characters; containment is
  compared by component, so `/docs-private` is not in `/docs`; denied folders ignore letter case.
- `email`: one bare address per item; internationalised domains are reduced to ASCII; relay forms are refused.
- `url`: scheme, port and host lists; credentials in the URL are refused; old IPv4 spellings such as `2130706433` are decoded
  and private ranges refused.
- `string`: single line unless `multiline` is set. A newline in a subject line is how a `Bcc:` header gets injected.

The principle: one obvious meaning is reduced to that meaning; two possible meanings are refused. Guessing would only
move the bypass into the tool, which receives the original value.

### 3. Signals ([detect/sensitive.py](../agentguard/detect/sensitive.py), [detect/injection.py](../agentguard/detect/injection.py))

**Sensitive data.** Payment cards (Luhn), Aadhaar (Verhoeff), PAN, email addresses, phone numbers, private keys, common
API key formats, and classification labels. Text is first folded: zero-width characters removed, full-width digits and
look-alike letters mapped. The folding keeps an index back to the original so redaction masks the right characters. Base64,
hex, percent and HTML escapes are decoded up to three levels and scanned again; text encoded deeper is marked and held.

**Prompt injection.** Eleven weighted phrase rules combined with noisy-or, plus TF-IDF and logistic regression over words, word pairs
and character 4-grams. Long text is scored in overlapping windows, so one hostile sentence is not averaged away. The model is
trained locally with scikit-learn, exported as JSON and evaluated in plain Python: loading it cannot run code, which a pickle
could. The classifier's probability is scaled by 0.8, so without a phrase rule it tops out at "medium" in practice. Its false positives on
ordinary tool traffic (12% on the self-written set) are why the default policy only acts on "high".

### 4. What the agent has already seen ([engine.py](../agentguard/engine.py), `taint`)

Looking at one message cannot catch an agent that reads a confidential file and then sends it reworded. So every result and
every sensitive argument leaves a mark on the agent: highest label, sensitive types, injection level. Marks last for a window
(30 minutes by default) and cover all of the agent's sessions, because the agent chooses its session ids and could
otherwise start a clean one. A refused attempt to send secrets also marks the agent: it holds the secret, and its next try may be
better disguised.

The cost is false alarms. After reading one confidential file, an agent's harmless external mail is held too.

### 5. Policy ([policy.py](../agentguard/policy.py))

```yaml
- id: hold-confidential-external
  effect: require_approval
  tools: "*"
  reason: Confidential content is going to an external recipient
  when:
    all:
      - {field: signals.label, op: label_at_least, value: confidential}
      - {field: destinations.domains, op: any_outside_domains, value: $internal_domains}
```

Every rule is evaluated; `deny` beats `require_approval` beats `allow`, and no match is a deny. Position in the file has no meaning, so
moving a rule cannot open a hole. A condition has three outcomes: true, false, or *indeterminate* when an operator is given a type
it cannot compare. Indeterminate always counts against the agent: it triggers a deny and does not satisfy an allow. Every condition's
result is kept as a trace, which is what the dashboard shows as the explanation.

`decide()` is a pure function of facts and policy. The policy tester, the comparison with past actions and replay call that
same function, so they cannot drift from the real path. Versions are immutable and stored; one is active, enforced by a unique index.

**OPA (optional).** Facts are posted to `POST {AGENTGUARD_OPA_URL}/v1/data/agentguard/decision` as `input`, and
`{"result": {"effect": ..., "reason": ...}}` is expected back. OPA can only make a decision stricter, and no answer is a deny. The
facts contain unredacted arguments, so OPA must be as trusted as the gateway. Tested against a fake server only, never a real OPA.

### 6. Approval ([engine.py](../agentguard/engine.py), `decide_approval`, `claim`)

| Attack | What stops it |
|---|---|
| Approve A, run B | The claim sends the arguments again and the hash must match |
| Use one approval twice, or from two processes at once | One conditional `UPDATE ... WHERE status = 'approved'`; one caller sees a changed row |
| Screen changes between reading and clicking | The approver's click carries the hash that was displayed; the form never moves to another request by itself |
| Nobody answers | Expiry is a refusal; an approval must be used within 60 seconds |
| Policy, grant or agent changes while waiting | The action is decided again at claim time; disabled agents and lockdown are re-read inside the write transaction |
| Agent approves itself | Agent keys are not accepted by the dashboard API; roles are checked on the server; optional four-eyes blocks the owner |
| Flooding approvers | A limit on open requests per agent |
| Hiding text from the approver | Invisible and direction-changing characters are drawn as code points; masked and shortened text is marked |

### 7. Audit log ([audit.py](../agentguard/audit.py))

Each entry's hash is an HMAC over the previous hash and its own content, written in the same transaction as the change it records.
An action therefore cannot be decided without a log entry, or the reverse. Editing, inserting, reordering or deleting breaks the chain.
Cutting entries off the end leaves a shorter valid chain, so the newest hash is also kept in an anchor file and checked at start-up,
on every write, and by `audit verify`.

What it does not stop: someone with the database, the key *and* the anchor can rebuild everything. Only a copy of the head on
another machine detects that, which is what `audit head` and `verify --expect` are for.

## Enforcement points

The gateway decides; something else has to obey.

- **SDKs** ([Python](../sdk/python/agentguard_sdk/__init__.py), [TypeScript](../sdk/typescript/src/index.ts)) wrap a function. Arguments are copied to JSON
  before the check, and the function gets that copy, so changing a list while approval is pending has no effect. If the output cannot be
  scanned, it is withheld and a distinct error says the action did run. An SDK is only as strong as the process it is in: code
  running beside it can call the original function.
- **MCP proxy** ([mcp_proxy.py](../sdk/python/agentguard_sdk/mcp_proxy.py)) sits between client and stdio server, needs no code change, and can run where the
  agent cannot reach the server directly. Methods are allow-listed, so a method added to MCP later is blocked by default. It forwards its own
  serialisation of the message, not the client's bytes. Requests the *server* makes to the client, such as sampling, pass unchecked.

## Storage and concurrency

SQLite in WAL mode with `synchronous=FULL`: a spent approval must still be spent after a power cut. Writes are serialised by a lock and
`BEGIN IMMEDIATE`; reads use a connection per thread. Expensive work (scanning) is done before the write transaction, and
everything that could have changed meanwhile is read again inside it. One process per data directory: rate limits, the live event hub
and the write lock are in memory.

Live updates use server-sent events that carry only ids and kinds; the browser then fetches through the normal, authorised API.

## Authentication

- People: argon2id passwords, random session tokens stored as SHA-256 digests in `HttpOnly`, `SameSite=Strict` cookies, a custom header against CSRF,
  and limits on failed sign-ins per user and per address.
- Agents: `ag_<id>_<secret>`. The secret has enough entropy that a fast hash (SHA-256) is appropriate, unlike a password. Rotation can leave the old
  key valid for a grace period.

## Replay

Stored facts are masked, and a policy that matches on argument text could decide differently on masked text. Replay therefore runs
the *original* policy version on the stored facts first. If that does not reproduce the recorded decision, the step is marked as not
comparable instead of being presented as a result. Nothing is executed.

## Dashboard

The dashboard is static files served by the gateway and uses the same API as everyone else. Four endpoints exist only for it
([insight.py](../agentguard/api/insight.py)): totals over a period, the effective settings without secrets, a scan of pasted text, and a policy
parsed into the form the builder draws.

The builder shows which rule an action would take while you type, so it has a second copy of the rules engine in TypeScript
([policy.ts](../web/src/lib/policy.ts)). It explains and never decides: every decision comes from the gateway.
[test_web_policy.py](../tests/test_web_policy.py) runs both over the same random actions and fails if they differ.

## Alternatives considered

- **Ask an LLM whether an action is safe.** It reads the same hostile text and can be persuaded by it. It could be a further signal later, not a decision.
- **OPA as the only engine.** Mature and general, but an extra service to run, and per-condition explanations for approvers would have had to be built on top.
- **A neural injection classifier.** Probably better recall, at the price of hundreds of megabytes and more latency per check. The linear model
  misses more, which the measurements show; the design tolerates that because the signal is never the only defence.
- **A signed token instead of claiming.** It would verify offline, but single use needs shared state anyway, and claiming allows re-checking.
