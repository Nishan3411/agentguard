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
    <main className="gate">
      <div className="sheet">
        <header>
          <h1 className="brand" style={{ color: "inherit", padding: 0 }}>
            <Brand />
          </h1>
        </header>
        <form onSubmit={submit}>
          <p className="muted">Agent actions are checked here before they happen. Sign in to review them.</p>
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
          <p className="muted small">The first run prints the passwords in the terminal.</p>
        </form>
        <div className="mrz" aria-hidden="true">
          {"P<AGENTGUARD<<CHECKPOINT<<<<<<<<<<<<<<<<<<<<<<<"}
        </div>
      </div>
    </main>
  );
}
