# Agent Bridge Standalone

## HTTPS + Auth

Production should run behind Nginx with TLS termination and keep the Node server bound to loopback only.

### Runtime env

- `BRIDGE_HOST=127.0.0.1` — keeps the standalone server off the public interface
- `BRIDGE_PORT=9527`
- `WORKSPACE_ROOT=/home/chenkuichen/app`
- `BRIDGE_AUTH_TOKEN=<strong random token>` — prod write token, do not commit; inject via PM2 env only
- `BRIDGE_AUTH_TOKEN_PREVIEW=<strong random token>` — preview write token, distinct from prod
- `BRIDGE_INTERNAL_TOKEN=<strong random token>` — optional alias if you want `/internal/*` callers to use a distinct env name on the VM nginx layer (R32: was Vercel; Vercel hosting disconnected 2026-04-28); if unset, code falls back to `BRIDGE_AUTH_TOKEN`
- `BRIDGE_TELEMETRY_URL=http://34.80.207.76:3000/api/telemetry` — portfolio-dashboard telemetry read endpoint used by the dashboard snapshot. Override this only when agent-bridge and portfolio-dashboard run on the same host or behind a different internal route.

### Auth model

- Public read routes: `GET /`, `GET /api/health`, `GET /api/status`, `GET /api/project`
- Protected HTTP routes: all mutating routes including `POST /api/tasks`, `POST /api/tasks/sync`, `POST /api/local-status`, terminal send/create, and task action routes
- Protected WebSocket actions: connect is allowed for read-only live feed, but mutating WS messages require a valid prod or preview token

### Token tiers

- VM accepts both `BRIDGE_AUTH_TOKEN` and `BRIDGE_AUTH_TOKEN_PREVIEW`
- ~~Vercel keeps using the same env name~~ **2026-04-28 R32**: Vercel hosting disconnected per `docs/decisions/2026-04-25-vercel-full-decoupling.md`; pm2 ecosystem on each VM is now the single env source.
- Each VM's `prod` runtime gets the prod token; preview branches now run on dev VM with `BRIDGE_AUTH_TOKEN_PREVIEW`
- Current behavior is intentionally same-scope: both tokens can hit the same mutating routes until preview resources are isolated later
- Auth logs only record token class (`prod` or `preview`), never the secret value

### Auth limiter threat model (#907)

The PIN-login and bearer-failure limiters (`server/state.mjs`, 6th failure in 15 min locks 5 min, keyed by trusted `X-Real-IP` or socket IP) keep their state **in process memory**. Two consequences are accepted and two are refused:

- Accepted: **any** process restart clears every lockout — an operator `pm2 restart`, and equally a PM2 `autorestart: true` restart after a crash or OOM (`deploy/pm2-ecosystem.config.cjs`, `max_restarts: 5` / `min_uptime: 30s`). So a request that can crash the process also resets the counter; crash-inducing input is inside this limiter's threat model, not outside it. What bounds the damage is the front door, not the limiter: the bridge is loopback-only behind nginx, and the limiter slows guessing, it is not the credential check.
- Accepted: the limiter only trusts `X-Real-IP` from a loopback peer; the code default `BRIDGE_HOST=127.0.0.1` keeps that assumption true.
- Refused at startup, for the two topologies the process can observe: a Node cluster worker (`cluster.isWorker` — PM2 `exec_mode: 'cluster'`; refused as a mechanism, because a PM2 cluster _reload_ starts the replacement worker before it removes the old one, so even `instances: 1` briefly runs two limiters), and a PM2 fork instance that carries the default `NODE_APP_INSTANCE ≥ 1` (`instances > 1` in fork mode). Either would make the effective tolerance `6 × workers` with lockouts invisible across workers, so `server/process-topology.mjs` throws `BRIDGE_MULTI_WORKER_UNSUPPORTED` and the process exits non-zero instead of degrading silently.
- **Not** observable from inside the process — two different boundaries: (1) a PM2 app that renames the instance variable (`instance_var`) is pinned away by the tracked deploy contract: `tests/deploy/pm2-agent-bridge-topology.test.mjs` pins the `agent-bridge` entry of `deploy/pm2-ecosystem.config.cjs` to `exec_mode: 'fork'`, `instances: 1` and the default instance variable `instance_var: 'NODE_APP_INSTANCE'` (the one the guard reads); changing that shape must change the limiter first. (2) A second bridge started by another supervisor on another port is a **residual limitation**: this PR can neither observe it nor prevent it — a PM2 ecosystem file only governs its own app entries — so it stays documented, not guarded. Scaling the bridge beyond one process requires moving the limiter to a shared store.

HTTP callers should send:

```bash
Authorization: Bearer $BRIDGE_AUTH_TOKEN
```

`scripts/ai-status.sh` already supports this via `VM_STATUS_TOKEN`.

### Client telemetry bridge

The dashboard snapshot fetches recent portfolio-dashboard client errors from `BRIDGE_TELEMETRY_URL?action=recent` with `Authorization: Bearer $BRIDGE_AUTH_TOKEN`.

Current production topology is cross-VM: agent-bridge lives on the bigstock VM while portfolio-dashboard telemetry is on jcv-dev. The default URL therefore points at the jcv-dev portfolio-dashboard API over HTTP. This assumes both runtimes share the same bridge bearer token class; if that changes, set `BRIDGE_TELEMETRY_URL` and the bridge token env together in PM2.

### Nginx shape

- `listen 80` → redirect to HTTPS
- `listen 443 ssl http2`
- `proxy_pass http://127.0.0.1:9527`
- pass `Host`, `X-Forwarded-For`, `X-Forwarded-Proto`
- enable WebSocket upgrade for `/ws`

Because application auth now lives in `server.mjs`, Nginx only needs to handle TLS and proxying. This avoids duplicating bearer-token logic in two places.

## Mac ↔ VM Status Sync

The Dashboard now shows both **VM sessions** (child processes spawned on the VM) and **Mac local activity** (what LLMs are doing on your Mac via `ai-status.sh`).

### How it works

1. **Mac** — Every time `scripts/ai-status.sh` is called (start/progress/done), it POSTs to the VM's `/api/local-status` endpoint.
2. **VM** — Stores the latest status per agent in an in-memory Map. The `/api/status` GET endpoint merges VM sessions + Mac activity.
3. **Dashboard** — Fetches `/api/status` every 60s and renders a "💻 Mac 本地活動" section if there's recent activity (within 30 min).

### Setup (Mac)

1. Copy `.env.local.example` to `.env.local` in the project root:
   ```bash
   cp .env.local.example .env.local
   ```
2. Uncomment and set `VM_STATUS_URL` to your VM's address:
   ```
   VM_STATUS_URL=https://<your-domain>/api/local-status
   VM_STATUS_TOKEN=<same BRIDGE_AUTH_TOKEN on the VM>
   ```
3. The `ai-status.sh` script will automatically push status updates. If the VM is unreachable, it silently fails — local status writing is unaffected.

### Setup (VM)

Restart the server with the runtime env loaded in PM2, for example:

```bash
BRIDGE_HOST=127.0.0.1 \
BRIDGE_PORT=9527 \
WORKSPACE_ROOT=/home/chenkuichen/app \
BRIDGE_AUTH_TOKEN=... \
BRIDGE_AUTH_TOKEN_PREVIEW=... \
pm2 restart agent-bridge --update-env
```

### API Reference

| Method | Path                | Description                                                                  |
| ------ | ------------------- | ---------------------------------------------------------------------------- |
| GET    | `/api/health`       | Lightweight health check for HTTPS / reverse-proxy verification              |
| POST   | `/api/local-status` | Receive Mac status update. Body: `{agent, status, message, timestamp, host}` |
| GET    | `/api/status`       | Returns server status + `localActivity` array (entries within 30 min)        |

### Notes

- **In-memory only**: Status is lost on VM restart. This is intentional — old status is stale anyway.
- **30-minute TTL**: Entries older than 30 min are filtered out of `/api/status`.
- **Silent fail**: If `VM_STATUS_URL` is not set or the VM is down, `ai-status.sh` continues normally.
