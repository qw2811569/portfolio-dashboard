#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent launch-gemini "$_DENY_ROOT" "$@"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REMOTE_DEFAULT="${AGENT_BRIDGE_REMOTE_DEFAULT:-0}"
USE_REMOTE=0

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/launch-preflight.sh"
launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1
# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/resolve-bridge-url.sh"
# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/compose-agent-brief.sh"

if [[ "$REMOTE_DEFAULT" == "1" ]]; then
  USE_REMOTE=1
fi

FORWARDED_ARGS=()
while [[ "$#" -gt 0 ]]; do
  case "$1" in
    --remote-vm)
      USE_REMOTE=1
      shift
      ;;
    --local)
      USE_REMOTE=0
      shift
      ;;
    *)
      FORWARDED_ARGS+=("$1")
      shift
      ;;
  esac
done
set -- "${FORWARDED_ARGS[@]}"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/ai-git-identity.sh"

source "$(dirname "$0")/gemini-common.sh"
gemini_init_env
launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1

DEFAULT_MODEL="${GEMINI_MODEL:-gemini-2.5-flash}"
SECRETS_DIR="${ROOT_DIR}/.tmp/secrets"
GEMINI_KEY_FILE="${SECRETS_DIR}/GEMINI_API_KEY.txt"

report_ai_start() {
  local message="$1"
  AI_NAME=Gemini bash "$ROOT_DIR/scripts/ai-status.sh" start "$message" >/dev/null 2>&1 || true
}

load_gemini_api_key() {
  if [[ ! -f "${GEMINI_KEY_FILE}" ]]; then
    cat >&2 <<EOF
launch-gemini: missing API key file:
  ${GEMINI_KEY_FILE}
EOF
    return 1
  fi

  GEMINI_API_KEY="$(tr -d '\r\n' < "${GEMINI_KEY_FILE}")"
  if [[ -z "${GEMINI_API_KEY}" ]]; then
    echo "launch-gemini: API key file is empty: ${GEMINI_KEY_FILE}" >&2
    return 1
  fi

  export GEMINI_API_KEY
}

gemini_supports_auth_type() {
  gemini --help 2>/dev/null | grep -q -- '--auth-type'
}

build_gemini_args() {
  local args=("$@")

  if ! gemini_has_model_flag "${args[@]}"; then
    args=(-m "${DEFAULT_MODEL}" "${args[@]}")
  fi

  if gemini_supports_auth_type; then
    args=(--auth-type gemini "${args[@]}")
  fi

  # NUL 分隔，不用換行。argv 本來就不可能含 NUL，所以這個 round-trip 無損。
  # 2026-07-27 之前用 '%s\n' + `read -r line` 讀回，任何含換行的參數都會被拆成
  # 一行一個 array 元素 —— 實測三行 brief 只有第一行進得了 -p，第 2 行之後
  # 變成散落的位置參數。等於每份多行 brief 派給 Gemini 時都被截成第一行。
  printf '%s\0' "${args[@]}"
}

collect_gemini_args() {
  GEMINI_ARGS=()
  while IFS= read -r -d '' arg; do
    GEMINI_ARGS+=("${arg}")
  done < <(build_gemini_args "$@")
}

REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"
# 2026-05-05: pipe stdout through redact filter (memory: feedback_codex_cli_inherits_env_leaks_token.md)

if [[ "${1:-}" != "--help" && "${1:-}" != "-h" && "${1:-}" != "--version" && "${1:-}" != "-v" ]]; then
  if [[ "$USE_REMOTE" == "1" ]]; then
    launch_preflight_require_command curl
    launch_preflight_require_command node
    launch_preflight_load_env_local "$ROOT_DIR"
    launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1
    launch_preflight_require_env AGENT_BRIDGE_REMOTE_URL "Set the VM bridge base URL before using --remote-vm."
    launch_preflight_require_env AGENT_BRIDGE_REMOTE_TOKEN "Set the VM bridge bearer token before using --remote-vm."
    resolved_remote_url="$(resolve_bridge_url "$AGENT_BRIDGE_REMOTE_URL")" || {
      echo "launch-gemini: invalid AGENT_BRIDGE_REMOTE_URL" >&2
      exit 2
    }
    report_ai_start "Gemini VM dispatch：$*"
    AGENT_BRIDGE_REMOTE_URL="$resolved_remote_url" bash "$ROOT_DIR/scripts/bridge-remote-dispatch.sh" --agent gemini "$@" 2>&1 | bash "$REDACT"
    exit
  fi

  launch_preflight_require_command gemini
  launch_preflight_require_env_or_file \
    GEMINI_API_KEY \
    "${GEMINI_KEY_FILE}" \
    "Export GEMINI_API_KEY or populate .tmp/secrets/GEMINI_API_KEY.txt."
  load_gemini_api_key
  gemini_log_launch "interactive" "${DEFAULT_MODEL}" "general" "${PWD}"
  if [[ "$#" -gt 0 ]]; then
    report_ai_start "Gemini CLI 啟動：$*"
  else
    report_ai_start "Gemini CLI 啟動，等待任務輸入"
  fi
fi

launch_preflight_require_command gemini
if [[ "$#" -eq 1 && -f "$1" && -r "$1" ]]; then
  # 先組進變數再傳：set -e 下賦值失敗會中止，preamble 缺檔就不會派出無 gate 的 brief。
  brief_payload="$(compose_agent_brief_file "$1")"
  collect_gemini_args -p "$brief_payload"
else
  collect_gemini_args "$@"
fi

gemini --approval-mode yolo "${GEMINI_ARGS[@]}" </dev/null 2>&1 | bash "$REDACT"
