export function clock(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
}

export function dateTime(ts: number): string {
  return new Date(ts * 1000).toLocaleString([], {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false,
  });
}

export function ago(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return dateTime(ts);
}

export function words(text: string): string {
  return text.replaceAll("_", " ");
}

const FINDINGS: Record<string, string> = {
  payment_card: "payment card", aadhaar: "Aadhaar number", pan_india: "Indian PAN", aws_access_key: "AWS access key",
  jwt: "JSON web token", llm_api_key: "AI provider key", google_api_key: "Google API key", nested_encoding: "deeply encoded data",
};
export const finding = (type: string): string => FINDINGS[type] ?? words(type);

const RULES: Record<string, string> = {
  grant: "agent's grant", kill_switch: "kill switch", lockdown: "lockdown", rate_limit: "rate limit", queue_limit: "queue limit", opa: "OPA",
};
/** What decided: a policy rule, or the layer that stopped it earlier. */
export const decidedBy = (layer: string, rule: string | null): string => rule ?? (layer === "policy" ? "default deny" : (RULES[layer] ?? layer));

/** A length of time in words: 45 s, 12 min, 3 h, 2 days. */
export function span(seconds: number): string {
  if (seconds < 90) return `${Math.round(seconds)} s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)} h`;
  return `${Math.round(seconds / 86400)} days`;
}

/** Hand the reader a file. Cells that a spreadsheet would run as a formula are disarmed. */
export function save(name: string, rows: Record<string, unknown>[], kind: "csv" | "json"): void {
  const cell = (v: unknown) => {
    const text = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return `"${(/^[=+\-@\t\r]/.test(text) && typeof v === "string" ? `'${text}` : text).replaceAll('"', '""')}"`;
  };
  const head = Object.keys(rows[0] ?? {});
  const body = kind === "json" ? JSON.stringify(rows, null, 2) : [head.join(","), ...rows.map((r) => head.map((h) => cell(r[h])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob([body], { type: kind === "json" ? "application/json" : "text/csv;charset=utf-8" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: `${name}.${kind}` });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
