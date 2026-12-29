"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

import { api, useApi, useLive } from "@/lib/api";
import type { Overview, Role, User } from "@/lib/types";

const PAGES: { href: string; label: string; icon: string; role?: Role }[] = [
  { href: "/", label: "Overview", icon: "M3 13h4v5H3zM9 8h4v10H9zM15 3h4v15h-4z" },
  { href: "/approvals/", label: "Approvals", icon: "M4 3h14v16H4zM7.5 11.5l2.5 2.5 5-6" },
  { href: "/activity/", label: "Activity", icon: "M4 5h14M4 11h14M4 17h9" },
  { href: "/replay/", label: "Replay", icon: "M4 11a7 7 0 1 0 2.2-5.1M4 3v4h4M11 7v4l3 2" },
  { href: "/agents/", label: "Agents", icon: "M4 8h14v10H4zM11 4v4M8 13h.01M14 13h.01" },
  { href: "/policies/", label: "Policies", icon: "M5 3h9l4 4v12H5zM8 11h7M8 15h7" },
  { href: "/audit/", label: "Audit log", icon: "M8 7h-1a4 4 0 0 0 0 8h2M14 7h1a4 4 0 0 1 0 8h-2M8 11h6" },
  { href: "/users/", label: "People", icon: "M11 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM4 19c0-4 3-6 7-6s7 2 7 6", role: "admin" },
];
const RANK: Record<Role, number> = { viewer: 0, approver: 1, admin: 2 };

const UserContext = createContext<User | null>(null);

/** The signed-in person's role. The server enforces it; this only hides controls. */
export function useCan(role: Role): boolean {
  const user = useContext(UserContext);
  return user !== null && RANK[user.role] >= RANK[role];
}

export function Brand() {
  return (
    <>
      <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
        <path d="M7 27V13a9 9 0 0 1 18 0v14" fill="none" stroke="currentColor" strokeWidth="3" />
        <path d="M3 20h26" stroke="#e08c12" strokeWidth="4.5" />
      </svg>
      AgentGuard
    </>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  if (path.startsWith("/login")) return <>{children}</>;
  return <SignedIn path={path}>{children}</SignedIn>;
}

function SignedIn({ path, children }: { path: string; children: ReactNode }) {
  const user = useApi<User>("/me");
  const overview = useApi<Overview>("/overview", ["action", "approval", "lockdown", "policy"]);
  const live = useLive();
  const [failed, setFailed] = useState<string | null>(null);
  const pending = overview.data?.pending ?? 0;

  useEffect(() => {
    document.title = pending ? `(${pending}) AgentGuard` : "AgentGuard";
  }, [pending]);

  async function signOut() {
    await api("/logout", "POST").catch(() => undefined);
    location.assign("/login/");
  }
  async function endLockdown() {
    try {
      await api("/lockdown", "POST", { on: false });
      setFailed(null);
    } catch (e) {
      setFailed((e as Error).message);
    }
  }

  if (!user.data) {
    return (
      <div className="gate" role="status">
        {user.error ? (
          <div className="error">
            {user.error} <button onClick={user.reload}>Try again</button>
          </div>
        ) : (
          <span className="muted">Loading</span>
        )}
      </div>
    );
  }
  const role = user.data.role;
  return (
    <UserContext value={user.data}>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <div className="shell">
        <div className="side">
          <Link className="brand" href="/">
            <Brand />
          </Link>
          <nav className="nav" aria-label="Main">
            {PAGES.filter((p) => !p.role || RANK[role] >= RANK[p.role]).map((p) => {
              const here = p.href === "/" ? path === "/" : path.startsWith(p.href.slice(0, -1));
              return (
                <Link key={p.href} href={p.href} aria-current={here ? "page" : undefined}>
                  <svg width="22" height="22" viewBox="0 0 22 22" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                    <path d={p.icon} />
                  </svg>
                  {p.label}
                  {p.label === "Approvals" && pending > 0 && (
                    <span className="count">
                      {pending}
                      <span className="sr"> waiting</span>
                    </span>
                  )}
                </Link>
              );
            })}
          </nav>
          <footer>
            <span className={live ? "live" : "live off"} role="status">
              {live ? "Live" : "Reconnecting"}
            </span>
            <span className="row" style={{ justifyContent: "space-between" }}>
              <span>
                {user.data.username}
                <span style={{ color: "#a9b8ac" }}>, {role}</span>
              </span>
              <button className="plain" onClick={signOut}>
                Sign out
              </button>
            </span>
          </footer>
        </div>
        <main className="main" id="content">
          {overview.data?.lockdown && (
            <div className="banner" role="alert">
              Lockdown is on. Every agent action is being denied.
              {role === "admin" && <button onClick={endLockdown}>End lockdown</button>}
              {failed && <span>{failed}</span>}
            </div>
          )}
          {overview.data?.audit_alert && (
            <div className="banner" role="alert">
              The audit log has been tampered with: {overview.data.audit_alert}.
            </div>
          )}
          {children}
        </main>
      </div>
    </UserContext>
  );
}
