"use client";

import { useState } from "react";

import { api } from "@/lib/api";
import { words } from "@/lib/format";
import type { Agent, Grant, Json } from "@/lib/types";
import { useShell } from "./shell";
import { Dialog, Drawer } from "./ui";

type Arg = { type: string } & Record<string, Json>;
const TYPES: [string, string][] = [["string", "text"], ["email", "mail address"], ["url", "web address"], ["path", "file path"], ["number", "number"], ["integer", "whole number"], ["enum", "one of a list"], ["boolean", "yes or no"], ["any", "anything"], ["list", "list"], ["object", "object"]];
const FRESH: Record<string, Arg> = {
  string: { type: "string", max_length: 200 }, email: { type: "email", allowed_domains: ["*.acme.example"] }, url: { type: "url", allowed_domains: ["*.acme.example"] }, path: { type: "path", allowed_paths: ["/docs"] },
  number: { type: "number", min: 0, max: 100 }, integer: { type: "integer", min: 0, max: 100 }, enum: { type: "enum", values: ["first", "second"] }, boolean: { type: "boolean" }, any: { type: "any" },
};
const list = (v: Json | undefined): string => (Array.isArray(v) ? v.join(", ") : "");
const split = (v: string): string[] => v.split(",").map((x) => x.trim()).filter(Boolean);

/** One argument's limits as a sentence. */
export function limits(c: Arg): string {
  const { type, required, ...rest } = c;
  const said = Object.entries(rest)
    .filter(([, v]) => v !== false && v !== null && !(Array.isArray(v) && !v.length))
    .map(([k, v]) =>
      k === "allowed_domains" ? (list(v) === "*" ? "any domain" : `only ${list(v)}`) : k === "allowed_paths" ? `only under ${list(v)}` : k === "denied_paths" ? `not ${list(v)}` : k === "max_length" ? `up to ${Number(v).toLocaleString()} characters` : k === "multiline" ? "may have line breaks" : k === "values" ? list(v) : k === "min" ? `from ${v}` : k === "max" ? `to ${v}` : k === "max_items" ? `at most ${v}` : `${words(k)}${v === true ? "" : ` ${typeof v === "object" ? "set" : v}`}`,
    );
  return `${TYPES.find((t) => t[0] === type)?.[1] ?? type}${said.length ? `, ${said.join(", ")}` : ""}${required === false ? " (optional)" : ""}`;
}

/** Give, change or take away one permission. The form covers the usual cases, JSON covers all. */
export function GrantEditor({ agent, grant, onClose, onDone }: { agent: Agent; grant: Grant | null; onClose: () => void; onDone: () => void }) {
  const { say } = useShell();
  const [spec, setSpec] = useState<Grant>(grant ?? { tool: "email.send", mode: "policy", args: { to: { type: "email", allowed_domains: ["*.acme.example"] }, subject: { type: "string", max_length: 200 }, body: { type: "string", multiline: true } } as Grant["args"], allow_extra_args: false, rate_per_minute: 30 });
  const [raw, setRaw] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const patch = (p: Partial<Grant>) => setSpec({ ...spec, ...p });
  const args = Object.entries(spec.args) as [string, Arg][];
  const setArgs = (next: [string, Arg][]) => patch({ args: Object.fromEntries(next) as Grant["args"] });
  const setArg = (i: number, c: Arg) => setArgs(args.map((a, j) => (j === i ? [a[0], c] : a)));

  const put = (g: Grant) => api(`/agents/${agent.id}/grants`, "PUT", Object.fromEntries(Object.entries(g).filter(([, v]) => v !== null && v !== undefined && v !== "")));
  async function save() {
    let next = spec;
    if (raw !== null) {
      try {
        next = JSON.parse(raw) as Grant;
      } catch {
        setError("This is not valid JSON.");
        return;
      }
    }
    setBusy(true);
    setError(null);
    try {
      await put(next);
      if (grant && grant.tool !== next.tool) await api(`/agents/${agent.id}/grants?tool=${encodeURIComponent(grant.tool)}`, "DELETE");
      say(`${agent.name}: permission for ${next.tool} saved.`, grant && grant.tool === next.tool ? () => put(grant).then(onDone) : undefined);
      onDone();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  async function remove() {
    if (!grant) return;
    try {
      await api(`/agents/${agent.id}/grants?tool=${encodeURIComponent(grant.tool)}`, "DELETE");
      say(`${agent.name} may no longer use ${grant.tool}.`, () => put(grant).then(onDone));
      onDone();
      onClose();
    } catch (e) {
      setAsking(false);
      setError((e as Error).message);
    }
  }

  return (
    <Drawer title={`Permission for ${agent.name}`} onClose={onClose}>
      <form
        className="grant stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="row apart">
          <h3 className="grant-name">{grant ? <code>{grant.tool}</code> : "New permission"}</h3>
          <div className="seg" role="group" aria-label="Edit as">
            <button
              type="button"
              aria-pressed={raw === null}
              onClick={() => {
                if (raw === null) return;
                try {
                  setSpec(Object.assign({ allow_extra_args: false, args: {}, mode: "policy" }, JSON.parse(raw)) as Grant);
                  setRaw(null);
                  setError(null);
                } catch {
                  setError("This is not valid JSON.");
                }
              }}
            >
              Form
            </button>
            <button type="button" aria-pressed={raw !== null} onClick={() => setRaw(JSON.stringify(spec, null, 2))}>
              JSON
            </button>
          </div>
        </div>
        {raw !== null ? (
          <textarea className="code" rows={24} spellCheck={false} aria-label="Permission as JSON" value={raw} onChange={(e) => setRaw(e.target.value)} />
        ) : (
          <>
            <label>
              Tool <span className="hint">* stands for anything, as in calendar.*</span>
              <input className="mono" required value={spec.tool} spellCheck={false} onChange={(e) => patch({ tool: e.target.value })} />
            </label>
            <div className="two">
              <label>
                Who decides
                <select value={spec.mode} onChange={(e) => patch({ mode: e.target.value as Grant["mode"] })}>
                  <option value="policy">The policy</option>
                  <option value="approval">A person, every time</option>
                </select>
              </label>
              <label>
                At most per minute
                <input type="number" min={1} max={100000} placeholder="no limit" value={spec.rate_per_minute ?? ""} onChange={(e) => patch({ rate_per_minute: e.target.value ? Number(e.target.value) : undefined })} />
              </label>
              <label>
                Ends <span className="hint">Empty: it stays</span>
                <input type="datetime-local" value={spec.expires_at ? new Date((spec.expires_at - new Date().getTimezoneOffset() * 60) * 1000).toISOString().slice(0, 16) : ""} onChange={(e) => patch({ expires_at: e.target.value ? new Date(e.target.value).getTime() / 1000 : undefined })} />
              </label>
            </div>
            <h3>What the arguments may be</h3>
            {args.map(([name, c], i) => (
              <fieldset key={i} className="arg">
                <legend className="sr">Argument {name}</legend>
                <label>
                  Name
                  <input className="mono" required value={name} onChange={(e) => !args.some((a, j) => j !== i && a[0] === e.target.value) && setArgs(args.map((a, j) => (j === i ? [e.target.value, a[1]] : a)))} />
                </label>
                <label>
                  Kind
                  <select value={c.type} onChange={(e) => FRESH[e.target.value] && setArg(i, { ...FRESH[e.target.value]!, required: c.required ?? true })}>
                    {TYPES.filter(([t]) => FRESH[t] || t === c.type).map(([t, n]) => (
                      <option key={t} value={t}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>
                <ArgFields c={c} onChange={(next) => setArg(i, next)} />
                <div className="row apart wide">
                  <label className="check">
                    <input type="checkbox" checked={c.required !== false} onChange={(e) => setArg(i, { ...c, required: e.target.checked })} /> Must be there
                  </label>
                  <button type="button" className="link" onClick={() => setArgs(args.filter((_, j) => j !== i))}>
                    Remove<span className="sr"> argument {name}</span>
                  </button>
                </div>
              </fieldset>
            ))}
            <div className="row">
              <button type="button" onClick={() => setArgs([...args, [`argument${args.length + 1}`, FRESH.string!]])}>
                Add an argument
              </button>
            </div>
            <label className="check">
              <input type="checkbox" checked={spec.allow_extra_args} onChange={(e) => patch({ allow_extra_args: e.target.checked })} /> Also accept arguments that are not listed here
            </label>
            {spec.allow_extra_args && <p className="warning">Unlisted arguments are scanned, but a destination hidden in one of them is not recognised.</p>}
          </>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}
        <div className="row apart">
          <div className="row">
            <button className="primary" disabled={busy}>
              Save permission
            </button>
            <button type="button" onClick={onClose}>
              Cancel
            </button>
          </div>
          {grant && (
            <button type="button" className="danger" onClick={() => setAsking(true)}>
              Take it away
            </button>
          )}
        </div>
      </form>
      {asking && grant && (
        <Dialog title={`Take away ${grant.tool}?`} onClose={() => setAsking(false)}>
          <p>
            Every use of <code>{grant.tool}</code> by {agent.name} is refused from the next request on.
          </p>
          <div className="row end">
            <button onClick={() => setAsking(false)}>Cancel</button>
            <button className="danger" onClick={remove}>
              Take it away
            </button>
          </div>
        </Dialog>
      )}
    </Drawer>
  );
}

function Words({ label, value, onChange, required }: { label: string; value: Json | undefined; onChange: (v: string[]) => void; required?: boolean }) {
  const [typed, setTyped] = useState(list(value));
  return (
    <label className="wide">
      {label}
      <input className="mono" required={required} value={typed} spellCheck={false} onChange={(e) => { setTyped(e.target.value); onChange(split(e.target.value)); }} />
    </label>
  );
}
function ArgFields({ c, onChange }: { c: Arg; onChange: (c: Arg) => void }) {
  const number = (key: string, label: string) => (
    <label key={key}>
      {label}
      <input type="number" step="any" value={typeof c[key] === "number" ? (c[key] as number) : ""} onChange={(e) => { const { [key]: _, ...rest } = c; onChange((e.target.value === "" ? rest : { ...c, [key]: Number(e.target.value) }) as Arg); }} />
    </label>
  );
  const texts = (key: string, label: string, required?: boolean) => <Words key={c.type + key} label={label} value={c[key]} required={required} onChange={(v) => onChange({ ...c, [key]: v })} />;
  const flag = (key: string, label: string) => (
    <label className="check wide">
      <input type="checkbox" checked={c[key] === true} onChange={(e) => onChange({ ...c, [key]: e.target.checked })} /> {label}
    </label>
  );
  switch (c.type) {
    case "string": return <>{number("max_length", "Longest, in characters")}{flag("multiline", "May contain line breaks")}</>;
    case "email": return <>{number("max_items", "Most addresses")}{texts("allowed_domains", "Allowed domains", true)}</>;
    case "url": return <>{number("max_items", "Most addresses")}{texts("allowed_domains", "Allowed domains", true)}{flag("allow_private", "May point into the private network")}</>;
    case "path": return <>{texts("allowed_paths", "Allowed folders", true)}{texts("denied_paths", "Except")}</>;
    case "number": case "integer": return <>{number("min", "From")}{number("max", "To")}</>;
    case "enum": return texts("values", "Allowed values", true);
    case "list": case "object": return <p className="soft wide">Its parts are edited as JSON.</p>;
    default: return null;
  }
}
