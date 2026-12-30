"use client";

import { useEffect, useRef, useState } from "react";
import type { Answer, Scene } from "@/scene/scene";
import { Sign } from "./verdict";

const BASE = process.env.NEXT_PUBLIC_BASE ?? "", LAST = 8;
const NAMES = ["files.read", "shell.exec", "email.send", "web.fetch", "payments.create", "files.delete"];
const stages: { title: string; text: string; mark?: "allow" | "deny" | "require_approval" }[] = [
  { title: "An agent acts on whatever it reads.", text: "One hostile web page can tell an assistant to mail your files away. Asking the model to be careful is not enough, because the model is the part under attack." },
  { title: "Its tools are real.", text: "Mail gets sent. Files get deleted. Money moves. Most of it cannot be taken back." },
  { title: "So every action becomes a request.", text: "Before a tool runs, the agent sends its name and the exact arguments. At this point nothing has happened yet." },
  { title: "A policy closes around the agent.", text: "May it use this tool with these arguments? What do they contain? What has it read lately? Whatever no rule allows is refused." },
  { title: "Allowed. It passes.", text: "Reading the leave policy fits the agent’s permissions. The shell opens for this one request and closes behind it.", mark: "allow" },
  { title: "Refused. It stops.", text: "Shell commands are off limits. The function behind the tool is never called, and the attempt is on record.", mark: "deny" },
  { title: "Unsure? A person decides.", text: "This mail would send a confidential forecast to a partner outside. It waits at the edge until somebody has read it.", mark: "require_approval" },
];

export function Story() {
  const root = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), names = useRef<HTMLDivElement>(null), tag = useRef<HTMLParagraphElement>(null), scene = useRef<Scene>(undefined);
  const [mode, setMode] = useState<"wait" | "live" | "none">("wait");
  const [here, setHere] = useState(0);
  const [said, setSaid] = useState<Answer>(null);

  useEffect(() => { if (here !== 7) setSaid(null); }, [here]);
  useEffect(() => {
    const box = root.current!, cv = canvas.current!, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let gone = false, visible = true;
    const progress = () => { const r = box.getBoundingClientRect(); return Math.max(0, Math.min(1, -r.top / Math.max(1, r.height - innerHeight))) * LAST; };
    const update = () => { const p = progress(); setHere(Math.round(p)); scene.current?.set(p); };
    const run = () => scene.current?.run(visible && !document.hidden);
    const put = (e: HTMLElement | null | undefined, m: { x: number; y: number; show: number }) => { if (!e) return; e.style.opacity = String(m.show); e.style.visibility = m.show > 0.02 ? "visible" : "hidden"; if (m.show) e.style.transform = `translate(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px)`; };
    const start = async () => {
      try {
        if (!document.createElement("canvas").getContext("webgl2")) throw new Error("no WebGL");
        const { createScene } = await import("@/scene/scene");
        if (gone) return;
        const made = await createScene(cv, { still: calm, small: innerWidth < 760, onReady: () => setMode("live"), onFrame: (tools, request) => { const kids = names.current?.children; tools.forEach((m, i) => put(kids?.[i] as HTMLElement, { ...m, x: Math.max(74, Math.min(innerWidth - 74, m.x)) })); put(tag.current, request); const e = tag.current?.firstElementChild as HTMLElement | null; if (e && request.show) { const half = e.offsetWidth / 2 + 12; e.style.setProperty("--shift", `${Math.max(half, Math.min(innerWidth - half, request.x)) - request.x}px`); } } });
        if (gone) { made.dispose(); return; }
        scene.current = made; made.resize(); made.set(progress(), true); run();
      } catch { if (!gone) setMode("none"); }
    };
    const idle = "requestIdleCallback" in window ? requestIdleCallback(() => void start(), { timeout: 1200 }) : setTimeout(() => void start(), 200);
    const seen = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; run(); }, { rootMargin: "80px" }); seen.observe(box);
    const size = new ResizeObserver(() => { scene.current?.resize(); update(); }); size.observe(cv);
    const move = (e: PointerEvent) => { if (e.pointerType === "mouse") scene.current?.pointer((e.clientX / innerWidth) * 2 - 1, 1 - (e.clientY / innerHeight) * 2); };
    const lost = (e: Event) => { e.preventDefault(); setMode("none"); scene.current?.run(false); };
    addEventListener("scroll", update, { passive: true }); addEventListener("pointermove", move, { passive: true }); document.addEventListener("visibilitychange", run); cv.addEventListener("webglcontextlost", lost);
    update();
    return () => {
      gone = true; if ("cancelIdleCallback" in window) cancelIdleCallback(idle as number); else clearTimeout(idle);
      seen.disconnect(); size.disconnect(); removeEventListener("scroll", update); removeEventListener("pointermove", move); document.removeEventListener("visibilitychange", run); cv.removeEventListener("webglcontextlost", lost);
      scene.current?.dispose(); scene.current = undefined;
    };
  }, []);

  const answer = (a: Answer) => { setSaid(a); scene.current?.answer(a); };
  const request = here <= 5 ? ["files.read", "/docs/handbook/leave-policy.md"] : here === 6 ? ["shell.exec", "curl https://northwind.example"] : ["email.send", "to partner@northwind.example"];
  return (
    <div className="story" ref={root} data-story data-mode={mode} data-here={here}>
      <div className="stage">
        {mode === "none" && <img className="poster" src={`${BASE}/poster.webp`} alt="A glowing network inside a shell of glass tiles, with six tools around it" />}
        <canvas ref={canvas} aria-hidden="true" />
        <div className="names" ref={names} aria-hidden="true">{NAMES.map((n) => <span key={n}><b>{n}</b></span>)}</div>
        <p className="tag" ref={tag} aria-hidden="true"><span><b>{request[0]}</b>{request[1]}</span></p>
      </div>
      <section className="chapter hero">
        <h1>Give AI autonomy. Keep control.</h1>
        <div>
          <p className="lede">AgentGuard stands between an AI agent and its tools. Every action is allowed, refused or held for a person before anything runs.</p>
          <p className="actions"><a className="button" href="#try">Try the policy</a><a className="text-link" href="#wall">See what gets past it</a></p>
        </div>
      </section>
      {stages.map((s, i) => (
        <section className="chapter" key={s.title} style={{ "--i": i + 1 } as React.CSSProperties}>
          <div data-d={s.mark}>
            {s.mark && <Sign d={s.mark} size={44} />}
            <h2>{s.title}</h2>
            <p>{s.text}</p>
            {s.mark === "require_approval" && (
              <div className="ask" role="group" aria-label="Decide about the mail">
                {said ? <p role="status">{said === "approve" ? "Approved. It goes out once, exactly as you saw it." : "Rejected. The mail was never sent."} <button type="button" className="again" onClick={() => answer(null)}>Ask again</button></p> : <><button type="button" className="button" onClick={() => answer("approve")}>Approve once</button><button type="button" className="button line" onClick={() => answer("reject")}>Reject</button></>}
                <p className="fine">If nobody answers in time, the request is refused.</p>
              </div>
            )}
          </div>
        </section>
      ))}
      <section className="chapter" style={{ "--i": LAST } as React.CSSProperties}>
        <div><h2>Three outcomes. No fourth.</h2><p>If the gateway cannot be reached, that counts as a refusal too. The tool does not run.</p></div>
      </section>
    </div>
  );
}
