"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";

import type { Loaded } from "@/lib/api";
import { finding, words } from "@/lib/format";
import { fieldLabel, OPS } from "@/lib/policy";
import type { Condition, Decision, Finding, Json, Signals, TraceEntry } from "@/lib/types";

export const WORD: Record<Decision, string> = { allow: "Allowed", require_approval: "Held", deny: "Refused" };
export const DECISIONS: Decision[] = ["allow", "require_approval", "deny"];

export function Icon({ d, size = 20 }: { d: string; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.800" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** The three outcomes differ in shape as well as colour: through, waiting, stopped. */
const SIGN: Record<Decision, string> = { allow: "M2 10h15M12 5l5 5-5 5", require_approval: "M7 4v12M13 4v12", deny: "M2 10h9M15 3v14" };
export function Sign({ decision, size = 16 }: { decision: Decision; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} className={`sign ${decision}`} fill="none" stroke="currentColor" strokeWidth="2.400" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={SIGN[decision]} />
    </svg>
  );
}
export function Mark({ decision }: { decision: Decision }) {
  return (
    <span className="mark">
      <Sign decision={decision} />
      {WORD[decision]}
    </span>
  );
}

/** Three counts as one bar. The numbers are in the title and in the text beside it. */
export function SplitBar({ of, max }: { of: Record<Decision, number>; max: number }) {
  return (
    <span className="split" title={DECISIONS.map((d) => `${WORD[d]} ${of[d]}`).join(", ")} aria-hidden="true">
      {DECISIONS.map((d) => of[d] > 0 && <i key={d} className={d} style={{ width: `${(of[d] / Math.max(1, max)) * 100}%` }} />)}
    </span>
  );
}

export function Countdown({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.round(until - now));
  if (!left) return <span className="count bad">time is up</span>;
  return (
    <span className={left < 60 ? "count bad" : "count"}>
      {left >= 3600 ? `${Math.floor(left / 3600)} h ${Math.floor((left % 3600) / 60)} min` : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`} left
    </span>
  );
}

export function Head({ title, children, end }: { title: string; children?: ReactNode; end?: ReactNode }) {
  return (
    <div className="head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {end && <div className="row">{end}</div>}
    </div>
  );
}

const STATUS: Record<string, string> = {
  allowed: "Allowed, no result yet", denied: "Refused", pending: "Waiting for a person", approved: "Approved, not used yet",
  rejected: "Rejected by a person", expired: "Expired, not run", cancelled: "Withdrawn", executing: "Approved and started",
  completed: "Ran", failed: "Ran and failed",
};
export const statusText = (status: string): string => STATUS[status] ?? words(status);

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

export function Dialog({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className={wide ? "box wide" : "box"} aria-labelledby={id} onCancel={onClose}>
      <h2 id={id}>{title}</h2>
      {children}
    </dialog>
  );
}

/** A panel over the right edge. The page behind it stays where it was. */
export function Drawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog ref={ref} className="drawer" aria-labelledby={id} onCancel={onClose} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div>
        <header>
          <h2 id={id}>{title}</h2>
          <button className="plain" onClick={onClose} aria-label="Close">
            <Icon d="M6 6l12 12M18 6 6 18" />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

/** Actions for one row, by click or by right click on the row. */
export function RowMenu({ label, items }: { label: string; items: [string, () => void][] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const row = root.current?.closest("tr");
    const show = (e: Event) => {
      e.preventDefault();
      setOpen(true);
    };
    row?.addEventListener("contextmenu", show);
    return () => row?.removeEventListener("contextmenu", show);
  }, []);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: Event) => !root.current?.contains(e.target as Node) && setOpen(false);
    addEventListener("pointerdown", away);
    return () => removeEventListener("pointerdown", away);
  }, [open]);
  const close = () => {
    setOpen(false);
    root.current?.querySelector("button")?.focus();
  };
  return (
    <span
      className="rowmenu"
      ref={root}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (!open) return;
        const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
        const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (d) {
          e.preventDefault();
          all[(all.indexOf(document.activeElement as HTMLElement) + d + all.length) % all.length]?.focus();
        } else if (e.key === "Escape") close();
      }}
    >
      <button className="plain" aria-haspopup="menu" aria-expanded={open} aria-label={`More for ${label}`} onClick={() => setOpen(!open)}>
        <Icon d="M5 12h.01M12 12h.01M19 12h.01" />
      </button>
      {open && (
        <span className="menu" role="menu">
          {items.map(([name, run]) => (
            <button
              key={name}
              role="menuitem"
              onClick={() => {
                close();
                run();
              }}
            >
              {name}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

export function SignalTags({ signals }: { signals: Signals }) {
  const { label, sensitive, injection, obfuscation } = signals;
  const none = label === "public" && !sensitive.types.length && injection.level === "low" && !obfuscation.length;
  if (none) return <span className="soft">none</span>;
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
  if (!items.length) return <span className="soft">No personal data or credentials were detected.</span>;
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

/** The gateway writes "signals.label label_at_least confidential (was public)". Say it in words. */
const inWords = (text: string): string => {
  const [field = "", op = "", ...rest] = text.split(" ");
  if (!rest.length && !op) return { all: "all of these", any: "at least one of these", not: "not" }[field] ?? text;
  return OPS[op] ? `${fieldLabel(field)} ${OPS[op]} ${rest.join(" ")}` : text;
};
function ConditionView({ node }: { node: Condition }) {
  const word = node.result === null ? "?" : node.result ? "yes" : "no";
  return (
    <div className="cond wrap">
      <b>{word}</b>
      {inWords(node.text)}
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
