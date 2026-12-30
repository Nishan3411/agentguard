"use client";

import { useEffect, useId, useState } from "react";

import { CHOICES, type Effect, EFFECTS, fieldLabel, FIELDS, OPS, type Rule, shown, type Step, type Tree } from "@/lib/policy";
import { finding, words } from "@/lib/format";
import { END_NAME, scope } from "./graph";
import { Sign } from "./ui";

/** Keeps what is typed and hands it over when the reader is done with the field. */
export function Text({ value, onDone, label, hint, ...rest }: { value: string; onDone: (v: string) => void; label: string; hint?: string; list?: string; type?: string; min?: number; pattern?: string; placeholder?: string; hideLabel?: boolean; mono?: boolean }) {
  const { hideLabel, mono, ...input } = rest;
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  const done = () => typed !== value && onDone(typed);
  return (
    <label>
      <span className={hideLabel ? "sr" : undefined}>
        {label} {hint && <span className="hint">{hint}</span>}
      </span>
      <input {...input} className={mono ? "mono" : undefined} value={typed} spellCheck={false} onChange={(e) => setTyped(e.target.value)} onBlur={done} onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), done())} />
    </label>
  );
}
const split = (v: string): string[] => v.split(",").map((x) => x.trim()).filter(Boolean);
const FRESH: Tree = { field: "destinations.domains", op: "any_outside_domains", value: "$internal_domains" };
const START: Record<string, unknown> = { domains: "$internal_domains", paths: ["/docs"], label: "confidential", severity: "high", level: "high", types: ["payment_card"], marks: ["invisible_characters"], number: 100 };

function Leaf({ tree, onChange, onRemove }: { tree: Extract<Tree, { field: string }>; onChange: (t: Tree) => void; onRemove: () => void }) {
  const known = FIELDS.find((f) => f.field === tree.field);
  const choices = known && CHOICES[known.kind];
  const custom = !known || !known.ops.includes(tree.op);
  return (
    <div className="leaf">
      <label>
        <span className="sr">What to look at</span>
        <select
          value={tree.field}
          onChange={(e) => {
            const f = FIELDS.find((x) => x.field === e.target.value);
            if (f) onChange({ field: f.field, op: f.ops[0]!, value: START[f.kind] });
          }}
        >
          {!known && <option value={tree.field}>{tree.field}</option>}
          {FIELDS.map((f) => (
            <option key={f.field} value={f.field}>
              {f.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr">Comparison</span>
        <select value={tree.op} onChange={(e) => onChange({ ...tree, op: e.target.value })}>
          {custom && <option value={tree.op}>{OPS[tree.op] ?? tree.op}</option>}
          {known?.ops.map((o) => (
            <option key={o} value={o}>
              {OPS[o]}
            </option>
          ))}
        </select>
      </label>
      {choices ? (
        <label>
          <span className="sr">Value</span>
          <select value={String(tree.value)} onChange={(e) => onChange({ ...tree, value: e.target.value })}>
            {choices.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      ) : (
        <Text
          hideLabel
          mono
          label="Value"
          value={shown(tree.value ?? "")}
          onDone={(v) => {
            const text = v.trim();
            onChange({ ...tree, value: known?.kind === "number" || (custom && typeof tree.value === "number") ? Number(text) || 0 : text.startsWith("$") ? text : custom && !Array.isArray(tree.value) ? text : split(text) });
          }}
        />
      )}
      <button type="button" className="plain" onClick={onRemove} aria-label={`Remove the condition on ${fieldLabel(tree.field)}`}>
        ×
      </button>
    </div>
  );
}

function Group({ tree, onChange, onRemove, top }: { tree: Tree; onChange: (t: Tree | null) => void; onRemove?: () => void; top?: boolean }) {
  if ("field" in tree) return <Leaf tree={tree} onChange={onChange} onRemove={() => (onRemove ? onRemove() : onChange(null))} />;
  const kind = "all" in tree ? "all" : "any" in tree ? "any" : "not";
  const items = "all" in tree ? tree.all : "any" in tree ? tree.any : [tree.not];
  const make = (k: string, list: Tree[]): Tree | null => (!list.length ? null : k === "not" ? { not: list.length === 1 ? list[0]! : { any: list } } : k === "all" ? { all: list } : { any: list });
  const set = (list: Tree[]) => {
    const next = make(kind, list);
    if (next) onChange(next);
    else if (onRemove) onRemove();
    else onChange(null);
  };
  return (
    <fieldset className="cond-group">
      <legend className="row">
        <select aria-label="How the conditions combine" value={kind} onChange={(e) => onChange(make(e.target.value, items))}>
          <option value="all">All of these</option>
          <option value="any">At least one of these</option>
          <option value="not">None of these</option>
        </select>
        {!top && (
          <button type="button" className="plain" onClick={onRemove} aria-label="Remove this group">
            ×
          </button>
        )}
      </legend>
      {items.map((t, i) => (
        <Group key={i} tree={t} onChange={(n) => set(n ? items.map((x, j) => (j === i ? n : x)) : items.filter((_, j) => j !== i))} onRemove={() => set(items.filter((_, j) => j !== i))} />
      ))}
      <div className="row">
        <button type="button" className="link" onClick={() => set([...items, FRESH])}>
          Add a condition
        </button>
        <button type="button" className="link" onClick={() => set([...items, { [kind === "any" ? "all" : "any"]: [FRESH, { field: "signals.label", op: "label_at_least", value: "confidential" }] } as Tree])}>
          Add a group
        </button>
      </div>
    </fieldset>
  );
}

/** One rule, in the order the graph shows it: what it applies to, when, and what happens then. */
export function RuleEditor({ rule, ids, onChange, onRemove, onCopy, locked }: { rule: Rule; ids: string[]; onChange: (r: Rule) => void; onRemove: () => void; onCopy: () => void; locked: boolean }) {
  const name = useId();
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [rule]);
  const list = (v: string) => (split(v).length ? split(v) : ["*"]);
  return (
    <fieldset className="editor" disabled={locked}>
      <legend className="sr">Rule {rule.id}</legend>
      <section>
        <h3>Applies to</h3>
        <Text
          label="Rule name"
          mono
          value={rule.id}
          onDone={(id) => {
            if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(id)) setError("A rule name has letters, digits, - and _ only.");
            else if (ids.includes(id)) setError("Another rule has this name.");
            else onChange({ ...rule, id });
          }}
        />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <Text label="Tools" hint="* stands for anything" mono value={rule.tools.join(", ")} onDone={(v) => onChange({ ...rule, tools: list(v) })} />
        <Text label="Agents" mono value={rule.agents.join(", ")} onDone={(v) => onChange({ ...rule, agents: list(v) })} />
        <Text label="Agent tags" mono value={rule.tags.join(", ")} onDone={(v) => onChange({ ...rule, tags: list(v) })} />
      </section>
      <section>
        <h3>When</h3>
        {rule.when ? (
          <Group top tree={"field" in rule.when ? { all: [rule.when] } : rule.when} onChange={(t) => onChange({ ...rule, when: t && "all" in t && t.all.length === 1 ? t.all[0]! : t })} />
        ) : (
          <>
            <p className="soft">Always. The rule has no condition.</p>
            <button type="button" className="link" onClick={() => onChange({ ...rule, when: FRESH })}>
              Add a condition
            </button>
          </>
        )}
      </section>
      <section>
        <h3>Then</h3>
        <div className="outcomes" role="radiogroup" aria-label="Outcome">
          {EFFECTS.map((e: Effect) => (
            <label key={e} className="check" data-on={rule.effect === e ? "" : undefined}>
              <input type="radio" name={name} checked={rule.effect === e} onChange={() => onChange({ ...rule, effect: e, approval_ttl: e === "require_approval" ? rule.approval_ttl : null })} />
              <Sign decision={e} /> {END_NAME[e]}
            </label>
          ))}
        </div>
        {rule.effect === "require_approval" && <Text label="Seconds to answer" hint="Empty for the gateway's setting" type="number" min={5} value={rule.approval_ttl ? String(rule.approval_ttl) : ""} onDone={(v) => onChange({ ...rule, approval_ttl: Number(v) >= 5 ? Math.round(Number(v)) : null })} />}
        <Text label="Reason" hint="The agent and the approver read it" value={rule.reason} onDone={(v) => onChange({ ...rule, reason: v.trim() || rule.id })} />
        <div className="row">
          <button type="button" onClick={onCopy}>
            Duplicate
          </button>
          <button type="button" className="danger" onClick={onRemove}>
            Remove rule
          </button>
        </div>
      </section>
    </fieldset>
  );
}

const say = (v: unknown) => (Array.isArray(v) ? v.map((x) => finding(String(x))).join(", ") : typeof v === "string" ? words(v).replace("$internal domains", "our domains") : String(v));
function Words({ tree, check }: { tree: Tree; check?: Step["conditions"] }) {
  const mark = check && (check.result === null ? "unknown" : check.result ? "yes" : "no");
  if ("field" in tree)
    return (
      <li data-s={mark}>
        {fieldLabel(tree.field)} {OPS[tree.op] ?? tree.op} {tree.op !== "exists" && <b>{say(tree.value)}</b>}
        {mark && <span className="soft"> ({mark === "unknown" ? "cannot tell" : mark})</span>}
      </li>
    );
  const items = "all" in tree ? tree.all : "any" in tree ? tree.any : [tree.not];
  return (
    <li data-s={mark}>
      {"all" in tree ? "all of these:" : "any" in tree ? "at least one of these:" : "not:"}
      <ul>
        {items.map((t, i) => (
          <Words key={i} tree={t} check={check?.children?.[i]} />
        ))}
      </ul>
    </li>
  );
}

/** The same policy as sentences. The view for phones and screen readers. */
export function RuleList({ rules, selected, onSelect, trace, winner }: { rules: Rule[]; selected: string | null; onSelect: (id: string) => void; trace?: Step[] | null; winner?: string | null }) {
  return (
    <ol className="rules">
      {EFFECTS.flatMap((e) => rules.filter((r) => r.effect === e)).map((r) => {
        const step = trace?.find((s) => s.rule === r.id);
        return (
          <li key={r.id} data-sel={r.id === selected ? "" : undefined} data-win={r.id === winner ? "" : undefined}>
            <Sign decision={r.effect} size={22} />
            <div>
              <button className="link" aria-pressed={r.id === selected} onClick={() => onSelect(r.id)}>
                {r.id}
              </button>
              {step && <span className="tag">{r.id === winner ? "decided" : step.matched ? "matched" : step.skipped ? "other tool or agent" : "did not match"}</span>}
              <p>
                {END_NAME[r.effect]}: {scope(r)}
                {r.when ? ", when" : "."}
              </p>
              {r.when && (
                <ul className="words">
                  <Words tree={r.when} check={step?.conditions} />
                </ul>
              )}
              <p className="soft">{r.reason}</p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
