// Used by tests/test_web_policy.py. Reads cases on stdin, answers on stdout.
import { decide, ruleYaml, splice, type Facts, type Rule } from "../src/lib/policy.ts";

const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const job = JSON.parse(Buffer.concat(chunks).toString()) as { source: string; vars: Facts; rules: Rule[]; facts: Facts[] };
process.stdout.write(JSON.stringify({
  decisions: job.facts.map((f) => { const d = decide(job.rules, f, job.vars); return { effect: d.effect, rule: d.rule, matched: d.trace.filter((t) => t.matched).map((t) => t.rule), unclear: d.trace.filter((t) => t.indeterminate).map((t) => t.rule) }; }),
  // Every rule written back in place, one after the other.
  rewritten: job.rules.map((r) => splice(job.source, r.lines ?? null, r)),
  removed: job.rules.map((r) => splice(job.source, r.lines ?? null, null)),
  added: splice(job.source, null, { ...job.rules[0]!, id: "added" }),
  alone: job.rules.map((r) => ruleYaml(r).join("\n")),
}));
