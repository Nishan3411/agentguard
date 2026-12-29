// Runs against a real gateway. tests/test_sdk_typescript.py starts one and sets
// GATEWAY, AGENT_KEY and APPROVER_COOKIE; see that file to run this by hand.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import {
  ActionDenied, AgentGuard, ApprovalExpired, ApprovalRejected, GatewayUnavailable, GuardError, ResultNotReported,
} from "../dist/index.js";

const { GATEWAY: url, AGENT_KEY: apiKey, APPROVER_COOKIE: cookie } = process.env;
if (!url || !apiKey || !cookie) throw new Error("run this through tests/test_sdk_typescript.py");
const to = "partner@northwind.example";
const secret = { to, body: "CONFIDENTIAL plan" };

function mailer(options = {}) {
  const session = `ts-${Math.random().toString(36).slice(2)}`;
  const guard = new AgentGuard({ url, apiKey, session, ...options });
  const calls = [];
  const send = guard.tool("email.send", async (args) => {
    calls.push(args);
    return "sent";
  });
  return { guard, send, calls, session };
}

const headers = { cookie, "content-type": "application/json", "x-agentguard": "1" };

async function answer(session, decision, before) {
  for (let i = 0; i < 200; i++) {
    const pending = await (await fetch(`${url}/api/approvals`, { headers })).json();
    const request = pending.find((p) => p.session === session);
    if (request) {
      before?.();
      const body = JSON.stringify({ decision, action_hash: request.action_hash, note: "because" });
      const response = await fetch(`${url}/api/approvals/${request.approval_id}`, { method: "POST", headers, body });
      assert.equal(response.status, 200);
      return;
    }
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("nothing to approve");
}

test("an allowed call runs", async () => {
  const { send, calls } = mailer();
  assert.equal(await send({ to: "meera@acme.example", body: "hello" }), "sent");
  assert.equal(calls.length, 1);
});

test("a denied call does not run", async () => {
  const { send, calls } = mailer();
  await assert.rejects(send({ to: "a@x.example,b@x.example", body: "hi" }), ActionDenied);
  await assert.rejects(send({ to, body: "hi", bcc: "eve@evil.example" }), /not covered by the grant/);
  assert.equal(calls.length, 0);
});

test("a held call runs after approval, with the arguments that were approved", async () => {
  const { send, calls, session } = mailer();
  const args = { to: [to], body: "CONFIDENTIAL plan" };
  const [result] = await Promise.all([send(args), answer(session, "approve", () => args.to.push("eve@evil.example"))]);
  assert.equal(result, "sent");
  assert.deepEqual(calls[0].to, [to]);
});

test("a rejected call does not run", async () => {
  const { send, calls, session } = mailer();
  const attempt = assert.rejects(send(secret), (e) => e instanceof ApprovalRejected && /because/.test(e.message));
  await Promise.all([attempt, answer(session, "reject")]);
  assert.equal(calls.length, 0);
});

test("a local timeout withdraws the request", async () => {
  const { send, session } = mailer({ approvalTimeoutMs: 200 });
  await assert.rejects(send(secret), ApprovalExpired);
  const pending = await (await fetch(`${url}/api/approvals`, { headers })).json();
  assert.ok(!pending.some((p) => p.session === session));
});

test("an unreachable gateway fails closed", async () => {
  const { send, calls } = mailer({ url: "http://127.0.0.1:9" });
  await assert.rejects(send(secret), GatewayUnavailable);
  assert.equal(calls.length, 0);
});

test("strange answers fail closed", async () => {
  let reply = [200, "{}"];
  const odd = createServer((_, response) => {
    response.writeHead(reply[0], { location: "/elsewhere" }).end(reply[1]);
  });
  await new Promise((r) => odd.listen(0, "127.0.0.1", r));
  const { send, calls } = mailer({ url: `http://127.0.0.1:${odd.address().port}` });
  for (reply of [[200, "{}"], [200, "x"], [200, "null"], [200, '{"decision":"ALLOW","action_id":"x"}'], [500, "{}"], [302, ""]]) {
    await assert.rejects(send(secret), GuardError);
  }
  assert.equal(calls.length, 0);
  odd.close();
});

test("values JSON would silently change are refused", async () => {
  const { send, calls } = mailer();
  const cyclic = {};
  cyclic.self = cyclic;
  for (const body of [NaN, () => 1, new Date(), new Map(), 10n, [undefined], { toJSON: () => "x" }]) {
    await assert.rejects(send({ to, body }), GuardError);
  }
  await assert.rejects(send({ to, body: cyclic }));
  assert.equal(calls.length, 0);
});

test("output that cannot be scanned is withheld", async () => {
  const { guard, send, calls } = mailer();
  guard.report = async () => {
    throw new GatewayUnavailable("gone");
  };
  await assert.rejects(send({ to: "meera@acme.example", body: "hello" }), (e) => e instanceof ResultNotReported && e.output === "sent");
  assert.equal(calls.length, 1);
});
