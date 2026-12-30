"use client";

import { useRouter } from "next/navigation";

import { clock, dateTime, decidedBy } from "@/lib/format";
import type { ActionRow } from "@/lib/types";
import { target } from "./action";
import { useShell } from "./shell";
import { Mark, RowMenu, SignalTags, statusText } from "./ui";

const today = (ts: number) => new Date(ts * 1000).toDateString() === new Date().toDateString();
export const when = (ts: number): string => (today(ts) ? clock(ts) : new Date(ts * 1000).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }));

/** Actions as rows. A row opens the action in the drawer; the page stays. */
export function ActionTable({ rows, short }: { rows: ActionRow[]; short?: boolean }) {
  const { open, say } = useShell();
  const router = useRouter();
  return (
    <div className="scroll">
      <table className="actions">
        <thead>
          <tr>
            <th>Time</th>
            <th>Outcome</th>
            <th>Tool and agent</th>
            <th className="hide-sm">Going to</th>
            {!short && <th className="hide-sm">Decided by</th>}
            <th className="hide-sm">Content</th>
            {!short && <th className="hide-sm">State</th>}
            <th>
              <span className="sr">More</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((a) => (
            <tr key={a.id} className="pick" onClick={() => open(a.id)}>
              <td className="num nowrap soft" style={{ textAlign: "left" }} title={dateTime(a.ts)}>
                {when(a.ts)}
              </td>
              <td>
                <Mark decision={a.decision} />
              </td>
              <td className="wrap">
                <button
                  className="link"
                  onClick={(e) => {
                    e.stopPropagation();
                    open(a.id);
                  }}
                >
                  {a.tool}
                </button>
                <div className="soft small">{a.agent}</div>
              </td>
              <td className="wrap hide-sm">{target(a) || <span className="soft">nobody outside</span>}</td>
              {!short && (
                <td className="hide-sm wrap">
                  <code>{decidedBy(a.layer, a.rule_id)}</code>
                </td>
              )}
              <td className="hide-sm">
                <SignalTags signals={a.signals} />
              </td>
              {!short && <td className="hide-sm">{statusText(a.status)}</td>}
              <td>
                <RowMenu
                  label={`${a.tool} at ${when(a.ts)}`}
                  items={[
                    ["Open", () => open(a.id)],
                    ["Replay the session", () => router.push(`/replay/?session=${a.session_id}&at=${a.id}`)],
                    [`Everything ${a.agent} did`, () => router.push(`/activity/?agent=${encodeURIComponent(a.agent)}`)],
                    [
                      "Copy link",
                      () => {
                        void navigator.clipboard.writeText(`${location.origin}/activity/?action=${a.id}`);
                        say("Link copied.");
                      },
                    ],
                  ]}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
