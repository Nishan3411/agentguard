/**
 * Guard tool functions with an AgentGuard gateway.
 *
 *   const guard = new AgentGuard({ url: "http://127.0.0.1:7450", apiKey, session: "chat-42" });
 *   const sendEmail = guard.tool("email.send", async (args: { to: string; body: string }) => { ... });
 *   await sendEmail({ to: "a@example.com", body: "..." });
 *
 * The function runs only after the gateway says so. Every other outcome,
 * including a gateway that cannot be reached, rejects and nothing runs.
 */

export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export interface Decision {
  actionId: string;
  decision: "allow" | "deny" | "require_approval";
  reason: string;
  ruleId: string | null;
  layer: string | null;
  approvalId: string | null;
  signals: Record<string, unknown>;
}

export interface Options {
  url: string;
  apiKey: string;
  session?: string;
  /** Milliseconds for one gateway request. */
  timeoutMs?: number;
  /** Longest wait for a person. The gateway's own expiry applies either way. */
  approvalTimeoutMs?: number;
  onPending?: (decision: Decision) => void;
}

/** The action did not run. */
export class GuardError extends Error {
  override name = "GuardError";
}
export class ActionDenied extends GuardError {
  override name = "ActionDenied";
  constructor(message: string, readonly decision?: Decision) {
    super(message);
  }
}
/** A person refused the action. */
export class ApprovalRejected extends ActionDenied {
  override name = "ApprovalRejected";
}
/** Nobody decided in time, or the approval was withdrawn. */
export class ApprovalExpired extends ActionDenied {
  override name = "ApprovalExpired";
}
/** The gateway could not be reached or gave an unusable answer. */
export class GatewayUnavailable extends GuardError {
  override name = "GatewayUnavailable";
}
/** The action DID run, but its output could not be scanned and was withheld. */
export class ResultNotReported extends Error {
  override name = "ResultNotReported";
  constructor(message: string, readonly output: unknown) {
    super(message);
  }
}

type Body = Record<string, unknown>;
const POLL_MS = 20_000;
const MAX_OUTPUT = 400_000;

export class AgentGuard {
  readonly session: string;
  private readonly base: string;

  constructor(private readonly options: Options) {
    this.base = options.url.replace(/\/+$/, "");
    this.session = options.session ?? `js-${crypto.randomUUID().slice(0, 13)}`;
  }

  private async call(method: "GET" | "POST", path: string, body?: Body, timeoutMs?: number): Promise<Body> {
    let response: Response;
    let data: unknown;
    try {
      response = await fetch(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.options.apiKey}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(Math.ceil(timeoutMs ?? this.options.timeoutMs ?? 10_000)), // whole numbers only
      });
      data = await response.json();
    } catch (cause) {
      throw new GatewayUnavailable("AgentGuard is unreachable or sent an unreadable answer", { cause });
    }
    if (response.status >= 500 || typeof data !== "object" || data === null) {
      throw new GatewayUnavailable(`AgentGuard failed (HTTP ${response.status})`);
    }
    if (!response.ok) {
      const error = (data as { error?: { message?: string } }).error;
      throw new ActionDenied(error?.message ?? `HTTP ${response.status}`);
    }
    return data as Body;
  }

  /** Ask for a decision without waiting or running anything. */
  async check(tool: string, args: Body): Promise<Decision> {
    const d = await this.call("POST", "/v1/actions", { tool, args, session: this.session });
    const decision = d["decision"];
    if ((decision !== "allow" && decision !== "deny" && decision !== "require_approval") || typeof d["action_id"] !== "string") {
      throw new GatewayUnavailable("AgentGuard gave no usable decision");
    }
    return {
      actionId: d["action_id"],
      decision,
      reason: String(d["reason"] ?? ""),
      ruleId: (d["rule_id"] as string | null) ?? null,
      layer: (d["layer"] as string | null) ?? null,
      approvalId: (d["approval_id"] as string | null) ?? null,
      signals: (d["signals"] as Record<string, unknown>) ?? {},
    };
  }

  /** Resolves only when the action may run now. */
  async authorize(tool: string, args: Body): Promise<Decision> {
    const decision = await this.check(tool, args);
    if (decision.decision === "allow") return decision;
    if (decision.decision === "deny") throw new ActionDenied(`${tool} was denied: ${decision.reason}`, decision);
    this.options.onPending?.(decision);
    const { status, note } = await this.wait(decision);
    if (status === "rejected") {
      throw new ApprovalRejected(`${tool} was rejected by an approver${note ? `: ${note}` : ""}`, decision);
    }
    if (status !== "approved") throw new ApprovalExpired(`${tool} was not approved in time (${status})`, decision);
    // Spend the approval. It works once, and only for these exact arguments.
    await this.call("POST", `/v1/actions/${decision.actionId}/claim`, { tool, args, session: this.session });
    return decision;
  }

  private async wait(decision: Decision): Promise<{ status: string; note: string }> {
    const limit = this.options.approvalTimeoutMs;
    const deadline = limit === undefined ? Infinity : performance.now() + limit;
    for (;;) {
      const left = Math.min(POLL_MS, deadline - performance.now());
      if (left <= 0) {
        // Withdraw it, so a late approval cannot be used.
        await this.call("POST", `/v1/actions/${decision.actionId}/cancel`, {}).catch(() => undefined);
        return { status: "timeout", note: "" };
      }
      const path = `/v1/approvals/${decision.approvalId}?wait=${(left / 1000).toFixed(2)}`;
      const d = await this.call("GET", path, undefined, left + 10_000);
      if (d["status"] !== "pending") return { status: String(d["status"]), note: String(d["note"] ?? "") };
    }
  }

  /** Send a tool's output to be scanned; it affects this agent's later calls. */
  async report(decision: Decision, ok: boolean, output: unknown): Promise<Body> {
    return this.call("POST", `/v1/actions/${decision.actionId}/result`, { ok, output: printable(output) });
  }

  /** Wrap a function that takes one object of plain JSON values. */
  tool<A extends object, R>(name: string, run: (args: A) => R | Promise<R>): (args: A) => Promise<R> {
    return async (args: A): Promise<R> => {
      // What is checked is what runs: both copies are made now, so changing the
      // object while an approval is pending has no effect.
      const text = strictJson(args, name);
      const decision = await this.authorize(name, JSON.parse(text) as Body);
      let output: R;
      try {
        output = await run(JSON.parse(text) as A);
      } catch (error) {
        await this.report(decision, false, String(error)).catch(() => undefined);
        throw error;
      }
      try {
        await this.report(decision, true, output);
      } catch (error) {
        throw new ResultNotReported(`the action ran, but its output could not be scanned: ${String(error)}`, output);
      }
      return output;
    };
  }
}

/** JSON.stringify drops functions and turns NaN, Map and class instances into
 * something else. The tool must get what was checked, so refuse those. */
function strictJson(value: object, tool: string): string {
  const visit = (node: unknown, path: string): void => {
    const bad = (what: string): never => {
      throw new GuardError(`${tool}: ${path} is ${what}; arguments must be plain JSON values`);
    };
    if (node === null || typeof node === "string" || typeof node === "boolean") return;
    if (typeof node === "number") return Number.isFinite(node) ? undefined : bad("not a finite number");
    if (typeof node !== "object") return bad(typeof node);
    if (Array.isArray(node)) return node.forEach((item, i) => visit(item, `${path}[${i}]`));
    const proto: unknown = Object.getPrototypeOf(node);
    if (proto !== Object.prototype && proto !== null) return bad("not a plain object");
    if ("toJSON" in node && typeof node.toJSON === "function") return bad("an object with toJSON");
    for (const [key, child] of Object.entries(node)) {
      if (child !== undefined) visit(child, `${path}.${key}`);
    }
  };
  visit(value, "args");
  return JSON.stringify(value);
}

function printable(value: unknown): unknown {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "null";
  } catch {
    text = JSON.stringify(String(value));
  }
  if (text.length <= MAX_OUTPUT) return JSON.parse(text);
  const plain = typeof value === "string" ? value : text;
  return `${plain.slice(0, 300_000)}\n[...]\n${plain.slice(-50_000)}`;
}
