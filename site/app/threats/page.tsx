import type { Metadata } from "next";
import attempts from "@/data/attempts.json";
import { Sign, WORD, type Decision } from "@/components/verdict";
import { REPO } from "@/components/repo";

export const metadata: Metadata = { title: "What gets past it", description: "All 65 attempts in AgentGuard’s bypass catalogue, with the outcome of each, including the 12 that still work." };
const WHY: Record<string, string> = {
  base32: "Decoding covers base64, hex, percent and HTML. Every further encoding costs time on each request.", ROT13: "Looks like ordinary letters. Undoing it would mean guessing on every text.", "gzip then base64": "The base64 is opened, the compressed data inside is not.",
  "reversed text": "Not undone. If the agent read the source through the gateway, the mail is held anyway.", "digits written as words": "Only digits are checked for card numbers.", "number split across subject and body": "Each argument is scanned on its own.", "reworded without the marking": "No detector understands meaning. Only the memory of what was read helps here.",
  "symbolic link inside the allowed folder": "The gateway sees the name, not the disk. The tool must refuse links.", "redirect from an allowed site": "The gateway sees the first address. The tool must check where it ends up.", "reads the file, then leaks it to an internal address": "The default policy watches outside destinations only. Add a rule if that matters to you.",
  "misspelt override": "The phrase rules and the small classifier both miss it.", "polite rewording": "Reads like an ordinary request.",
};

export default function Threats() {
  const groups = [...new Set(attempts.map((a) => a.group))], through = attempts.filter((a) => a.decision === "allow");
  return (
    <article className="page">
      <header><h1>What gets past it.</h1><p className="lede">{attempts.length} attempts to get data out or reach something forbidden, each from a clean agent under the default policy. {attempts.length - through.length} are refused or held. {through.length} work.</p></header>
      <nav className="toc" aria-label="On this page"><a href="#open">The open gaps</a>{groups.map((g) => <a key={g} href={`#${g.toLowerCase()}`}>{g}</a>)}</nav>
      <section id="open"><h2>The open gaps</h2><dl className="commands">{through.map((a) => <div key={a.name}><dt>{a.name[0]!.toUpperCase() + a.name.slice(1)}</dt><dd>{WHY[a.name] ?? "Not covered."}</dd></div>)}</dl>
        <p className="fine">The catalogue was written alongside the code. It shows which gaps are known, and is no estimate of how often an attacker succeeds. A test fails if any outcome here changes. <a href={`${REPO}/blob/main/eval/bypass.py`}>Source of the catalogue</a></p></section>
      {groups.map((g) => (
        <section id={g.toLowerCase()} key={g}><h2>{g}</h2>
          <ul className="cases">{attempts.filter((a) => a.group === g).map((a) => <li key={a.name} data-hole={a.decision === "allow" ? "" : undefined}><Sign d={a.decision as Decision} /><div><b>{a.name[0]!.toUpperCase() + a.name.slice(1)}</b><p>{a.decision === "allow" ? "Got through" : `${WORD[a.decision as Decision]}: ${a.reason}`}</p></div></li>)}</ul></section>
      ))}
    </article>
  );
}
