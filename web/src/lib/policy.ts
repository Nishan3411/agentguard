/** The policy language, in the browser: the same rules, operators and precedence as
 *  agentguard/policy.py. It explains and previews. The gateway always decides.
 *  tests/test_web_policy.py runs both on the same cases. */

export type Effect = "deny" | "require_approval" | "allow";
export type Tree = { field: string; op: string; value?: unknown } | { all: Tree[] } | { any: Tree[] } | { not: Tree };
export interface Rule { id: string; effect: Effect; tools: string[]; agents: string[]; tags: string[]; when: Tree | null; reason: string; approval_ttl: number | null; lines?: [number, number] | null }
export interface Check { text: string; result: boolean | null; children?: Check[] }
export interface Step { rule: string; effect: Effect; matched: boolean; skipped?: string; indeterminate?: boolean; conditions?: Check }
export interface Outcome { effect: Effect; rule: string | null; reason: string; trace: Step[] }
export type Facts = Record<string, unknown>;

export const EFFECTS: Effect[] = ["deny", "require_approval", "allow"];
const LABELS = ["public", "internal", "confidential", "restricted"], SEVERITIES = ["none", "low", "medium", "high", "critical"], LEVELS = ["low", "medium", "high"];

/** What the builder offers. `kind` picks the input, `ops` the comparisons that make sense. */
export const FIELDS: { field: string; label: string; kind: "domains" | "label" | "severity" | "level" | "types" | "paths" | "number" | "marks"; ops: string[] }[] = [
  { field: "destinations.domains", label: "destination domains", kind: "domains", ops: ["any_outside_domains", "all_within_domains"] },
  { field: "destinations.paths", label: "file paths", kind: "paths", ops: ["under_path"] },
  { field: "signals.label", label: "marking of the content or folder", kind: "label", ops: ["label_at_least"] },
  { field: "signals.sensitive.max_severity", label: "worst sensitive value", kind: "severity", ops: ["severity_at_least"] },
  { field: "signals.sensitive.types", label: "kinds of sensitive value", kind: "types", ops: ["contains_any"] },
  { field: "signals.injection.level", label: "injection risk of the arguments", kind: "level", ops: ["level_at_least"] },
  { field: "signals.obfuscation", label: "disguised text", kind: "marks", ops: ["contains_any"] },
  { field: "session.label", label: "marking of what the agent read", kind: "label", ops: ["label_at_least"] },
  { field: "session.sensitive_severity", label: "worst value the agent handled", kind: "severity", ops: ["severity_at_least"] },
  { field: "session.injection_level", label: "injection risk of what the agent read", kind: "level", ops: ["level_at_least"] },
  { field: "args.amount", label: "argument “amount”", kind: "number", ops: ["gt", "gte", "lt", "lte"] },
  { field: "time.hour", label: "hour of the day", kind: "number", ops: ["gte", "lt", "gt", "lte"] },
];
export const CHOICES: Record<string, string[]> = { label: LABELS, severity: SEVERITIES, level: LEVELS };
export const OPS: Record<string, string> = {
  eq: "is", ne: "is not", in: "is one of", not_in: "is not one of", contains_any: "contains any of", gt: "is more than", gte: "is at least", lt: "is less than", lte: "is at most", glob: "matches",
  any_outside_domains: "go outside", all_within_domains: "stay inside", under_path: "are under", label_at_least: "is at least", severity_at_least: "is at least", level_at_least: "is at least", exists: "is present",
};
export const fieldLabel = (f: string) => FIELDS.find((x) => x.field === f)?.label ?? f;
export const shown = (v: unknown): string => (Array.isArray(v) ? v.join(", ") : String(v));

class Unclear extends Error {}
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [v]);
const num = (v: unknown): number => { if (typeof v !== "number") throw new Unclear("expected a number"); return v; };
const texts = (v: unknown): string[] => { const l = list(v); if (!l.every((x) => typeof x === "string")) throw new Unclear("expected text"); return l as string[]; };
const rank = (table: string[], v: unknown): number => { const i = typeof v === "string" ? table.indexOf(v) : -1; if (i < 0) throw new Unclear(`unknown level ${String(v)}`); return i; };
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const domain = (name: string, pattern: string): boolean => {
  const n = name.toLowerCase(), p = pattern.toLowerCase();
  return p === "*" || (p.startsWith("*.") ? n.endsWith(p.slice(1)) && n.length > p.length - 1 : n === p);
};
const outside = (a: unknown, b: unknown) => { const p = texts(b); return texts(a).some((d) => !p.some((x) => domain(d.slice(d.lastIndexOf("@") + 1), x))); };
export const glob = (value: string, pattern: string): boolean => new RegExp(`^${pattern.toLowerCase().replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^]*").replace(/\?/g, "[^]")}$`, "u").test(value.toLowerCase());
const clean = (p: string) => p.toLowerCase().replace(/\/+$/, "") || "/";
const under = (a: unknown, b: unknown) => texts(a).some((p) => texts(b).some((x) => { const c = clean(p), d = clean(x); return d === "/" || c === d || c.startsWith(`${d}/`); }));

const OPERATORS: Record<string, (a: unknown, b: unknown) => boolean> = {
  eq: same, ne: (a, b) => !same(a, b), in: (a, b) => list(b).some((x) => same(a, x)), not_in: (a, b) => !list(b).some((x) => same(a, x)),
  contains_any: (a, b) => list(b).some((x) => list(a).some((y) => same(x, y))),
  gt: (a, b) => num(a) > num(b), gte: (a, b) => num(a) >= num(b), lt: (a, b) => num(a) < num(b), lte: (a, b) => num(a) <= num(b),
  glob: (a, b) => texts(a).some((v) => texts(b).some((p) => glob(v, p))),
  any_outside_domains: outside, all_within_domains: (a, b) => list(a).length > 0 && !outside(a, b), under_path: under,
  label_at_least: (a, b) => rank(LABELS, a) >= rank(LABELS, b), severity_at_least: (a, b) => rank(SEVERITIES, a) >= rank(SEVERITIES, b), level_at_least: (a, b) => rank(LEVELS, a) >= rank(LEVELS, b),
};

function lookup(facts: Facts, path: string): unknown {
  let node: unknown = facts;
  for (const part of path.split(".")) {
    if (typeof node !== "object" || node === null || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

export function check(tree: Tree, facts: Facts, vars: Facts): Check {
  if ("field" in tree) {
    const actual = lookup(facts, tree.field), blank = actual === undefined || actual === null;
    if (tree.op === "exists") { const wanted = tree.value ?? true; return { text: `${fieldLabel(tree.field)} ${wanted ? "is present" : "is absent"}`, result: (!blank && actual !== "" && !(Array.isArray(actual) && !actual.length)) === wanted }; }
    const v = tree.value, expected = typeof v === "string" && v.startsWith("$") ? vars[v.slice(1)] : v;
    const text = `${fieldLabel(tree.field)} ${OPS[tree.op] ?? tree.op} ${shown(expected)}`;
    if (blank) return { text: `${text} (nothing there)`, result: false };
    try { return { text: `${text} (${shown(actual) || "none"})`, result: OPERATORS[tree.op]!(actual, expected) }; } catch (e) { if (e instanceof Unclear) return { text: `${text} (${e.message})`, result: null }; throw e; }
  }
  if ("not" in tree) { const c = check(tree.not, facts, vars); return { text: "not", result: c.result === null ? null : !c.result, children: [c] }; }
  const all = "all" in tree, children = (all ? tree.all : (tree as { any: Tree[] }).any).map((t) => check(t, facts, vars)), r = children.map((c) => c.result);
  return { text: all ? "all" : "any", children, result: all ? (r.includes(false) ? false : r.includes(null) ? null : true) : r.includes(true) ? true : r.includes(null) ? null : false };
}

/** Deny beats approval, approval beats allow, and nothing matched means deny. */
export function decide(rules: Rule[], facts: Facts, vars: Facts): Outcome {
  const agent = facts.agent as { name: string; tags?: string[] }, winners = new Map<Effect, Rule>();
  const trace = rules.map((r): Step => {
    const step: Step = { rule: r.id, effect: r.effect, matched: false };
    if (!r.tools.some((t) => glob(facts.tool as string, t))) return { ...step, skipped: "tool" };
    if (!r.agents.some((a) => glob(agent.name, a))) return { ...step, skipped: "agent" };
    if (!(r.tags.length === 1 && r.tags[0] === "*") && !r.tags.some((t) => agent.tags?.includes(t))) return { ...step, skipped: "tags" };
    if (!r.when) step.matched = true;
    else { step.conditions = check(r.when, facts, vars); const got = step.conditions.result; if (got === null) step.indeterminate = true; step.matched = got ?? r.effect !== "allow"; }
    if (step.matched && !winners.has(r.effect)) winners.set(r.effect, r);
    return step;
  });
  for (const effect of EFFECTS) { const w = winners.get(effect); if (w) return { effect, rule: w.id, reason: w.reason, trace }; }
  return { effect: "deny", rule: null, reason: "no rule allows this action (default deny)", trace };
}

/* Writing one rule back as YAML. */
const PLAIN = /^[A-Za-z_][A-Za-z0-9_ .,/()'’-]*$/, WORDS = /^(?:true|false|yes|no|on|off|null|y|n|~)$/i;
export const scalar = (v: unknown): string => (typeof v === "string" && PLAIN.test(v) && !WORDS.test(v) && v === v.trim() ? v : JSON.stringify(v));
const inFlow = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(inFlow).join(", ")}]`;
  const s = scalar(v);
  return typeof v === "string" && /[,[\]{}]/.test(s) && !s.startsWith('"') ? JSON.stringify(v) : v !== null && typeof v === "object" ? JSON.stringify(v) : typeof v === "string" && /^\$[\w]+$/.test(v) ? v : s;
};
function tree(t: Tree, pad: string): string[] {
  if ("field" in t) return [`{field: ${inFlow(t.field)}, op: ${t.op}${t.value === undefined ? "" : `, value: ${inFlow(t.value)}`}}`];
  const [key, value] = Object.entries(t)[0] as [string, Tree | Tree[]];
  const nested = (x: Tree, lead: string) => { const l = tree(x, `${pad}    `); return "field" in x ? [`${lead}${l[0]}`] : [`${lead}${l[0]!.trimStart()}`, ...l.slice(1)]; };
  if (key === "not") return [`${pad}not:`, ...("field" in (value as Tree) ? [`${pad}  ${tree(value as Tree, "")[0]}`] : tree(value as Tree, `${pad}  `))];
  return [`${pad}${key}:`, ...(value as Tree[]).flatMap((x) => nested(x, `${pad}  - `))];
}
const some = (l: string[]) => (l.length === 1 ? (l[0] === "*" ? '"*"' : scalar(l[0])) : inFlow(l));
export function ruleYaml(r: Rule, indent = "  "): string[] {
  const out = [`- id: ${r.id}`, `  effect: ${r.effect}`, `  tools: ${some(r.tools)}`], any = (l: string[]) => l.length === 1 && l[0] === "*";
  if (!any(r.agents)) out.push(`  agents: ${some(r.agents)}`);
  if (!any(r.tags)) out.push(`  tags: ${some(r.tags)}`);
  if (r.effect === "require_approval" && r.approval_ttl) out.push(`  approval_ttl: ${r.approval_ttl}`);
  if (r.reason && r.reason !== r.id) out.push(`  reason: ${scalar(r.reason)}`);
  if (r.when) { if ("field" in r.when) out.push(`  when: ${tree(r.when, "")[0]}`); else out.push("  when:", ...tree(r.when, "    ")); }
  return out.map((l) => indent + l);
}

/** Replace, remove or add one rule by its lines. Everything else in the file stays. */
export function splice(source: string, lines: [number, number] | null, rule: Rule | null): string {
  const text = source.replace(/\n+$/, "").split("\n");
  if (lines) { const indent = /^\s*/.exec(text[lines[0]]!)![0]; text.splice(lines[0], lines[1] - lines[0] + 1, ...(rule ? ruleYaml(rule, indent) : [])); }
  else if (rule) { const first = text.find((l) => /^\s*- /.test(l) && /id:/.test(l)); text.push("", ...ruleYaml(rule, first ? /^\s*/.exec(first)![0] : "  ")); }
  return `${text.join("\n").replace(/\n{3,}/g, "\n\n")}\n`;
}
