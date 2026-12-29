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
