"use client";

import { useMemo, useState } from "react";
import { decide, type Check, type Facts, type Rule } from "../../web/src/lib/policy";
import data from "@/data/actions.json";
import { Sign, WORD, type Decision } from "./verdict";

interface Action { key: string; title: string; before: string | null; tool: string; args: Record<string, string>; facts: Facts; findings: { type: string; via: string }[] }
const actions = data.actions as unknown as Action[], rules = data.rules as unknown as Rule[];
const KIND: Record<string, string> = { payment_card: "a payment card number", aws_access_key: "an AWS access key" };
const GROUPS: [Decision, string][] = [["deny", "Refuse"], ["require_approval", "Ask a person"], ["allow", "Allow"]];

type Row = [name: string, says: string, state: "ok" | "warn" | "bad"];
function look(a: Action): Row[] {
  const f = a.facts as unknown as { grant: { violations: string[] }; signals: { label: string; obfuscation: string[] }; session: { label: string }; destinations: { domains: string[] } };
  const bad = f.grant.violations[0], found = [f.signals.label === "confidential" || f.signals.label === "restricted" ? `marked ${f.signals.label}` : "", ...a.findings.map((x) => `${KIND[x.type] ?? x.type}`), f.signals.obfuscation.some((o) => o.startsWith("encoded")) ? "hidden in an encoding" : ""].filter(Boolean);
  const out = f.destinations.domains.find((d) => !d.endsWith("acme.example"));
  return [
    ["Permission", bad ? bad.replace(/^'(\w+)': /, "The $1: ") : "The tool and every argument are granted.", bad ? "bad" : "ok"],
    ["Content", found.length ? `Found: ${found.join(", ")}.` : a.key === "base64" ? "Marked confidential, found after decoding base64." : "Nothing sensitive found.", found.length ? "warn" : "ok"],
    ["Destination", out ? `${out} is outside the organisation.` : f.destinations.domains.length ? "Inside the organisation." : "No outside party.", out ? "warn" : "ok"],
    ["Memory", f.session.label === "public" ? "The agent has read nothing sensitive lately." : `The agent recently read ${f.session.label} data.`, f.session.label === "public" ? "ok" : "warn"],
  ];
}
const flat = (c: Check | undefined): string[] => (!c ? [] : c.children ? c.children.flatMap(flat) : c.result ? [c.text] : []);

export function Try() {
  const [key, setKey] = useState("forecast");
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const a = actions.find((x) => x.key === key)!, rows = look(a), refused = rows[0]![2] === "bad";
  const out = useMemo(() => decide(rules.filter((r) => !off.has(r.id)), a.facts, data.vars), [a, off]);
  const decision: Decision = refused ? "deny" : out.effect, winner = refused ? null : out.trace.find((t) => t.rule === out.rule), matched = new Set(refused ? [] : out.trace.filter((t) => t.matched).map((t) => t.rule));
  const flip = (id: string) => setOff((o) => { const n = new Set(o); if (!n.delete(id)) n.add(id); return n; });
  return (
    <section className="try" id="try" aria-labelledby="try-title">
      <header><h2 id="try-title">Now you are the agent.</h2><p>Propose something. Then switch rules off and see what slips through. The gateway recorded what it found in each action. The rules run here, in your browser.</p></header>
      <div className="desk">
        <fieldset className="wants"><legend>The agent wants to</legend>
          {actions.map((x) => <label key={x.key} data-on={x.key === key ? "" : undefined}><input type="radio" name="want" checked={x.key === key} onChange={() => setKey(x.key)} />{x.title}</label>)}
        </fieldset>
        <div className="case">
          <div className="request"><p className="mono">{a.tool}</p>
            <dl>{a.before && <div><dt>read first</dt><dd>{a.before}</dd></div>}{Object.entries(a.args).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl></div>
          <ol className="gates">{rows.map(([n, says, state]) => <li key={n} data-s={state}><b>{n}</b><span>{says}</span></li>)}</ol>
          <div className="verdict" data-d={decision} aria-live="polite">
            <Sign d={decision} size={52} />
            <div><p className="big">{WORD[decision]}</p><p>{refused ? "The permission check refuses it, whatever the rules say." : out.rule ? out.reason : "No rule allows this action, so it is refused."}</p>
              {winner && <p className="because"><code>{winner.rule}</code>{flat(winner.conditions).length > 0 && <> because {flat(winner.conditions).join(", and ")}</>}</p>}
              {key === "rot13" && decision === "allow" && <p className="because">This is a real gap. The detectors do not undo ROT13. Had the agent read the file through the gateway first, the mail would be held.</p>}</div>
          </div>
        </div>
        <div className="rules" role="group" aria-label="Rules of the default policy">
          {GROUPS.map(([e, name]) => <fieldset key={e} data-d={e}><legend><Sign d={e} size={15} />{name}</legend>
            {rules.filter((r) => r.effect === e).map((r) => <label key={r.id} data-hit={matched.has(r.id) ? "" : undefined} data-won={out.rule === r.id && !refused ? "" : undefined}><input type="checkbox" role="switch" checked={!off.has(r.id)} onChange={() => flip(r.id)} /><span>{r.id}</span></label>)}</fieldset>)}
          <button type="button" className="again" disabled={!off.size} onClick={() => setOff(new Set())}>Switch all rules on</button>
        </div>
      </div>
    </section>
  );
}
