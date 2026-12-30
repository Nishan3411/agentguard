# Deployment

AgentGuard is one process, one port and one data directory. It is a portfolio project that has not had an
external security review; read [Before real use](#before-real-use) first.

What has been run: the local steps, backup, restore and restart are covered by automated tests.
The container was built and run on linux/arm64: health check, refusal without a key, restart with the audit chain intact, clean stop.
It has not been tried on linux/amd64. The proxy configurations below are untested examples.

## Local run

Python 3.12 and Node 20.9 or newer (Node is needed only to build the dashboard).

```sh
python3.12 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.lock
(cd web && npm ci && npm run build)
.venv/bin/python -m agentguard serve
```

The first start trains the classifier (a few seconds), creates `admin`, and prints a random password once. To
choose it yourself, set `AGENTGUARD_ADMIN_PASSWORD` for the first start. `serve --demo` also adds an example
agent, an approver and a viewer; leave it off for real use.

All settings are environment variables. [`.env.example`](../.env.example) lists every one with its default:

```sh
cp .env.example .env
set -a; . ./.env; set +a
.venv/bin/python -m agentguard serve
```

`SIGTERM` or Ctrl-C stops it cleanly, and `python -m agentguard health` exits 0 when the running gateway is healthy.
`GET /healthz` needs no login. It answers 503 when the database or policy cannot be read, and 200 with
`"status": "degraded"` when the audit log fails its integrity check, so alert on the text as well as the code.

## Container run

```sh
cp .env.example .env     # optional
docker compose up --build -d
docker compose logs agentguard     # the first start prints the admin password here
```

Anyone who can read the container logs can read that password, so change it by running
`docker compose exec agentguard python -m agentguard reset-password admin`, or set
`AGENTGUARD_ADMIN_PASSWORD` in `.env` and remove it after the first start.

The image runs as an unprivileged user (uid 10001) with a read-only root filesystem and no Linux capabilities.
State is in the `agentguard-data` volume. Inside the container the gateway listens on `0.0.0.0`; Compose publishes
the port on `127.0.0.1` of the host only. Agents in other containers on the same Compose network can use
`http://agentguard:7450` once `agentguard` is added to `AGENTGUARD_ALLOWED_HOSTS`.

## Public site

`site/` is separate from the gateway and needs no server of its own: `npm run build` writes plain files to `site/out`, for any static
host. Under a path instead of a domain root, name the path at build time: `SITE_BASE=/agentguard npm run build`. The site makes no
requests to a gateway; its policy demo runs in the visitor's browser. It has been served locally only, not from a public host.

## TLS

The gateway speaks plain HTTP. API keys and session cookies must not cross a network that way, so put a reverse
proxy in front and set:

```sh
AGENTGUARD_ALLOWED_HOSTS=guard.example.com,127.0.0.1
AGENTGUARD_SECURE_COOKIES=true
AGENTGUARD_TRUSTED_PROXY=127.0.0.1     # the proxy's address as the gateway sees it
```

Without `AGENTGUARD_TRUSTED_PROXY`, all users appear to come from the proxy and share one login limit. Never set
it to an address clients can connect from directly, because they could then forge theirs.

Caddy:

```
guard.example.com {
    reverse_proxy 127.0.0.1:7450
}
```

nginx (inside a `server` block with certificates). Buffering must be off for the live view, and the read timeout
longer than the 25-second approval poll:

```
location / {
    proxy_pass http://127.0.0.1:7450;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_buffering off;
    proxy_read_timeout 60s;
    client_max_body_size 1m;
}
```

Agents only need `/v1/`, and people only need the rest. If agents reach the gateway from another network, expose
`/v1/` alone there.

## Backup and restore

```sh
python -m agentguard backup /backups/agentguard-2026-01-31
```

This runs while the gateway is serving. It writes a new directory with the database, the audit key and a matching
anchor, then verifies the copy. In a container, write to a path on a mounted volume. The classifier is not included;
it is retrained on the next start.

**The backup contains the audit key, password hashes and masked action history. Store it like a secret.**

To restore: stop the gateway, move the old data directory aside, copy the backup into its place, and run
`python -m agentguard audit verify` before starting. Everything that happened after the backup is lost. An approval
that was open when the backup was made can be used again if you restore within its few minutes of life, so wait for
those minutes to pass before starting.

## Audit log

```sh
python -m agentguard audit verify                   # exit 0 if the chain is intact
python -m agentguard audit head                     # print the newest hash
python -m agentguard audit verify --expect <hash>   # that saved hash must still be in the log
```

Save the head somewhere the gateway's machine cannot write to, on a schedule. Without that copy, someone who
controls the whole data directory can rebuild a log that verifies.

## Upgrade

1. `python -m agentguard backup DIR`
2. Stop the gateway and install the new code, lock file and dashboard build.
3. Start it and check `python -m agentguard health` and `audit verify`.

The database has a schema version. A release that does not support it refuses to start and changes nothing; there is
one schema so far and no migration has been needed. To roll back, return to the old code and the backup.
Changes to `policies/default.yaml` do not affect an existing installation, whose policies are in the database.

## Before real use

- Put the gateway, and whatever holds the tool credentials, in a different process and account from the agent. An
  agent that can call the mail API directly does not need permission from anybody.
- Replace the internal domains, folders and resource labels, which are fictional, and write policy for your tools.
  Test it with Compare with past actions before activating it.
- Measure the detectors on your own traffic. The false-positive rates in the README are from small datasets.
- Give each person an account, use `approver` instead of `admin` for daily work, and set `AGENTGUARD_FOUR_EYES=true`.
  There is no single sign-on or second factor, so restrict who can reach the dashboard.
- Copy the audit head, and preferably the events, to another machine.
- Encrypt the disk. Actions are stored with detected values masked, but detection misses things.
- Decide on retention. Nothing is deleted automatically, and the database grows with every action.
- Run one instance per data directory. There is no clustering: when the gateway is down, agents using the SDKs or
  proxy cannot act.
- Have someone who did not write it review it.
