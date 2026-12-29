"use client";

import { type FormEvent, useState } from "react";

import { Dialog, Load } from "@/components/ui";
import { api, useApi } from "@/lib/api";
import { dateTime } from "@/lib/format";
import type { Role } from "@/lib/types";

interface Person {
  id: string;
  username: string;
  role: Role;
  disabled: number;
  created_at: number;
}

export default function Users() {
  const people = useApi<Person[]>("/users");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(work: () => Promise<unknown>) {
    try {
      await work();
      setError(null);
      setAdding(false);
      people.reload();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void act(() => api("/users", "POST", Object.fromEntries(new FormData(event.currentTarget))));
  }

  return (
    <>
      <div className="head">
        <div>
          <h1>People</h1>
          <p>Viewers can look. Approvers can also decide held actions. Administrators can also change agents, policies and people.</p>
        </div>
        <button className="primary" onClick={() => setAdding(true)}>
          Add person
        </button>
      </div>
      {error && !adding && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      <section className="sheet">
        <Load from={people}>
          {(rows) => (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Username</th>
                    <th>Role</th>
                    <th>Added</th>
                    <th>Access</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((p) => (
                    <tr key={p.id}>
                      <td style={{ fontWeight: 600 }}>{p.username}</td>
                      <td>
                        <select
                          aria-label={`Role of ${p.username}`}
                          value={p.role}
                          onChange={(e) => act(() => api(`/users/${p.id}`, "PATCH", { role: e.target.value }))}
                        >
                          <option value="viewer">viewer</option>
                          <option value="approver">approver</option>
                          <option value="admin">admin</option>
                        </select>
                      </td>
                      <td className="nowrap">{dateTime(p.created_at)}</td>
                      <td>
                        <button onClick={() => act(() => api(`/users/${p.id}`, "PATCH", { disabled: !p.disabled }))}>
                          {p.disabled ? "Restore access" : "Remove access"}
                          <span className="sr"> for {p.username}</span>
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Load>
      </section>
      {adding && (
        <Dialog title="Add person" onClose={() => setAdding(false)}>
          <form onSubmit={create} style={{ padding: 0 }}>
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
                <option value="viewer">viewer</option>
                <option value="approver">approver</option>
                <option value="admin">admin</option>
              </select>
            </label>
            {error && <div className="error">{error}</div>}
            <div className="row end">
              <button type="button" onClick={() => setAdding(false)}>
                Cancel
              </button>
              <button className="primary">Add person</button>
            </div>
          </form>
        </Dialog>
      )}
    </>
  );
}
