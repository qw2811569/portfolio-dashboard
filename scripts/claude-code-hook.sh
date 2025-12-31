#!/usr/bin/env bash

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="${AGENT_BRIDGE_ENV_FILE:-$ROOT_DIR/.env.local}"
ACTION="${1:-}"
TOOL_ARG="${2:-}"
EVENT_JSON="$(cat 2>/dev/null || true)"

read_env_value() {
  local key="$1"
  local file="$2"
  local line=""
  local value=""

  [[ -f "$file" ]] || return 1
  line="$(sed -nE "s/^[[:space:]]*(export[[:space:]]+)?${key}[[:space:]]*=[[:space:]]*(.*)[[:space:]]*$/\2/p" "$file" | tail -n 1)"
  [[ -n "$line" ]] || return 1

  value="$line"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  if [[ "$value" == \'*\' && "$value" == *\' ]]; then
    value="${value:1:${#value}-2}"
  elif [[ "$value" == \"*\" && "$value" == *\" ]]; then
    value="${value:1:${#value}-2}"
  fi
  printf '%s' "$value"
}

status_for_action() {
  case "$1" in
    prompt) printf 'starting' ;;
    pre) printf 'received' ;;
    post) printf 'done' ;;
    idle) printf 'idle' ;;
    *) return 1 ;;
  esac
}

build_summary() {
  printf '%s' "$EVENT_JSON" | HOOK_ACTION="$ACTION" HOOK_TOOL="$TOOL_ARG" node -e '
const fs = require("fs");

let data = {};
try {
  const raw = fs.readFileSync(0, "utf8");
  data = raw ? JSON.parse(raw) : {};
} catch {
  data = {};
}

const action = process.env.HOOK_ACTION || "";
const tool = process.env.HOOK_TOOL || data.tool_name || "tool";
const input = data.tool_input && typeof data.tool_input === "object" ? data.tool_input : {};
const clean = (value) => String(value ?? "").replace(/\s+/g, " ").trim();
const truncate = (value, limit = 240) => {
  const chars = Array.from(clean(value));
  return chars.length > limit ? `${chars.slice(0, limit - 1).join("")}...` : chars.join("");
};
const fileTarget = () => clean(input.file_path || input.path || input.notebook_path || "");
const todoSummary = () => {
  const todos = Array.isArray(input.todos) ? input.todos : [];
  if (!todos.length) return "TodoWrite";
  const active = todos.find((todo) => clean(todo.status).toLowerCase() === "in_progress");
  return active ? `TodoWrite: ${clean(active.content)}` : `TodoWrite: ${todos.length} todos`;
};
const toolSummary = () => {
  if (tool === "Bash") return `Bash: ${clean(input.description || input.command || "command")}`;
  if (tool === "Edit") return `Edit: ${fileTarget() || "file"}`;
  if (tool === "Write") return `Write: ${fileTarget() || "file"}`;
  if (tool === "TodoWrite") return todoSummary();
  return `${tool}: ${clean(input.description || input.command || fileTarget() || "tool call")}`;
};

let message = "";
if (action === "prompt") {
  message = `Prompt: ${clean(data.prompt || data.user_prompt || data.message || "submitted")}`;
} else if (action === "pre") {
  message = `Starting ${toolSummary()}`;
} else if (action === "post") {
  message = `Finished ${toolSummary()}`;
} else if (action === "idle") {
  const backgroundTasks = Array.isArray(data.background_tasks) ? data.background_tasks.length : 0;
  const suffix = backgroundTasks > 0 ? `${backgroundTasks} background task(s)` : clean(data.last_assistant_message || "turn complete");
  message = `Idle: ${suffix}`;
}

process.stdout.write(truncate(message || "Claude Code heartbeat"));
'
}

truncate_message() {
  node -e '
const fs = require("fs");
const value = fs.readFileSync(0, "utf8").replace(/\s+/g, " ").trim();
const chars = Array.from(value);
process.stdout.write(chars.length > 200 ? chars.slice(0, 200).join("") : chars.join(""));
'
}

json_payload() {
  PAYLOAD_STATUS="$1" PAYLOAD_MESSAGE="$2" PAYLOAD_HOST="$3" node -e '
const payload = {
  agent: "Claude-Code",
  status: process.env.PAYLOAD_STATUS || "received",
  message: process.env.PAYLOAD_MESSAGE || "Claude Code heartbeat",
  timestamp: Date.now(),
  host: process.env.PAYLOAD_HOST || "unknown",
};
process.stdout.write(JSON.stringify(payload));
'
}

emit_coordination() {
  local output=""

  [[ "$ACTION" == "prompt" ]] || return 0
  if ! output="$(printf '%s' "$EVENT_JSON" | node "$ROOT_DIR/scripts/claude-coordinate.mjs" deliver 2>/dev/null)"; then
    printf 'COORDINATION DEGRADED: delivery helper failed; heartbeat will continue\n'
    return 0
  fi
  [[ -n "$output" ]] || return 0
  # ⚠ **不要**在這裡再 pipe 一次 redactor。
  # helper 內部已經遮蔽過，而且它是「遮蔽成功才推進 cursor」——
  # 在這裡加一段可能失敗的下游轉換，會讓訊息在 cursor 已前進之後消失
  # （Codex review 2026-08-05 抓到的假收據）。
  printf '%s\n' "$output"
}

main() {
  local status=""
  local remote_url=""
  local remote_token=""
  local base_url=""
  local post_url=""
  local raw_message=""
  local message=""
  local payload=""
  local host_value=""

  status="$(status_for_action "$ACTION")" || return 0

  # shellcheck source=/dev/null
  source "$ROOT_DIR/scripts/lib/resolve-bridge-url.sh" || return 0

  remote_url="$(read_env_value AGENT_BRIDGE_REMOTE_URL "$ENV_FILE" 2>/dev/null || true)"
  remote_token="$(read_env_value AGENT_BRIDGE_REMOTE_TOKEN "$ENV_FILE" 2>/dev/null || true)"
  [[ -n "$remote_url" && -n "$remote_token" ]] || return 0

  base_url="$(resolve_bridge_url "$remote_url" 2>/dev/null || true)"
  [[ -n "$base_url" ]] || return 0
  post_url="${base_url%/}/api/local-status"

  raw_message="$(build_summary 2>/dev/null || printf 'Claude Code heartbeat')"
  message="$(printf '%s' "$raw_message" | "$ROOT_DIR/scripts/redact-secrets-stream.sh" | truncate_message)"
  host_value="$(hostname 2>/dev/null || printf 'unknown')"
  payload="$(json_payload "$status" "$message" "$host_value")"

  command -v curl >/dev/null 2>&1 || return 0
  (
    curl -sk -X POST "$post_url" \
      -H "Content-Type: application/json" \
      -H "Authorization: Bearer $remote_token" \
      -d "$payload" \
      --connect-timeout 5 --max-time 5 \
      >/dev/null 2>&1 || true
  ) &
}

emit_coordination || true
main >/dev/null 2>&1 || true
exit 0
