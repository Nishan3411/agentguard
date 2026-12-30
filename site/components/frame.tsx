"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Logo } from "./logo";
import { REPO } from "./repo";

const links: [string, string][] = [["/#try", "Try it"], ["/threats/", "What gets past"], ["/#connect", "Connect"], ["/docs/", "Docs"]];

export function Header() {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, [open]);
  return (
    <header className="head" data-open={open ? "" : undefined}>
      <a className="skip" href="#main">Skip to content</a>
      <Link href="/" className="brand" aria-label="AgentGuard, home"><Logo /><span>AgentGuard</span></Link>
      <button type="button" className="head-menu" aria-expanded={open} aria-controls="nav" onClick={() => setOpen(!open)}>{open ? "Close" : "Menu"}</button>
      <nav id="nav" aria-label="Main">
        {links.map(([href, label]) => <Link key={href} href={href} onClick={() => setOpen(false)} aria-current={path === href ? "page" : undefined}>{label}</Link>)}
        <a href={REPO}>Source</a>
      </nav>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <p className="foot-mark"><Logo size={44} /></p>
      <p>AgentGuard is an open-source portfolio project by Nishant Panchal, built with AI assistance. No outside party has reviewed its security, and it has not been used in production.</p>
      <ul>
        <li><Link href="/docs/">Documentation</Link></li><li><Link href="/threats/">Bypass catalogue</Link></li><li><a href={REPO}>Source code</a></li><li><a href={`${REPO}/blob/main/LICENSE`}>MIT licence</a></li>
      </ul>
    </footer>
  );
}
