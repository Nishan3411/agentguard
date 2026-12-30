"use client";

import { type FormEvent, useState } from "react";

import { Brand } from "@/components/shell";
import { api } from "@/lib/api";

export default function Login() {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api("/login", "POST", { username: form.get("username"), password: form.get("password") });
      location.assign("/");
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="login">
      <svg className="ring" viewBox="-500 -500 1000 1000" aria-hidden="true">
        {TILES.map(([x, y, k], i) => (
          <path key={i} d={`M${x - 26} ${y - 45}h52l26 45l-26 45h-52l-26 -45z`} className={k} />
        ))}
      </svg>
      <div>
        <h1>
          <Brand size={44} /> AgentGuard
        </h1>
        <form onSubmit={submit}>
          <label>
            Username
            <input name="username" autoComplete="username" autoCapitalize="none" required maxLength={64} autoFocus />
          </label>
          <label>
            Password
            <input name="password" type="password" autoComplete="current-password" required maxLength={256} />
          </label>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
          <button className="primary" disabled={busy}>
            {busy ? "Signing in" : "Sign in"}
          </button>
        </form>
        <p className="soft">The first start prints the passwords in the terminal. To set a new one, run <code>python -m agentguard reset-password</code> on the machine that runs the gateway.</p>
      </div>
    </main>
  );
}

/** A shell of tiles around the form: most closed, a few open, a few waiting. */
const TILES = (() => {
  const out: [number, number, string][] = [];
  for (let q = -7; q <= 7; q++) {
    for (let r = -7; r <= 7; r++) {
      const x = q * 82;
      const y = (r + q / 2) * 94;
      const far = Math.hypot(x, y);
      if (far < 300 || far > 520) continue;
      const n = Math.abs(q * 7 + r * 13) % 11;
      out.push([x, y, n === 3 ? "wait" : n === 5 ? "open" : ""]);
    }
  }
  return out;
})();
