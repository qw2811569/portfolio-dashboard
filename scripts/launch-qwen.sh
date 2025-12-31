#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent launch-qwen "$_DENY_ROOT" "$@"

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
# bash 3.2（macOS 內建）在 set -u 下展開空陣列會 unbound variable，
# 所以「不帶任何 arg、改用 stdin 餵 brief」這條路本來直接掛掉。
set -- ${FORWARDED_ARGS[@]+"${FORWARDED_ARGS[@]}"}

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/ai-git-identity.sh"

report_ai_start() {
  local message="$1"
  AI_NAME=Qwen bash "$ROOT_DIR/scripts/ai-status.sh" start "$message" >/dev/null 2>&1 || true
}

NVM_DIR="${HOME}/.nvm"
if [[ -s "${NVM_DIR}/nvm.sh" ]]; then
  # shellcheck disable=SC1090
  source "${NVM_DIR}/nvm.sh"
  if node_bin="$(nvm which current 2>/dev/null)" && [[ -n "${node_bin}" && -x "${node_bin}" ]]; then
    PATH="$(dirname "${node_bin}"):${PATH}"
    export PATH
  fi
fi

ensure_ollama_ready() {
  if ! command -v ollama >/dev/null 2>&1; then
    cat >&2 <<'EOF'
launch-qwen: ollama not found in PATH.
Install it manually first:
  brew install ollama
EOF
    return 1
  fi

  export OLLAMA_DUMMY_KEY="${OLLAMA_DUMMY_KEY:-ollama}"

  if curl -fsS http://localhost:11434/api/tags >/dev/null 2>&1; then
    return 0
  fi

  ollama serve >/tmp/ollama-serve.log 2>&1 &
  local ollama_pid=$!

  for _ in {1..20}; do
    if curl -fsS http://localhost:11434/api/tags >/dev/null 2>&1; then
      disown "${ollama_pid}" 2>/dev/null || true
      return 0
    fi
    sleep 1
  done

  cat >&2 <<'EOF'
launch-qwen: ollama serve did not become ready on localhost:11434.
Check /tmp/ollama-serve.log for details.
EOF
  return 1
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
      echo "launch-qwen: invalid AGENT_BRIDGE_REMOTE_URL" >&2
      exit 2
    }
    report_ai_start "Qwen VM dispatch：$*"
    AGENT_BRIDGE_REMOTE_URL="$resolved_remote_url" bash "$ROOT_DIR/scripts/bridge-remote-dispatch.sh" --agent qwen "$@" 2>&1 | bash "$REDACT"
    exit
  fi

  launch_preflight_require_command qwen

  # CI mode 走雲端 provider（settings.json），不需要 Ollama
  # 若要使用本地 Ollama，加 --use-ollama 參數
  USE_OLLAMA=0
  for arg in "$@"; do
    if [[ "$arg" == "--use-ollama" ]]; then
      USE_OLLAMA=1
      break
    fi
  done

  if [[ "$USE_OLLAMA" -eq 1 ]]; then
    ensure_ollama_ready
  fi

  if [[ "$#" -eq 1 && -f "$1" && -r "$1" ]]; then
    report_ai_start "Qwen CLI 啟動：brief 檔 $1"
    # 先組進變數再傳：set -e 下賦值失敗會中止，preamble 缺檔就不會派出無 gate 的 brief。
    brief_payload="$(compose_agent_brief_file "$1")"
    qwen -m "${QWEN_MODEL:-qwen3.8-max}" -y --channel CI -p "$brief_payload" </dev/null 2>&1 | bash "$REDACT"
    exit
  fi

  if [[ "$#" -gt 0 ]]; then
    report_ai_start "Qwen CLI 啟動：$*"
  else
    report_ai_start "Qwen CLI 啟動（無參數 stdin 僅供 guard 掃描，不送入 provider）"
  fi
fi

# 模型選擇（2026-08-06）：預設走 Token Plan 現行的 qwen3.8-max。
# 理由：launch-qwen 的用途幾乎都是敵意 QA／規範對抗審，中階模型審不出深層矛盾。
# 2026-08-06 實測 Token Plan API /models 有 22 個；qwen3.8-max 存在，qwen3.8-max-preview 已不在清單。
# 覆寫：QWEN_MODEL=qwen3.6-flash bash scripts/launch-qwen.sh ...（便宜跑量時用）
QWEN_MODEL="${QWEN_MODEL:-qwen3.8-max}"
QWEN_MODEL_ARGS=(-m "$QWEN_MODEL")

launch_preflight_require_command qwen
# Qwen 已停用；此休眠入口與 Gemini 一致，所有 provider 呼叫都隔開 stdin。
# 無參數 stdin 只由前置 guard 掃描，不交給 provider，亦不支援 stdin 互動。
qwen "${QWEN_MODEL_ARGS[@]}" -y --channel CI "$@" </dev/null 2>&1 | bash "$REDACT"
