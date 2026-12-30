"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";

import { useApi } from "@/lib/api";
import { PAGES } from "@/lib/nav";
import type { Agent, SessionRow } from "@/lib/types";
import { useCan, useShell } from "./shell";

interface Item { name: string; about: string; go: () => void }

export function Palette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const { theme, setTheme, askLockdown, waiting, overview } = useShell();
  const admin = useCan("admin");
  const agents = useApi<Agent[]>("/agents");
  const sessions = useApi<SessionRow[]>("/sessions?limit=40");
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    const d = dialog.current;
    d?.showModal();
    return () => d?.close();
  }, []);

  const items = useMemo(() => {
    const to = (href: string) => () => router.push(href);
    const all: Item[] = [
      ...waiting.map((a) => ({ name: `Decide: ${a.tool} by ${a.agent}`, about: a.reason, go: to(`/approvals/?id=${a.id}`) })),
      ...PAGES.map((p) => ({ name: p.label, about: p.about, go: to(p.href) })),
      ...(agents.data ?? []).map((a) => ({ name: `Agent ${a.name}`, about: a.description, go: to(`/agents/?id=${a.id}`) })),
      { name: theme === "dark" ? "Use the light theme" : "Use the dark theme", about: "Remembered in this browser", go: () => setTheme(theme === "dark" ? "light" : "dark") },
      ...(admin && !overview?.lockdown ? [{ name: "Start lockdown", about: "Refuse every action until it ends", go: askLockdown }] : []),
      ...(sessions.data ?? []).map((s) => ({ name: `Replay ${s.external_id}`, about: `${s.agent}, ${s.actions} actions`, go: to(`/replay/?session=${s.id}`) })),
    ];
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = all.filter((i) => words.every((w) => `${i.name} ${i.about}`.toLowerCase().includes(w))).slice(0, 12);
    return q.trim() ? [...found, { name: `Search activity for “${q.trim()}”`, about: "Tools, reasons and arguments", go: to(`/activity/?q=${encodeURIComponent(q.trim())}`) }] : found;
  }, [q, waiting, agents.data, sessions.data, theme, setTheme, askLockdown, admin, overview?.lockdown, router]);
  const here = Math.min(at, items.length - 1);
  useEffect(() => {
    void list.current?.children[here]?.scrollIntoView({ block: "nearest" }); // newer browsers return a promise
  }, [here]);
  const run = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    i.go();
  };
  return (
    <dialog ref={dialog} className="palette" aria-label="Search and commands" onCancel={onClose} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <input
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={`pal-${here}`}
        aria-label="Search pages, agents, sessions and commands"
        placeholder="Page, agent, session or any text"
        autoFocus
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          const d = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (d) {
            e.preventDefault();
            setAt((here + d + items.length) % items.length);
          } else if (e.key === "Enter") {
            e.preventDefault();
            run(items[here]);
          }
        }}
      />
      <ul id="palette-list" role="listbox" aria-label="Results" ref={list}>
        {items.map((i, n) => (
          <li key={i.name} id={`pal-${n}`} role="option" aria-selected={n === here} onPointerMove={() => setAt(n)} onClick={() => run(i)}>
            <b>{i.name}</b>
            <span>{i.about}</span>
          </li>
        ))}
      </ul>
    </dialog>
  );
}
