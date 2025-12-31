#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent bridge-remote-dispatch "$_DENY_ROOT" "$@"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/resolve-bridge-url.sh"
# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/launch-preflight.sh"
launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/compose-agent-brief.sh"

agent=""
brief=""
task_id=""
callback=""
wait_mode=1

usage() {
  cat <<'EOF'
Usage:
  bash scripts/bridge-remote-dispatch.sh --agent codex|qwen|gemini [--task-id TASK_ID] [--callback URL] [--wait|--no-wait] <brief-or-file>

Env:
  AGENT_BRIDGE_REMOTE_URL      VM Agent Bridge base URL
  AGENT_BRIDGE_REMOTE_TOKEN    Bearer token for /api/workers/dispatch
  AGENT_BRIDGE_REMOTE_TIMEOUT_SEC  Poll timeout in seconds (default 1800)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --agent)
      agent="${2:-}"
      shift 2
      ;;
    --task-id)
      task_id="${2:-}"
      shift 2
      ;;
    --callback)
      callback="${2:-}"
      shift 2
      ;;
    --wait)
      wait_mode=1
      shift
      ;;
    --no-wait)
      wait_mode=0
      shift
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      if [[ -z "$brief" && -f "$1" && -r "$1" ]]; then
        brief="$(cat "$1")"
      elif [[ -z "$brief" ]]; then
        brief="$1"
      else
        brief="${brief} $1"
      fi
      shift
      ;;
  esac
done

if [[ -z "$agent" || -z "${brief// }" ]]; then
  usage >&2
  exit 2
fi

# 資料誠實 preamble 注入：在這裡做涵蓋 brief 檔與 inline 字串兩種來源。
# preamble 缺檔 → return 3 → set -e 中止，不會把沒 gate 的 brief POST 給 VM。
brief="$(compose_agent_brief_text "$brief")"

remote_url="${AGENT_BRIDGE_REMOTE_URL:-}"
remote_token="${AGENT_BRIDGE_REMOTE_TOKEN:-}"
timeout_sec="${AGENT_BRIDGE_REMOTE_TIMEOUT_SEC:-1800}"

if [[ -z "$remote_url" || -z "$remote_token" ]]; then
  echo "remote-vm requires AGENT_BRIDGE_REMOTE_URL and AGENT_BRIDGE_REMOTE_TOKEN" >&2
  exit 2
fi

if ! remote_url="$(resolve_bridge_url "$remote_url")"; then
  echo "remote-vm has invalid AGENT_BRIDGE_REMOTE_URL" >&2
  exit 2
fi

if [[ -z "$task_id" ]]; then
  task_id="${agent}-$(date +%Y%m%d-%H%M%S)"
fi

payload="$(node -e "console.log(JSON.stringify({agent:process.argv[1], brief:process.argv[2], taskId:process.argv[3], callback:process.argv[4]}))" -- "$agent" "$brief" "$task_id" "$callback")"

dispatch_json="$(curl -fsS \
  -H "Authorization: Bearer ${remote_token}" \
  -H "Content-Type: application/json" \
  -X POST "${remote_url}/api/workers/dispatch" \
  -d "$payload")"

if [[ "$wait_mode" -eq 0 ]]; then
  echo "$dispatch_json"
  exit 0
fi

deadline=$(( $(date +%s) + timeout_sec ))
status_url="${remote_url}/api/workers/dispatch/${task_id}"

while true; do
  current_json="$(curl -fsS -H "Authorization: Bearer ${remote_token}" "$status_url")"
  # `done` only says the worker stopped, not that it succeeded. The dispatcher's
  # failure terminal state is `done:true, status:'failed', exitCode:<non-zero>`, so
  # reading `done` alone reported a failed agent run as a successful dispatch —
  # `spawn codex ENOENT` came back with shell exit 0. Anything reading the exit code
  # (a caller, CI, a supervisor) saw success. Carry the worker's verdict out instead.
  read -r done_state worker_exit <<<"$(node -e "
const data = JSON.parse(process.argv[1])
const done = Boolean(data.done)
const failed = data.status === 'failed' || data.verdict === 'failed'
const raw = Number(data.exitCode)
// A failed worker that reports exitCode 0 (or none) still must not exit 0 here.
const code = failed ? (Number.isFinite(raw) && raw !== 0 ? raw : 1) : (Number.isFinite(raw) ? raw : 0)
process.stdout.write(String(done) + ' ' + String(code))
" -- "$current_json")"
  if [[ "$done_state" == "true" ]]; then
    echo "$current_json"
    if [[ "$worker_exit" != "0" ]]; then
      echo "remote-vm dispatch finished with a failed worker (exit ${worker_exit})" >&2
    fi
    exit "$worker_exit"
  fi
  if [[ "$(date +%s)" -ge "$deadline" ]]; then
    echo "$current_json"
    echo "remote-vm dispatch timed out while waiting for completion" >&2
    exit 124
  fi
  sleep 2
done
