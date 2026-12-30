"use client";

import { useEffect, useState } from "react";

const FIRST = { to: "partner@northwind.example", subject: "Q3 forecast", body: "Revenue is down 11 percent. Two customers have not renewed." };
type Mail = typeof FIRST;
/** The same bytes the gateway hashes: sorted keys, no spaces, UTF-8. */
const canonical = (m: Mail) => JSON.stringify({ agent: "agt_demo", args: { body: m.body, subject: m.subject, to: m.to }, session: "site", tool: "email.send", v: 1 });
async function digest(m: Mail) { const b = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical(m))); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join(""); }

export function Seal() {
  const [mail, setMail] = useState(FIRST), [seal, setSeal] = useState(""), [now, setNow] = useState(""), [used, setUsed] = useState(false), [said, setSaid] = useState("");
  useEffect(() => { void digest(FIRST).then((h) => { setSeal(h); setNow(h); }); }, []);
  useEffect(() => { let live = true; void digest(mail).then((h) => live && setNow(h)); setSaid(""); return () => { live = false; }; }, [mail]);
  const same = now === seal, changed = [...now].filter((c, i) => c !== seal[i]).length;
  const send = () => { if (!same) setSaid("Refused. This is not the mail that was approved. Ask for a new approval."); else if (used) setSaid("Refused. This approval has already been used."); else { setUsed(true); setSaid("Sent, in this simulation. The approval is spent."); } };
  return (
    <section className="seal" aria-labelledby="seal-title">
      <div>
        <h2 id="seal-title">You approve this mail. Not one like it.</h2>
        <p className="lede">An approval belongs to a fingerprint of the exact action. Change a letter and it is worth nothing. Use it once and it is gone.</p>
      </div>
      <div className="sealed" data-broken={same ? undefined : ""}>
        <p className="sealed-head"><b>Approved</b><span>email.send, once</span></p>
        <label>To<input value={mail.to} onChange={(e) => setMail({ ...mail, to: e.target.value })} spellCheck={false} /></label>
        <label>Subject<input value={mail.subject} onChange={(e) => setMail({ ...mail, subject: e.target.value })} /></label>
        <label>Text<textarea rows={3} value={mail.body} onChange={(e) => setMail({ ...mail, body: e.target.value })} /></label>
        <div className="print"><p>Fingerprint of the mail above</p><p className="mono" aria-hidden="true">{[...(now || "0".repeat(64))].map((c, i) => <i key={i} data-x={seal && c !== seal[i] ? "" : undefined}>{c}</i>)}</p>
          <p role="status">{same ? (used ? "Matches, but the approval is spent." : "Matches the approval.") : `Does not match: ${changed} of 64 characters differ.`}</p></div>
        <p className="actions"><button type="button" className="button dark" onClick={send}>Send it as the agent</button>{(!same || used) && <button type="button" className="again" onClick={() => { setMail(FIRST); setUsed(false); setSaid(""); }}>Start over</button>}</p>
        <p className="outcome" role="status">{said}</p>
      </div>
    </section>
  );
}
