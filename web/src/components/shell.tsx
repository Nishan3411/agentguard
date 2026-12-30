"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, Suspense, useCallback, useContext, useEffect, useMemo, useState } from "react";

import { api, useApi, useLive } from "@/lib/api";
import { GROUPS, isHere, PAGES } from "@/lib/nav";
import type { ActionDetail, Overview, Role, User } from "@/lib/types";
import { ActionDrawer } from "./action";
import { Palette } from "./palette";
import { Countdown, Dialog, Icon } from "./ui";

const RANK: Record<Role, number> = { viewer: 0, approver: 1, admin: 2 };

interface Toast { id: number; text: string; undo?: () => Promise<unknown>; bad?: boolean }
interface Shared {
  user: User;
  overview: Overview | null;
  waiting: ActionDetail[];
  open: (action: string | null) => void;
  say: (text: string, undo?: () => Promise<unknown>) => void;
  fail: (error: unknown) => void;
  theme: Theme;
  setTheme: (theme: Theme) => void;
  askLockdown: () => void;
}
export type Theme = "dark" | "light";
const Context = createContext<Shared | null>(null);
export function useShell(): Shared {
  const value = useContext(Context);
  if (!value) throw new Error("outside the shell");
  return value;
}
/** The signed-in person's role. The server enforces it; this only hides controls. */
export const useCan = (role: Role): boolean => RANK[useShell().user.role] >= RANK[role];

export function Brand({ size = 28 }: { size?: number }) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} aria-hidden="true">
      <path d="M24.500 8.200 16 3.300 5 9.650v12.700L16 28.700l8.500-4.900" fill="none" stroke="currentColor" strokeWidth="3.400" strokeLinejoin="round" strokeLinecap="round" />
      <path d="M14.500 16H28" stroke="var(--accent)" strokeWidth="4.600" strokeLinecap="round" />
    </svg>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return path.startsWith("/login") ? children : <SignedIn path={path}>{children}</SignedIn>;
}

const LIVE = ["action", "approval", "lockdown", "policy", "agents"];
let count = 0;

function SignedIn({ path, children }: { path: string; children: ReactNode }) {
  const router = useRouter();
  const user = useApi<User>("/me");
  const overview = useApi<Overview>("/overview", LIVE);
  const pending = useApi<ActionDetail[]>("/approvals", ["approval", "action"]);
  const live = useLive();
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [action, setAction] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [locking, setLocking] = useState(false);
  const [menu, setMenu] = useState(false);
  const [tray, setTray] = useState(true);
  const [theme, setThemeState] = useState<Theme>("dark");
  const waiting = useMemo(() => pending.data ?? [], [pending.data]);

  useEffect(() => {
    setThemeState(document.documentElement.dataset.theme === "light" ? "light" : "dark");
    setTray(localStorage.getItem("ag-tray") !== "closed");
    setAction(new URLSearchParams(location.search).get("action"));
  }, []);
  useEffect(() => {
    const page = PAGES.find((p) => isHere(p.href, path));
    document.title = `${waiting.length ? `(${waiting.length}) ` : ""}${page?.label ?? "Not found"} | AgentGuard`;
    setMenu(false);
  }, [waiting.length, path]);
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      } else if (e.key === "/" && !(e.target as HTMLElement).closest("input, textarea, select, [contenteditable]")) {
        e.preventDefault();
        setPalette(true);
      } else if (e.key === "Escape") setMenu(false);
    };
    addEventListener("keydown", keys);
    return () => removeEventListener("keydown", keys);
  }, []);

  const open = useCallback((id: string | null) => {
    setAction(id);
    const url = new URL(location.href);
    if (id) url.searchParams.set("action", id);
    else url.searchParams.delete("action");
    history.replaceState(history.state, "", url);
  }, []);
  const push = useCallback((toast: Omit<Toast, "id">) => {
    const id = ++count;
    setToasts((list) => [...list.slice(-2), { ...toast, id }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), toast.undo || toast.bad ? 9000 : 5000);
  }, []);
  const say = useCallback((text: string, undo?: () => Promise<unknown>) => push({ text, undo }), [push]);
  const fail = useCallback((error: unknown) => push({ text: (error as Error).message, bad: true }), [push]);
  const setTheme = useCallback((next: Theme) => {
    setThemeState(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem("ag-theme", next);
  }, []);
  const askLockdown = useCallback(() => setLocking(true), []);
  const reload = overview.reload;
  const lock = useCallback(
    async (on: boolean) => {
      try {
        await api("/lockdown", "POST", { on });
        setLocking(false);
        reload();
        say(on ? "Lockdown started. Every action is refused." : "Lockdown ended. The policy applies again.");
      } catch (e) {
        fail(e);
      }
    },
    [reload, say, fail],
  );
  const shared = useMemo(
    () => (user.data ? { user: user.data, overview: overview.data, waiting, open, say, fail, theme, setTheme, askLockdown } : null),
    [user.data, overview.data, waiting, open, say, fail, theme, setTheme, askLockdown],
  );

  if (!shared || !user.data) {
    return (
      <div className="gate" role="status">
        {user.error ? (
          <p className="error">
            {user.error} <button onClick={user.reload}>Try again</button>
          </p>
        ) : (
          <span className="soft">Loading</span>
        )}
      </div>
    );
  }
  const admin = user.data.role === "admin";
  const group = GROUPS.find((g) => g.pages.some((p) => isHere(p.href, path)));
  const inbox = path.startsWith("/approvals");
  const flip = () => {
    localStorage.setItem("ag-tray", tray ? "closed" : "open");
    setTray(!tray);
  };
  return (
    <Context value={shared}>
      <a className="skip" href="#content">
        Skip to content
      </a>
      <div className="shell" data-tray={inbox ? "none" : tray ? "open" : "closed"}>
        <nav className="rail" aria-label="Areas">
          <Link className="rail-brand" href="/" aria-label="AgentGuard, overview">
            <Brand />
          </Link>
          {GROUPS.map((g) => (
            <Link key={g.name} href={g.pages[0]!.href} aria-current={g === group ? "true" : undefined}>
              <Icon d={g.icon} size={24} />
              <span>{g.name}</span>
              {g.name === "Decide" && waiting.length > 0 && (
                <b>
                  {waiting.length}
                  <span className="sr"> waiting</span>
                </b>
              )}
            </Link>
          ))}
        </nav>
        <header className="top">
          <nav className="tabs" aria-label={group ? `${group.name} pages` : "Pages"}>
            {group?.pages.map((p) => (
              <Link key={p.href} href={p.href} aria-current={isHere(p.href, path) ? "page" : undefined}>
                {p.label}
              </Link>
            ))}
          </nav>
          <div className="top-end">
            <span className={live ? "live" : "live off"} role="status">
              {live ? "Live" : "Reconnecting"}
            </span>
            <button className="find" aria-label="Search, Command K" onClick={() => setPalette(true)}>
              <Icon d="M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM16 16l4.500 4.500" /> <span>Search</span> <kbd>⌘K</kbd>
            </button>
            <div className="who">
              <button className="plain" aria-expanded={menu} aria-haspopup="true" onClick={() => setMenu(!menu)}>
                {user.data.username} <Icon d="M6 9l6 6 6-6" size={16} />
              </button>
              {menu && (
                <div className="menu">
                  <p>
                    {user.data.username}
                    <span className="soft">{user.data.role}</span>
                  </p>
                  <button onClick={() => setTheme(theme === "dark" ? "light" : "dark")}>{theme === "dark" ? "Light theme" : "Dark theme"}</button>
                  <button onClick={() => router.push("/users/")}>Team and preferences</button>
                  {admin && !overview.data?.lockdown && <button onClick={askLockdown}>Start lockdown</button>}
                  <button
                    onClick={async () => {
                      await api("/logout", "POST").catch(() => undefined);
                      location.assign("/login/");
                    }}
                  >
                    Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <main className="main" id="content" tabIndex={-1}>
          {overview.data?.lockdown && (
            <div className="banner" role="alert">
              Lockdown is on. Every action of every agent is refused.
              {admin && <button onClick={() => lock(false)}>End lockdown</button>}
            </div>
          )}
          {overview.data?.audit_alert && (
            <div className="banner" role="alert">
              The audit log has been tampered with: {overview.data.audit_alert}.
            </div>
          )}
          <Suspense>{children}</Suspense>
        </main>
        {!inbox && (
          <aside className="tray" aria-label="Waiting for a person">
            <button className="tray-head" aria-expanded={tray} onClick={flip}>
              <Icon d="M8 5v14M16 5v14" size={18} />
              <b>{waiting.length}</b>
              <span>{waiting.length === 1 ? "request waits" : "requests wait"}</span>
            </button>
            {tray && (
              <div className="tray-list">
                {waiting.slice(0, 12).map((a) => (
                  <Link key={a.id} href={`/approvals/?id=${a.id}`}>
                    <strong>{a.tool}</strong>
                    <span>{a.agent}</span>
                    <span className="wrap">{[...a.destinations.emails, ...a.destinations.domains, ...a.destinations.paths][0] ?? a.reason}</span>
                    {a.approval && <Countdown until={a.approval.expires_at} />}
                  </Link>
                ))}
                {waiting.length > 12 && <Link href="/approvals/">{waiting.length - 12} more</Link>}
                {!waiting.length && pending.data && <p>Nothing waits for you. A request that needs a person appears here at once, on every page.</p>}
                {pending.error && <p>{pending.error}</p>}
              </div>
            )}
          </aside>
        )}
      </div>
      {action && <ActionDrawer id={action} onClose={() => open(null)} />}
      {palette && <Palette onClose={() => setPalette(false)} />}
      {locking && (
        <Dialog title="Start lockdown?" onClose={() => setLocking(false)}>
          <p>Every action of every agent is refused until an administrator ends the lockdown. Approved actions that have not started are refused too.</p>
          <div className="row end">
            <button onClick={() => setLocking(false)}>Cancel</button>
            <button className="danger" onClick={() => lock(true)}>
              Start lockdown
            </button>
          </div>
        </Dialog>
      )}
      <div className="toasts" role="status">
        {toasts.map((t) => (
          <div key={t.id} data-bad={t.bad ? "" : undefined}>
            <span>{t.text}</span>
            {t.undo && (
              <button
                onClick={async () => {
                  setToasts((list) => list.filter((x) => x.id !== t.id));
                  try {
                    await t.undo?.();
                    say("Undone.");
                  } catch (e) {
                    fail(e);
                  }
                }}
              >
                Undo
              </button>
            )}
          </div>
        ))}
      </div>
    </Context>
  );
}
