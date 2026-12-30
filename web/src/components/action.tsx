"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { useApi } from "@/lib/api";
import { dateTime, decidedBy, finding } from "@/lib/format";
import type { ActionDetail } from "@/lib/types";
import { useShell } from "./shell";
import { Drawer, Findings, JsonView, Load, Sign, SignalTags, statusText, Trace, WORD } from "./ui";

type State = "ok" | "warn" | "bad" | "off";
/** The checks an action passed, in the order the gateway makes them. */
export function gates(a: ActionDetail): { name: string; says: ReactNode; state: State }[] {
  const { grant, session } = a.facts;
  const content = a.signals.label !== "public" && a.signals.label !== "internal" ? true : a.findings.some((f) => f.severity === "high" || f.severity === "critical");
  const exposed = [session.label !== "public" && `read ${session.label} data`, ...session.sensitive_types.map((t) => `handled ${finding(t)}`), session.injection_level !== "low" && "read a suspected injection"].filter(Boolean);
  const early = !["policy", "grant", "opa"].includes(a.layer);
  return [
    {
      name: "Permission",
      state: grant && !grant.violations.length ? "ok" : "bad",
      says: !grant ? "No permission covers this tool." : grant.violations.length ? grant.violations.join("; ") : <>Granted by <code>{grant.tool}</code>, every argument fits.</>,
    },
    { name: "Content", state: content ? "warn" : "ok", says: <SignalTags signals={a.signals} /> },
    { name: "Memory", state: exposed.length ? "warn" : "ok", says: exposed.length ? `This agent recently ${exposed.join(", ")}.` : "Nothing sensitive read lately." },
    {
      name: early ? "Limit" : "Policy",
      state: a.decision === "deny" ? "bad" : a.decision === "require_approval" ? "warn" : "ok",
      says: a.layer === "grant" && a.decision === "deny" ? "Not reached: the permission already refused it." : <><code>{decidedBy(a.layer, a.rule_id)}</code> {a.reason}</>,
    },
  ];
}

export const target = (a: { destinations: ActionDetail["destinations"] }): string =>
  [...a.destinations.emails, ...a.destinations.domains.filter((d) => !a.destinations.emails.some((e) => e.endsWith(`@${d}`))), ...a.destinations.paths].join(", ");

/** One action in full. Used by the inbox, the drawer and the replay. */
export function ActionView({ action, children, plain }: { action: ActionDetail; children?: ReactNode; plain?: boolean }) {
  return (
    <article className="action" aria-label={`${action.tool} by ${action.agent}`}>
      {!plain && (
        <header>
          <Sign decision={action.decision} size={34} />
          <div>
            <h2 className="wrap">{action.tool}</h2>
            <p className="soft">
              {action.agent}, {dateTime(action.ts)}. {statusText(action.status)}.
            </p>
          </div>
        </header>
      )}
      <p className="reason">
        <strong>{WORD[action.decision]}.</strong> {action.reason}
      </p>
      <section className="sent" aria-label="What the agent sent">
        <p className="to">
          <span className="soft">{action.destinations.emails.length || action.destinations.domains.length ? "Going to" : action.destinations.paths.length ? "On" : "Going to"}</span> {target(action) ? <strong className="wrap">{target(action)}</strong> : <span className="soft">no outside party</span>}
        </p>
        <JsonView value={action.args} label="Arguments, with sensitive values masked" />
        {action.findings.length > 0 && <Findings items={action.findings} />}
      </section>
      {children}
      <ol className="gates">
        {gates(action).map((g) => (
          <li key={g.name} data-s={g.state}>
            <b>{g.name}</b>
            <div>{g.says}</div>
          </li>
        ))}
      </ol>
      {action.approval?.decided_by && (
        <p className="note">
          {action.approval.status === "rejected" ? "Rejected" : "Approved"} by <strong>{action.approval.decided_by}</strong>
          {action.approval.decided_at && ` after ${Math.max(1, Math.round(action.approval.decided_at - action.ts))} s`}
          {action.approval.note && <>: “{action.approval.note}”</>}
        </p>
      )}
      <details>
        <summary>How each rule was evaluated, policy version {action.policy_version}</summary>
        <Trace trace={action.trace} winner={action.layer === "policy" ? action.rule_id : null} />
      </details>
      {action.result && (
        <details>
          <summary>
            What the tool returned{action.result.ok ? "" : ", with an error"}
            {action.result.label !== "public" && `, ${action.result.label}`}
            {action.result.injection.level !== "low" && `, injection risk ${action.result.injection.level}`}
          </summary>
          <JsonView value={action.result.excerpt + (action.result.truncated ? " [shortened]" : "")} label="Tool output" />
        </details>
      )}
      <p className="hash" title="Hash of agent, session, tool and arguments. An approval is tied to it.">
        <span className="soft">Fingerprint</span> <code>{action.action_hash}</code>
      </p>
    </article>
  );
}

export function ActionDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const action = useApi<ActionDetail>(`/actions/${id}`, ["action", "approval"]);
  const { say } = useShell();
  return (
    <Drawer title="Action" onClose={onClose}>
      <Load from={action}>
        {(a) => (
          <>
            <ActionView action={a} />
            <div className="row">
              {a.status === "pending" && (
                <Link className="button primary" href={`/approvals/?id=${a.id}`} onClick={onClose}>
                  Decide
                </Link>
              )}
              <Link className="button" href={`/replay/?session=${a.session_id}&at=${a.id}`} onClick={onClose}>
                Replay the session
              </Link>
              <button
                onClick={() => {
                  void navigator.clipboard.writeText(`${location.origin}/activity/?action=${a.id}`);
                  say("Link copied.");
                }}
              >
                Copy link
              </button>
            </div>
          </>
        )}
      </Load>
    </Drawer>
  );
}
