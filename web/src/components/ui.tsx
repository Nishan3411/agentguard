"use client";

import { type ReactNode, useEffect, useId, useRef } from "react";

import type { Loaded } from "@/lib/api";
import { decidedBy, finding, words } from "@/lib/format";
import type { ActionDetail, Condition, Decision, Finding, Json, Signals, TraceEntry } from "@/lib/types";

const LABEL: Record<Decision, string> = { allow: "Allowed", require_approval: "Held", deny: "Denied" };
const STATUS: Record<string, string> = {
  allowed: "Allowed, no result yet", denied: "Denied", pending: "Waiting for a person", approved: "Approved, not used yet",
  rejected: "Rejected by a person", expired: "Expired, not run", cancelled: "Withdrawn", executing: "Approved and started",
  completed: "Ran", failed: "Ran and failed",
};
export const statusText = (status: string): string => STATUS[status] ?? words(status);

export function Mark({ decision }: { decision: Decision }) {
  return (
    <span className={`mark ${decision}`}>
      <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
        {decision === "allow" && <path d="M2 8.5 6.2 13 14 3.5" fill="none" stroke="currentColor" strokeWidth="2.6" />}
        {decision === "require_approval" && <path d="M4 2.5h3v11H4zM9 2.5h3v11H9z" fill="currentColor" />}
        {decision === "deny" && <path d="M3 3l10 10M13 3 3 13" fill="none" stroke="currentColor" strokeWidth="2.6" />}
      </svg>
      {LABEL[decision]}
    </span>
  );
}

export function Stamp({ decision, by }: { decision: Decision; by: string }) {
  return (
    <span className={`stamp ${decision}`}>
      {LABEL[decision]}
      <small>{by}</small>
    </span>
  );
}

/** Loading, error and empty states in one place, so no page forgets one. */
export function Load<T>({ from, empty, children }: { from: Loaded<T>; empty?: ReactNode; children: (data: T) => ReactNode }) {
  if (from.data === null) {
    if (from.error) {
      return (
        <div className="error" role="alert">
          {from.error} <button onClick={from.reload}>Try again</button>
        </div>
      );
    }
    return (
      <div className="skeleton" role="status">
        <span className="sr">Loading</span>
        <i style={{ width: "70%" }} />
        <i />
        <i style={{ width: "85%" }} />
      </div>
    );
  }
  if (empty && Array.isArray(from.data) && from.data.length === 0) return <div className="empty">{empty}</div>;
  return (
    <>
      {from.error && (
        <div className="warning" role="alert">
          Showing the last data received. {from.error}
        </div>
      )}
      {children(from.data)}
    </>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onCancel={onClose}>
      <div className="body">
        <h2 id={id}>{title}</h2>
        {children}
      </div>
    </dialog>
  );
}

export function SignalTags({ signals }: { signals: Signals }) {
  const { label, sensitive, injection, obfuscation } = signals;
  const none = label === "public" && !sensitive.types.length && injection.level === "low" && !obfuscation.length;
  if (none) return <span className="muted">none</span>;
  return (
    <span className="tags">
      {label !== "public" && <span className={label === "internal" ? "tag" : "tag warn"}>{label}</span>}
      {sensitive.types.map((t) => (
        <span className="tag warn" key={t}>
          {finding(t)}
        </span>
      ))}
      {injection.level !== "low" && <span className={injection.level === "high" ? "tag bad" : "tag warn"}>injection risk {injection.level}</span>}
      {obfuscation.map((o) => (
        <span className="tag bad" key={o}>
          {words(o)}
        </span>
      ))}
    </span>
  );
}

/* A person approves what they can see, so characters that render as nothing, or
   reorder the text, are drawn as their code point. */
const HIDDEN = /([\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0]|[\u{e0000}-\u{e0fff}])/gu;
const REDACTED = /(\[[a-z_ ]+:[^\]\n]{0,40}\])/g;

function Text({ value }: { value: string }) {
  return value.split(HIDDEN).map((part, i) =>
    i % 2 ? (
      <span className="hiddenchar" key={i} title="Invisible or control character">
        U+{part.codePointAt(0)?.toString(16).toUpperCase().padStart(4, "0")}
      </span>
    ) : (
      part.split(REDACTED).map((piece, j) => (j % 2 ? <mark key={j}>{piece}</mark> : piece))
    ),
  );
}

const SHOWN = 4000;

function Value({ value, indent }: { value: Json; indent: string }): ReactNode {
  const next = `${indent}  `;
  if (typeof value === "string") {
    const long = value.length > SHOWN;
    return (
      <>
        &quot;
        <Text value={long ? value.slice(0, SHOWN) : value} />
        &quot;
        {long && (
          <strong>
            {" "}
            [{(value.length - SHOWN).toLocaleString()} more characters not shown]
          </strong>
        )}
      </>
    );
  }
  if (Array.isArray(value)) {
    if (!value.length) return "[]";
    return (
      <>
        [{value.map((v, i) => (
          <span key={i}>
            {"\n" + next}
            <Value value={v} indent={next} />
            {i < value.length - 1 && ","}
          </span>
        ))}
        {"\n" + indent}]
      </>
    );
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (!entries.length) return "{}";
    return (
      <>
        {"{"}
        {entries.map(([key, v], i) => (
          <span key={key}>
            {"\n" + next}
            <span className="key">
              <Text value={key} />
            </span>
            : <Value value={v} indent={next} />
            {i < entries.length - 1 && ","}
          </span>
        ))}
        {"\n" + indent}
        {"}"}
      </>
    );
  }
  return String(value);
}

export function JsonView({ value, label }: { value: Json; label: string }) {
  return (
    <pre className="json" tabIndex={0} role="region" aria-label={label}>
      <Value value={value} indent="" />
    </pre>
  );
}

export function Findings({ items }: { items: Finding[] }) {
  if (!items.length) return <span className="muted">No personal data or credentials were detected.</span>;
  return (
    <ul>
      {items.map((f) => (
        <li key={`${f.field}${f.type}${f.via}`}>
          {f.count > 1 && `${f.count} × `}
          {finding(f.type)} in <code>{f.field}</code>
          {f.via !== "plain" && <strong>, hidden with {f.via.replaceAll("_", " ").replaceAll(">", " then ")}</strong>}
        </li>
      ))}
    </ul>
  );
}

function ConditionView({ node }: { node: Condition }) {
  const word = node.result === null ? "?" : node.result ? "yes" : "no";
  return (
    <div className="cond wrap">
      <b>{word}</b>
      {node.text}
      {node.children?.map((c, i) => <ConditionView key={i} node={c} />)}
    </div>
  );
}

/** Why the policy decided this. Rules that did not apply are folded away. */
export function Trace({ trace, winner }: { trace: TraceEntry[]; winner: string | null }) {
  const active = trace.filter((t) => t.matched);
  const rest = trace.filter((t) => !t.matched);
  const row = (t: TraceEntry) => (
    <li key={t.rule} className={t.matched ? "" : "off"}>
      <span className="row" style={{ gap: "4px 12px" }}>
        <code>{t.rule}</code>
        {t.matched ? <Mark decision={t.effect} /> : <span className="small">{t.skipped ? `not for this ${t.skipped}` : "conditions not met"}</span>}
        {t.rule === winner && <span className="tag">decided</span>}
        {t.indeterminate && <span className="tag bad">could not be evaluated</span>}
      </span>
      {t.conditions && <ConditionView node={t.conditions} />}
    </li>
  );
  return (
    <div className="trace">
      {active.length ? <ul>{active.map(row)}</ul> : <p>No rule matched, so the default deny applies.</p>}
      {rest.length > 0 && (
        <details>
          <summary>{rest.length} rules did not match</summary>
          <ul>{rest.map(row)}</ul>
        </details>
      )}
    </div>
  );
}

function mrz(action: ActionDetail): string {
  const pad = (text: string, n: number) => text.toUpperCase().replace(/[^A-Z0-9]/g, "<").padEnd(n, "<").slice(0, n);
  return `ACT<${pad(action.agent, 14)}<${pad(action.tool, 22)}<\n${action.action_hash.toUpperCase().slice(0, 40)}<<`;
}

/** One action as a declaration form. Used by approvals, activity and replay. */
export function ActionForm({ action, children }: { action: ActionDetail; children?: ReactNode }) {
  const seen = action.facts.session;
  const exposed = seen.label !== "public" || seen.injection_level !== "low" || seen.sensitive_types.length > 0;
  const targets = [...action.destinations.emails, ...action.destinations.domains.filter((d) => !action.destinations.emails.some((e) => e.endsWith(`@${d}`)))];
  return (
    <article className="sheet" aria-label={`${action.tool} by ${action.agent}`}>
      <header>
        <div>
          <h2 className="wrap">{action.tool}</h2>
          <span className="muted small">
            {new Date(action.ts * 1000).toLocaleString()}, {statusText(action.status).toLowerCase()}
          </span>
        </div>
        <Stamp decision={action.decision} by={decidedBy(action.layer, action.rule_id)} />
      </header>
      <dl className="fields">
        <div className="field w3">
          <dt>Agent</dt>
          <dd>{action.agent}</dd>
        </div>
        <div className="field w3">
          <dt>Session</dt>
          <dd>{action.session}</dd>
        </div>
        <div className="field w6">
          <dt>Going to</dt>
          <dd>
            {targets.length ? <strong>{targets.join(", ")}</strong> : <span className="muted">no outside party</span>}
            {action.destinations.paths.map((p) => (
              <div key={p}>
                <code>{p}</code>
              </div>
            ))}
          </dd>
        </div>
        <div className={`field w12 ${action.decision === "allow" ? "" : "alert"}`}>
          <dt>Reason</dt>
          <dd>{action.reason}</dd>
        </div>
        <div className="field w6">
          <dt>Detected in the arguments</dt>
          <dd className="stack" style={{ gap: 6 }}>
            <SignalTags signals={action.signals} />
            {action.findings.length > 0 && <Findings items={action.findings} />}
          </dd>
        </div>
        <div className="field w6">
          <dt>This agent&apos;s recent exposure</dt>
          <dd>
            {exposed ? (
              <span className="tags">
                {seen.label !== "public" && <span className="tag warn">read {seen.label} data</span>}
                {seen.sensitive_types.map((t) => (
                  <span className="tag warn" key={t}>
                    handled {finding(t)}
                  </span>
                ))}
                {seen.injection_level !== "low" && <span className="tag bad">read suspected injection</span>}
              </span>
            ) : (
              <span className="muted">nothing sensitive</span>
            )}
          </dd>
        </div>
      </dl>
      <div className="pad stack">
        <div className="stack" style={{ gap: 6 }}>
          <h3>Arguments, with sensitive values masked</h3>
          <JsonView value={action.args} label="Arguments" />
        </div>
        {children}
        <details>
          <summary>Policy evaluation (version {action.policy_version})</summary>
          <Trace trace={action.trace} winner={action.layer === "policy" ? action.rule_id : null} />
        </details>
        {action.result && (
          <details>
            <summary>
              Tool output ({action.result.ok ? "succeeded" : "failed"}
              {action.result.label !== "public" && `, ${action.result.label}`}
              {action.result.injection.level !== "low" && `, injection risk ${action.result.injection.level}`})
            </summary>
            <JsonView value={action.result.excerpt + (action.result.truncated ? " [shortened]" : "")} label="Tool output" />
          </details>
        )}
        {action.approval?.decided_by && (
          <p className="notice">
            {action.approval.status === "rejected" ? "Rejected" : "Approved"} by <strong>{action.approval.decided_by}</strong>
            {action.approval.note && <>: {action.approval.note}</>}
          </p>
        )}
      </div>
      <div className="mrz" title={`Action hash ${action.action_hash}`} aria-hidden="true">
        {mrz(action)}
      </div>
    </article>
  );
}
