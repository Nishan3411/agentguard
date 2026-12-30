import type { Metadata } from "next";
import Link from "next/link";
import { REPO } from "@/components/repo";

export const metadata: Metadata = { title: "Docs", description: "Start AgentGuard, connect an agent, write a policy, answer requests and check the audit log." };
const settings: [string, string][] = [
  ["AGENTGUARD_PORT", "7450"], ["AGENTGUARD_HOST", "127.0.0.1"], ["AGENTGUARD_DATA_DIR", ".agentguard. Database, audit key, classifier."], ["AGENTGUARD_APPROVAL_TTL", "300 seconds, unless a rule says otherwise"], ["AGENTGUARD_TAINT_WINDOW", "1800 seconds that an agent is remembered as exposed"], ["AGENTGUARD_FOUR_EYES", "off. On: the owner of an agent cannot approve its requests."], ["AGENTGUARD_ALLOWED_HOSTS", "local names only. Set it when you serve other machines."], ["AGENTGUARD_OPA_URL", "none. An optional second opinion that can only be stricter."], ["SENTINELX_URL, SENTINELX_TOKEN", "none. Forwards audit entries."],
];

export default function Docs() {
  return (
    <article className="page">
      <header><h1>Put it between.</h1><p className="lede">You need Python 3.12 and Node 20.9 or newer. The gateway, the dashboard and the demo run on one machine without any account.</p></header>
      <nav className="toc" aria-label="On this page"><a href="#start">Start</a><a href="#demo">Demo office</a><a href="#order">How a decision is made</a><a href="#policy">Policy</a><a href="#grants">Permissions</a><a href="#approvals">Approvals</a><a href="#audit">Audit log</a><a href="#settings">Settings</a></nav>
      <section id="start"><h2>Start</h2><pre className="code" tabIndex={0}>{`git clone ${REPO}\ncd agentguard\npython3.12 -m venv .venv\n.venv/bin/pip install --require-hashes -r requirements.lock\n(cd web && npm ci && npm run build)\n.venv/bin/python -m agentguard serve --demo`}</pre>
        <p>Open <code>http://127.0.0.1:7450</code> and sign in with a password from the terminal. In a second terminal, start the scripted assistant and answer its requests yourself:</p><pre className="code" tabIndex={0}>.venv/bin/python -m demo.jarvis --live</pre></section>
      <section id="demo"><h2>Demo office</h2><p>A week of invented history from five agents, decided by the real gateway, and traffic that keeps coming. Mail, payments and files are simulated.</p><pre className="code" tabIndex={0}>{`export AGENTGUARD_DATA_DIR=.agentguard-demo\n.venv/bin/python -m demo.history\n.venv/bin/python -m agentguard serve\n.venv/bin/python -m demo.traffic      # second terminal`}</pre><p>To start again, delete that folder and run the first command once more.</p></section>
      <section id="order"><h2>How a decision is made</h2><ol className="steps"><li><b>Parse.</b> Ambiguous JSON, such as a key given twice, is refused, not repaired.</li><li><b>Permission.</b> The agent needs a grant for the tool, and every argument must fit it. An argument the grant does not mention is refused.</li><li><b>Content.</b> Detectors look for credentials, card and identity numbers, markings and signs of injection, also inside common encodings.</li><li><b>Memory.</b> What the agent read in the last half hour counts, in every session.</li><li><b>Policy.</b> Deny beats approval, approval beats allow. The order of the rules does not matter.</li><li><b>Record.</b> Values are masked, then the decision is stored and chained into the audit log.</li></ol></section>
      <section id="policy"><h2>Policy</h2><p>One YAML file. Edit it as a graph or as text in the dashboard, test it on one action, and compare it with past actions before you activate it.</p><pre className="code" tabIndex={0}>{`rules:
  - id: hold-confidential-external
    effect: require_approval
    tools: "*"
    approval_ttl: 300
    reason: Confidential content is going to an external recipient
    when:
      all:
        - {field: signals.label, op: label_at_least, value: confidential}
        - {field: destinations.domains, op: any_outside_domains, value: $internal_domains}`}</pre><p>A condition that cannot be evaluated counts against the agent: a deny or approval rule matches, an allow rule does not.</p></section>
      <section id="grants"><h2>Permissions</h2><p>A grant describes the arguments an agent may use, and nothing else. Paths, addresses and URLs are normalised before they are compared.</p><pre className="code" tabIndex={0}>{`{
  "tool": "files.read",
  "args": {
    "path": { "type": "path",
              "allowed_paths": ["/docs"],
              "denied_paths": ["/docs/hr"] }
  },
  "rate_per_minute": 30
}`}</pre></section>
      <section id="approvals"><h2>Approvals</h2><p>A held request shows exactly what would be sent, with hidden characters made visible. The approval is tied to a hash of that action, works once, and must be used within 60 seconds. The gateway decides again at that moment, so a policy change in between still counts. A request nobody answers is refused.</p></section>
      <section id="audit"><h2>Audit log</h2><p>Every entry includes a keyed hash of the one before. A changed or missing entry breaks the chain.</p><pre className="code" tabIndex={0}>{`.venv/bin/python -m agentguard audit verify\nOK: 14 entries, chain intact`}</pre><p>Somebody who controls the whole data directory can rebuild it. Keep the latest hash somewhere else if that matters.</p></section>
      <section id="settings"><h2>Settings</h2><dl className="commands">{settings.map(([k, v]) => <div key={k}><dt className="mono">{k}</dt><dd>{v}</dd></div>)}</dl><p>Containers, TLS, backup and upgrades are in the <a href={`${REPO}/blob/main/docs/DEPLOYMENT.md`}>deployment guide</a>. The reasons behind the design are in the <a href={`${REPO}/blob/main/docs/ARCHITECTURE.md`}>architecture notes</a>, and its known holes in the <Link href="/threats/">bypass catalogue</Link>.</p></section>
    </article>
  );
}
