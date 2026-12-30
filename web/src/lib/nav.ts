import type { Role } from "./types";

export interface Page { href: string; label: string; about: string; role?: Role }
export interface Group { name: string; icon: string; pages: Page[] }
export const GROUPS: Group[] = [
  { name: "Watch", icon: "M2 12h4l2.500-6 4 13 3-9 1.500 2h5", pages: [
    { href: "/", label: "Overview", about: "What crossed the boundary, and what waits" },
    { href: "/activity/", label: "Live activity", about: "Every action, as it happens" },
    { href: "/risk/", label: "Risk", about: "Injection scores, agents, response times" },
  ] },
  { name: "Decide", icon: "M8 5v14M16 5v14", pages: [{ href: "/approvals/", label: "Approval inbox", about: "Requests that wait for a person" }] },
  { name: "Control", icon: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.500v5M9 14.500v5", pages: [
    { href: "/policies/", label: "Policy builder", about: "Rules as a graph or as text" },
    { href: "/permissions/", label: "Permissions", about: "Which agent may use which tool, and how" },
    { href: "/agents/", label: "Agents", about: "Register, rotate keys, disable" },
    { href: "/tools/", label: "Tools", about: "Every tool that was granted or asked for" },
  ] },
  { name: "Evidence", icon: "M12 4a8 8 0 1 1-7.500 5.200M4 4v5.500h5.500M12 8v4.500l3 2", pages: [
    { href: "/replay/", label: "Action replay", about: "Step through a session, try another policy" },
    { href: "/audit/", label: "Audit trail", about: "The chained record of everything" },
    { href: "/sensitive/", label: "Sensitive data", about: "Markings, detectors, exposure" },
  ] },
  { name: "Connect", icon: "M9 4v5M15 4v5M6 9h12v3a6 6 0 0 1-12 0zM12 18v3", pages: [
    { href: "/sdk/", label: "Developer SDK", about: "Put the gateway in front of a tool" },
    { href: "/integrations/", label: "Integrations", about: "SentinelX, OPA, MCP and the classifier" },
    { href: "/users/", label: "Team", about: "People, roles and preferences" },
  ] },
];
export const PAGES = GROUPS.flatMap((g) => g.pages);
export const isHere = (href: string, path: string): boolean => (href === "/" ? path === "/" : path.startsWith(href.slice(0, -1)));
