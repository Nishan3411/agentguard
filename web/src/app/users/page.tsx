"use client";

import { type FormEvent, useState } from "react";

import { useCan, useShell } from "@/components/shell";
import { Dialog, Head, Load } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { Person, Role } from "@/lib/types";

const ROLES: [Role, string][] = [["viewer", "Reads everything"], ["approver", "Also decides held requests"], ["admin", "Also changes agents, policies and people"]];
type Open = { kind: "new" } | { kind: "password"; who: Person } | { kind: "off"; who: Person } | null;

export default function Team() {
  const admin = useCan("admin");
  const { user, theme, setTheme, say } = useShell();
  const people = useApi<Person[]>(admin ? "/users" : null);
  const [open, setOpen] = useState<Open>(null);
  const [error, setError] = useState<string | null>(null);

  async function act(work: () => Promise<unknown>, done?: string, undo?: () => Promise<unknown>) {
    try {
      await work();
      setError(null);
      setOpen(null);
      people.reload();
      if (done) say(done, undo && (() => undo().then(people.reload)));
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const patch = (p: Person, body: object) => api(`/users/${p.id}`, "PATCH", body);
  const create = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    void act(() => api("/users", "POST", body), `${String(body.username)} can sign in now.`);
  };
  const shown = error && (
    <div className="error" role="alert">
      {error}
    </div>
  );
  return (
    <>
      <Head
        title="Team"
        end={
          admin && (
            <button className="primary" onClick={() => { setError(null); setOpen({ kind: "new" }); }}>
              Add person
            </button>
          )
        }
      >
        The gateway enforces roles on every request. Hiding a button is only a courtesy.
      </Head>
      {!open && shown}
      <div className="cols wide">
        {admin ? (
          <section className="panel flush">
            <header>
              <h2>People</h2>
            </header>
            <Load from={people}>
              {(rows) => (
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Role</th>
                        <th className="hide-sm">Added</th>
                        <th>
                          <span className="sr">Actions</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <strong>{p.username}</strong> {p.username === user.username && <span className="soft">you</span>}
                            {Boolean(p.disabled) && <div className="tag bad">no access</div>}
                          </td>
                          <td>
                            <select aria-label={`Role of ${p.username}`} value={p.role} disabled={p.username === user.username} onChange={(e) => act(() => patch(p, { role: e.target.value }), `${p.username} is now ${e.target.value}.`, () => patch(p, { role: p.role }))}>
                              {ROLES.map(([r]) => (
                                <option key={r}>{r}</option>
                              ))}
                            </select>
                          </td>
                          <td className="nowrap hide-sm soft">{dateTime(p.created_at)}</td>
                          <td className="num">
                            <button className="link" onClick={() => { setError(null); setOpen({ kind: "password", who: p }); }}>
                              New password<span className="sr"> for {p.username}</span>
                            </button>
                            {p.username !== user.username && (
                              <>
                                <br />
                                <button className="link" onClick={() => (p.disabled ? act(() => patch(p, { disabled: false }), `${p.username} has access again.`) : (setError(null), setOpen({ kind: "off", who: p })))}>
                                  {p.disabled ? "Give access back" : "Remove access"}
                                  <span className="sr"> of {p.username}</span>
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Load>
          </section>
        ) : (
          <section className="panel">
            <h2>You</h2>
            <p>
              {user.username}, {user.role}. Only an administrator sees the list of people and changes roles.
            </p>
          </section>
        )}
        <div className="stack" style={{ gap: "var(--gap)" }}>
          <section className="panel">
            <h2>Roles</h2>
            <dl className="limits">
              {ROLES.map(([r, about]) => (
                <div key={r}>
                  <dt>{r}</dt>
                  <dd>{about}</dd>
                </div>
              ))}
            </dl>
          </section>
          <section className="panel">
            <h2>This browser</h2>
            <div className="seg" role="group" aria-label="Theme">
              {(["dark", "light"] as const).map((t) => (
                <button key={t} aria-pressed={theme === t} onClick={() => setTheme(t)}>
                  {t === "dark" ? "Dark" : "Light"}
                </button>
              ))}
            </div>
            <div className="row">
              <button
                onClick={() => {
                  for (const key of ["ag-views", "ag-range", "ag-risk-range", "ag-tray", "ag-theme"]) localStorage.removeItem(key);
                  location.reload();
                }}
              >
                Forget saved views and settings
              </button>
            </div>
          </section>
          <section className="panel">
            <h2>Demo data</h2>
            <p>A demo lives in its own folder. To start it over, stop the gateway, delete that folder and write a new week. It never touches a real one: the script refuses a folder that already holds data.</p>
            <pre className="json" tabIndex={0} role="region" aria-label="Commands to start the demo over">
              {"rm -r .agentguard-demo\nexport AGENTGUARD_DATA_DIR=.agentguard-demo\npython -m demo.history\npython -m agentguard serve"}
            </pre>
          </section>
        </div>
      </div>
      {open?.kind === "new" && (
        <Dialog title="Add person" onClose={() => setOpen(null)}>
          <form onSubmit={create}>
            <label>
              Username
              <input name="username" required pattern="[a-z0-9][a-z0-9_.\-]{0,62}" autoComplete="off" autoFocus />
            </label>
            <label>
              Password <span className="hint">At least 12 characters</span>
              <input name="password" type="password" required minLength={12} autoComplete="new-password" />
            </label>
            <label>
              Role
              <select name="role" defaultValue="approver">
                {ROLES.map(([r, about]) => (
                  <option key={r} value={r}>
                    {r}: {about.toLowerCase()}
                  </option>
                ))}
              </select>
            </label>
            {shown}
            <div className="row end">
              <button type="button" onClick={() => setOpen(null)}>
                Cancel
              </button>
              <button className="primary">Add person</button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "password" && (
        <Dialog title={`New password for ${open.who.username}`} onClose={() => setOpen(null)}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const password = new FormData(e.currentTarget).get("password");
              void act(() => patch(open.who, { password }), open.who.username === user.username ? undefined : `${open.who.username} has a new password and must sign in again.`);
            }}
          >
            <label>
              Password <span className="hint">At least 12 characters</span>
              <input name="password" type="password" required minLength={12} autoComplete="new-password" autoFocus />
            </label>
            <p className="soft">All sessions of {open.who.username} end, {open.who.username === user.username ? "yours too, so you sign in again" : "wherever they are signed in"}.</p>
            {shown}
            <div className="row end">
              <button type="button" onClick={() => setOpen(null)}>
                Cancel
              </button>
              <button className="primary">Set password</button>
            </div>
          </form>
        </Dialog>
      )}
      {open?.kind === "off" && (
        <Dialog title={`Remove the access of ${open.who.username}?`} onClose={() => setOpen(null)}>
          <p>They are signed out at once. What they decided stays in the record, and you can give the access back.</p>
          {shown}
          <div className="row end">
            <button onClick={() => setOpen(null)}>Cancel</button>
            <button className="danger" onClick={() => act(() => patch(open.who, { disabled: true }), `${open.who.username} has no access any more.`, () => patch(open.who, { disabled: false }))}>
              Remove access
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
