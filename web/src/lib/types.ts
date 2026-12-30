export type Decision = "allow" | "require_approval" | "deny";
export type Role = "admin" | "approver" | "viewer";
export type Label = "public" | "internal" | "confidential" | "restricted";
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface User {
  username: string;
  role: Role;
}

export interface Signals {
  sensitive: { types: string[]; count: number; max_severity: string };
  label: Label;
  injection: { score: number; level: "low" | "medium" | "high"; rules: string[]; classifier: number | null; field: string | null };
  obfuscation: string[];
}

export interface ActionRow {
  id: string;
  seq: number;
  ts: number;
  tool: string;
  agent: string;
  agent_id: string;
  session: string;
  session_id: string;
  decision: Decision;
  layer: string;
  rule_id: string | null;
  reason: string;
  status: string;
  policy_version: number;
  latency_us: number;
  approval_id: string | null;
  signals: Signals;
  destinations: { emails: string[]; domains: string[]; paths: string[] };
}

export interface Condition {
  text: string;
  result: boolean | null;
  children?: Condition[];
}

export interface TraceEntry {
  rule: string;
  effect: Decision;
  matched: boolean;
  skipped?: string;
  indeterminate?: boolean;
  conditions?: Condition;
}

export interface Finding {
  field: string;
  type: string;
  severity: string;
  via: string;
  count: number;
}

export interface Exposure {
  label: Label;
  injection_level: string;
  sensitive_severity: string;
  sensitive_types: string[];
}

export interface ActionDetail extends ActionRow {
  args: Record<string, Json>;
  facts: { session: Exposure; grant: { tool: string; mode: string; violations: string[] } | null };
  findings: Finding[];
  trace: TraceEntry[];
  action_hash: string;
  result: {
    ok: boolean;
    label: Label;
    types: string[];
    injection: { score: number; level: string };
    excerpt: string;
    truncated: boolean;
  } | null;
  approval: {
    id: string;
    status: string;
    expires_at: number;
    decided_by: string | null;
    decided_at: number | null;
    note: string | null;
    consumed_at: number | null;
  } | null;
}

export interface Overview {
  counts: Record<Decision, number>;
  pending: number;
  agents: { status: string; n: number }[];
  buckets: ({ start: number } & Record<Decision, number>)[];
  top_reasons: { decision: Decision; layer: string; rule_id: string | null; n: number; reason: string }[];
  latency_ms: { p50: number; p95: number; n: number } | null;
  lockdown: boolean;
  policy: { version: number; name: string };
  audit_alert: string | null;
  classifier: { rows: number; terms: number } | null;
  forwarder: { sent: number; dropped: number; queued: number; last_error: string | null } | null;
  opa: boolean;
}

export interface Agent {
  id: string;
  name: string;
  description: string;
  status: "active" | "disabled";
  tags: string[];
  created_at: number;
  last_seen_at: number | null;
  grants: Grant[];
  keys: { id: string; created_at: number; expires_at: number | null }[];
  exposure: Exposure;
}

export interface Grant {
  tool: string;
  mode: "policy" | "approval";
  args: Record<string, { type: string } & Record<string, Json>>;
  allow_extra_args: boolean;
  rate_per_minute?: number;
  expires_at?: number;
}

export interface PolicyVersion {
  id: number;
  sha256: string;
  note: string;
  created_by: string;
  created_at: number;
  active: number;
}

export interface SessionRow {
  id: string;
  external_id: string;
  agent: string;
  started_at: number;
  last_at: number;
  actions: number;
  denied: number;
  held: number;
}

export interface Verdict {
  decision: Decision;
  layer: string;
  rule_id: string | null;
  reason: string;
}

export interface Replay {
  steps: {
    id: string;
    ts: number;
    tool: string;
    before: Verdict;
    after: Verdict & { trace?: TraceEntry[] };
    changed: boolean;
    faithful: boolean;
    fixed: boolean;
  }[];
  changed: number;
  unfaithful: number;
  total?: number;
}

export interface AuditEntry {
  seq: number;
  ts: number;
  kind: string;
  actor: string;
  payload: Record<string, Json>;
  prev_hash: string;
  hash: string;
}

type Split = Record<Decision, number>;
export interface Point { id: string; ts: number; tool: string; agent: string; decision: Decision; status: string; layer: string; rule_id: string | null; score: number }
export interface Analytics {
  hours: number;
  until: number;
  total: number;
  truncated: boolean;
  points: Point[];
  agents: ({ name: string } & Split)[];
  tools: ({ tool: string; last_at: number; agents: string[] } & Split)[];
  types: ({ type: string; severity: string } & Split)[];
  rules: { layer: string; rule_id: string | null; decision: Decision; n: number; reason: string }[];
  labels: Partial<Record<Label, Split>>;
  injection: Partial<Record<"low" | "medium" | "high", Split>>;
  obfuscation: Record<string, number>;
  approvals: { status: Record<string, number>; people: { name: string; approved: number; rejected: number }[]; median_seconds: number | null; slowest_seconds: number | null };
}

export interface GatewaySettings {
  limits: { approval_ttl: number; claim_window: number; max_pending_per_agent: number; taint_window: number; session_hours: number; max_body: number; four_eyes: boolean; secure_cookies: boolean };
  detectors: { type: string; severity: string; checked: boolean }[];
  injection_rules: { id: string; weight: number }[];
  classifier: Record<string, Json> | null;
  forwarder: Overview["forwarder"];
  opa: boolean;
}

export interface LabelRow { prefix: string; label: Label }
export interface Person { id: string; username: string; role: Role; disabled: number; created_at: number }
