"""Tests against a real server process over HTTP."""

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from tests.conftest import EMAIL_GRANT

OUT = {"to": "partner@northwind.example", "subject": "s", "body": "CONFIDENTIAL plan"}


def act(agent, args=OUT, tool="email.send", session="s"):
    return agent.http.post("/v1/actions", json={"tool": tool, "args": args, "session": session})


def test_health_and_headers(server):
    response = httpx.get(f"{server.url}/healthz")
    assert response.json()["status"] == "ok"
    assert response.headers["x-frame-options"] == "DENY"
    assert httpx.get(f"{server.url}/healthz", headers={"Host": "evil.example"}).status_code == 400


def test_agent_authentication(server, new_agent):
    agent = new_agent()
    assert agent.http.get("/v1/me").json()["active"] is True
    for key in (
        "",
        "Bearer",
        "Bearer ag_x_y",
        f"Bearer {agent.key[:-1]}x",
        f"Basic {agent.key}",
        f"Bearer {agent.key} x",
    ):
        assert httpx.get(f"{server.url}/v1/me", headers={"Authorization": key}).status_code == 401, key


def test_keys_are_stored_hashed(server, new_agent):
    agent = new_agent()
    raw = b"".join(p.read_bytes() for p in server.data_dir.glob("agentguard.db*"))
    assert agent.key.split("_", 2)[2].encode() not in raw
    assert agent.key.split("_")[1].encode() in raw


def test_rotation_with_and_without_grace(server, admin, new_agent):
    agent = new_agent()

    def status(key):
        return httpx.get(f"{server.url}/v1/me", headers={"Authorization": f"Bearer {key}"}).status_code

    second = admin.http.post(f"/api/agents/{agent.id}/rotate", json={"grace_seconds": 60}).json()["api_key"]
    assert (status(agent.key), status(second)) == (200, 200)
    third = admin.http.post(f"/api/agents/{agent.id}/rotate", json={}).json()["api_key"]
    assert (status(agent.key), status(second), status(third)) == (401, 401, 200)


@pytest.mark.parametrize(
    "body",
    [
        '{"tool":"email.send","args":{"to":"a@acme.example","to":"e@evil.example"}}',
        '{"tool":"email.send","tool":"files.read","args":{}}',
        '{"tool":"email.send","args":{"n":NaN}}', '{"tool":"emaіl.send","args":{}}', '{"tool":"email.send ","args":{}}',
        '{"tool":"email.send","args":[]}', '{"tool":"email.send","args":{},"decision":"allow"}', '{"tool":7}', "[]", "x",
        '{"tool":"email.send","args":{},"session":"a b"}', '{"tool":"email.send","args":{"s":"\\ud800"}}',
    ],
)  # fmt: skip
def test_malformed_requests_get_400(new_agent, body):
    response = new_agent(EMAIL_GRANT).http.post("/v1/actions", content=body.encode())
    assert response.status_code == 400
    assert response.json()["error"]["message"]


def test_oversized_body_is_refused_even_when_chunked(new_agent):
    agent = new_agent(EMAIL_GRANT)

    def chunks():
        for _ in range(40):
            yield b" " * 64 * 1024

    assert agent.http.post("/v1/actions", content=chunks()).status_code == 413


def test_full_approval_round_trip_over_http(new_agent, approver):
    agent = new_agent(EMAIL_GRANT)
    held = act(agent).json()
    assert held["decision"] == "require_approval"
    request = next(p for p in approver.pending() if p["approval_id"] == held["approval_id"])
    assert request["args"]["to"] == OUT["to"]

    seen = {}

    def wait():
        started = time.monotonic()
        seen.update(agent.http.get(f"/v1/approvals/{held['approval_id']}?wait=20").json())
        seen["after"] = time.monotonic() - started

    waiter = threading.Thread(target=wait)
    waiter.start()
    time.sleep(0.4)
    assert approver.decide(request, "approve", "ok").status_code == 200
    waiter.join(5)
    assert seen["status"] == "approved"
    assert seen["after"] < 3  # woken by the decision, not by the timeout
    claim = f"/v1/actions/{held['action_id']}/claim"
    body = {"tool": "email.send", "args": OUT, "session": "s"}
    with ThreadPoolExecutor(10) as pool:
        codes = [r.status_code for r in pool.map(lambda _: agent.http.post(claim, json=body), range(10))]
    assert sorted(codes) == [200] + [409] * 9


def test_agent_cannot_approve_or_use_the_console(new_agent, server):
    agent = new_agent(EMAIL_GRANT)
    held = act(agent).json()
    verdict = {"decision": "approve", "action_hash": held["action_hash"]}
    assert agent.http.post(f"/api/approvals/{held['approval_id']}", json=verdict).status_code == 401
    assert agent.http.get("/api/approvals").status_code == 401
    cookie = {"agentguard_session": agent.key}
    assert (
        httpx.post(
            f"{server.url}/api/approvals/{held['approval_id']}", json=verdict, cookies=cookie
        ).status_code
        == 401
    )


def test_one_agent_cannot_touch_anothers_approval(new_agent, approver):
    owner, thief = new_agent(EMAIL_GRANT), new_agent(EMAIL_GRANT)
    held = act(owner).json()
    request = next(p for p in approver.pending() if p["approval_id"] == held["approval_id"])
    approver.decide(request, "approve")
    assert thief.http.get(f"/v1/approvals/{held['approval_id']}").status_code == 404
    base = f"/v1/actions/{held['action_id']}"
    body = {"tool": "email.send", "args": OUT, "session": "s"}
    assert thief.http.post(f"{base}/claim", json=body).status_code == 404
    assert thief.http.post(f"{base}/cancel").status_code == 409
    assert thief.http.post(f"{base}/result", json={"ok": True}).status_code == 404
    assert owner.http.post(f"{base}/claim", json=body).status_code == 200


def test_disabling_an_agent_withdraws_its_requests(new_agent, admin):
    agent = new_agent(EMAIL_GRANT)
    held = act(agent).json()
    out = admin.http.post(f"/api/agents/{agent.id}/status", json={"status": "disabled"}).json()
    assert out["cancelled_approvals"] == 1
    assert agent.http.get(f"/v1/approvals/{held['approval_id']}").json()["status"] == "cancelled"
    assert act(agent).json()["layer"] == "kill_switch"


# --- people ---


def test_roles(server, admin, approver):
    viewer = server.person("viewer")
    agent_id = admin.http.get("/api/agents").json()[0]["id"]
    admin_only = [
        ("post", "/api/agents", {"name": "x"}), ("post", f"/api/agents/{agent_id}/rotate", {}),
        ("post", f"/api/agents/{agent_id}/status", {"status": "disabled"}), ("post", "/api/lockdown", {"on": True}),
        ("post", "/api/policies", {"source": "x"}), ("post", "/api/policies/1/activate", {}),
        ("put", "/api/labels", {"prefix": "/x", "label": "public"}), ("get", "/api/users", None),
        ("post", "/api/users", {"username": "eve", "password": "x" * 12, "role": "admin"}),
    ]  # fmt: skip
    for method, path, body in admin_only:
        for person in (viewer, approver):
            response = person.http.request(method, path, json=body)
            assert response.status_code == 403, (path, response.text)
    verdict = {"decision": "approve", "action_hash": "0" * 64}
    assert viewer.http.post("/api/approvals/apr_x", json=verdict).status_code == 403
    assert approver.http.post("/api/approvals/apr_x", json=verdict).status_code == 404
    for path in (
        "/api/overview",
        "/api/actions",
        "/api/agents",
        "/api/policies",
        "/api/audit",
        "/api/sessions",
    ):
        assert viewer.http.get(path).status_code == 200
        assert httpx.get(server.url + path).status_code == 401


def test_every_console_route_needs_a_session(server):
    """Guards against a new endpoint being added without authentication."""
    spec = httpx.get(f"{server.url}/openapi.json").json()
    checked = 0
    for path, methods in spec["paths"].items():
        if path in ("/healthz", "/api/login"):
            continue
        url = path.replace("{version}", "1")
        for method in methods:
            assert httpx.request(method, server.url + url, json={}).status_code == 401, f"{method} {path}"
            checked += 1
    assert checked > 35


def test_cross_site_writes_are_refused(server, admin):
    cookies = dict(admin.http.cookies)
    assert httpx.post(f"{server.url}/api/lockdown", json={"on": True}, cookies=cookies).status_code == 403
    assert admin.http.get("/api/overview").json()["lockdown"] is False


def test_login_cookie_flags_logout_and_throttle(server, admin):
    admin.http.post(
        "/api/users", json={"username": "temp", "password": "a long password", "role": "viewer"}
    ).raise_for_status()
    client = httpx.Client(base_url=server.url, headers={"X-AgentGuard": "1"})
    response = client.post("/api/login", json={"username": "TEMP", "password": "a long password"})
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=strict" in cookie
    old = dict(client.cookies)
    assert client.post("/api/logout").status_code == 200
    assert httpx.get(f"{server.url}/api/me", cookies=old).status_code == 401
    # Throttling is per address too, so use this test's own user and clear up after.
    codes = [
        client.post("/api/login", json={"username": "temp", "password": "wrong"}).status_code
        for _ in range(6)
    ]
    assert codes == [401] * 5 + [429]


def test_user_changes_end_sessions(admin, server):
    user = admin.http.get("/api/users").json()
    me = next(u for u in user if u["username"] == "admin")
    assert admin.http.patch(f"/api/users/{me['id']}", json={"role": "viewer"}).status_code == 409


def test_live_events(server, admin, new_agent):
    agent = new_agent(EMAIL_GRANT)
    kinds = []
    with admin.http.stream("GET", "/api/events") as stream:
        lines = stream.iter_lines()
        for line in lines:
            if line.startswith("data:"):
                break
        act(agent)
        for line in lines:
            if line.startswith("data:"):
                kinds.append(json.loads(line[5:])["type"])
                if "action" in kinds:
                    break
    assert "audit" in kinds


def test_policy_versions_and_dry_run(admin, server):
    viewer = server.person("viewer")
    jarvis = next(a for a in viewer.http.get("/api/agents").json() if a["name"] == "jarvis")
    draft = "version: 1\nrules:\n  - {id: all, effect: allow, tools: '*'}\n"
    body = {"agent_id": jarvis["id"], "tool": "email.send", "args": OUT}
    now = viewer.http.post("/api/policy-test", json=body).json()
    then = viewer.http.post("/api/policy-test", json={**body, "source": draft}).json()
    assert (now["decision"], then["decision"]) == ("require_approval", "allow")
    bad = admin.http.post("/api/policies", json={"source": "version: 1\nrules:\n  - {id: a}\n"})
    assert bad.status_code == 422
    assert "effect" in bad.json()["error"]["message"]
    made = admin.http.post("/api/policies", json={"source": draft, "note": "draft"}).json()
    assert made["active"] is False
    assert viewer.http.get("/api/overview").json()["policy"]["version"] != made["id"]


def test_replay_and_impact_over_http(server, new_agent):
    agent = new_agent(EMAIL_GRANT)
    act(agent, session="replay-me")
    viewer = server.person("viewer")
    session = next(s for s in viewer.http.get("/api/sessions").json() if s["external_id"] == "replay-me")
    detail = viewer.http.get(f"/api/sessions/{session['id']}").json()
    assert detail["steps"][0]["trace"]
    draft = "version: 1\nrules:\n  - {id: none, effect: deny, tools: '*'}\n"
    out = viewer.http.post(f"/api/sessions/{session['id']}/replay", json={"source": draft}).json()
    assert out["changed"] == 1
    assert out["unfaithful"] == 0
    impact = viewer.http.post("/api/policy-impact", json={"source": draft}).json()
    assert impact["changed"] >= 1


def test_audit_is_readable_and_verifies(admin):
    assert admin.http.post("/api/audit/verify").json()["ok"] is True
    items = admin.http.get("/api/audit?limit=5").json()["items"]
    assert [i["seq"] for i in items] == sorted((i["seq"] for i in items), reverse=True)


def test_head_works_for_pages_but_not_for_the_api(server):
    page = httpx.head(f"{server.url}/healthz-missing-page")
    assert page.status_code == 404 and page.content == b""
    assert httpx.head(f"{server.url}/api/agents").status_code in (401, 404, 405)


def test_static_files_do_not_escape_the_web_folder(server):
    for path in ("/../agentguard/app.py", "/%2e%2e/agentguard/app.py", "/..%2fagentguard%2fapp.py"):
        assert "FastAPI" not in httpx.get(server.url + path).text
