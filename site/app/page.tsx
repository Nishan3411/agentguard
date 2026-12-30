import Link from "next/link";
import { Connect } from "@/components/connect";
import { REPO } from "@/components/repo";
import { Seal } from "@/components/seal";
import { Story } from "@/components/story";
import { Try } from "@/components/try";
import { Wall } from "@/components/wall";

const BASE = process.env.NEXT_PUBLIC_BASE ?? "";
const speed: [what: string, p50: string, p95: string][] = [
  ["Read one path", "1.28", "1.38"], ["Mail, 1 KB", "2.47", "2.59"], ["Mail, 20 KB", "25.47", "25.80"], ["Mail, 1 KB, eight agents at once", "17.82", "20.96"],
];
const caught: [set: string, attacks: string, high: string, medium: string][] = [
  ["Public prompt set (deepset)", "60", "12%", "57%"], ["Agent scenarios, synthetic", "120", "35%", "99%"], ["Tool arguments, written here", "40", "30%", "55%"],
];

export default function Home() {
  return (
    <>
      <Story />
      <Try />
      <Seal />
      <Wall />
      <section className="board" aria-labelledby="board-title">
        <div><h2 id="board-title">See the policy. Change the policy.</h2><p>The dashboard draws every rule as a path from tool to outcome. Send a test action along it, or replay last week under your edit before you switch it on.</p></div>
        <figure><img src={`${BASE}/builder.webp`} width={1600} height={1000} loading="lazy" alt="The policy builder: rules drawn as lines from tools through conditions to deny, ask a person and allow" /><figcaption>The policy builder with the demo office’s sample data.</figcaption></figure>
      </section>
      <Connect />
      <section className="numbers" aria-labelledby="n-title">
        <h2 id="n-title">What it costs, and what it misses.</h2>
        <div>
          <h3>Time per decision</h3>
          <div className="wide"><table><thead><tr><th>Request</th><th className="num">Median</th><th className="num">95th percentile</th></tr></thead><tbody>{speed.map(([w, a, b]) => <tr key={w}><td>{w}</td><td className="num">{a} ms</td><td className="num">{b} ms</td></tr>)}</tbody></table></div>
          <p className="fine">Over HTTP, stored durably, on one laptop with nothing else running. Long texts take longer to scan, and one process does all the work.</p>
        </div>
        <div>
          <h3>Prompt injections caught</h3>
          <div className="wide"><table><thead><tr><th>Test set</th><th className="num">Attacks</th><th className="num">At “high”</th><th className="num">At “medium”</th></tr></thead><tbody>{caught.map(([s, n, h, m]) => <tr key={s}><td>{s}</td><td className="num">{n}</td><td className="num">{h}</td><td className="num">{m}</td></tr>)}</tbody></table></div>
          <p className="fine">The default policy reacts at “high”, where most attacks are missed. That is weak, so no rule trusts it alone: a low score never allows anything.</p>
        </div>
      </section>
      <section className="close" aria-labelledby="c-title">
        <h2 id="c-title">Let your agent loose. On a leash.</h2>
        <div>
          <pre className="code" tabIndex={0}>{`git clone ${REPO}\ncd agentguard\npython3.12 -m venv .venv\n.venv/bin/pip install --require-hashes -r requirements.lock\n(cd web && npm ci && npm run build)\n.venv/bin/python -m agentguard serve --demo`}</pre>
          <h3>Before you rely on it</h3>
          <ul className="plain"><li>It controls only what goes through it. Keep credentials away from the agent.</li><li>It sees names, not files. A symbolic link leads wherever it leads.</li><li>Leaks inside the organisation pass the default policy.</li><li>It runs as one process on SQLite and does not scale out.</li></ul>
          <p className="actions"><Link className="button" href="/docs/">Get started</Link><a className="text-link" href={REPO}>Source on GitHub</a></p>
        </div>
      </section>
    </>
  );
}
