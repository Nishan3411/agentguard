export type Decision = "allow" | "require_approval" | "deny";
export const WORD: Record<Decision, string> = { allow: "Allowed", require_approval: "Held for a person", deny: "Refused" };
/** The three outcomes differ in shape as well as colour: through, waiting, stopped. */
export function Sign({ d, size = 18 }: { d: Decision; size?: number }) {
  return (
    <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" className="sign" data-d={d} fill="none" stroke="currentColor" strokeWidth="2.400" strokeLinecap="round" strokeLinejoin="round">
      {d === "allow" && <path d="M2 10h15M12 5l5 5-5 5" />}{d === "require_approval" && <path d="M7 4v12M13 4v12" />}{d === "deny" && <path d="M2 10h9M15 3v14" />}
    </svg>
  );
}
