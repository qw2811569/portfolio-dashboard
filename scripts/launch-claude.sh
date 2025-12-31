#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent launch-claude "$_DENY_ROOT" "$@"

if [[ -n "${MODEL_HANDOFF_WORKSPACE_ROOT:-}" ]]; then
  WORKSPACE_ROOT="$(cd "$MODEL_HANDOFF_WORKSPACE_ROOT" && pwd -P)"
else
  WORKSPACE_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
fi
RUNTIME_ROOT="$(cd "${MODEL_HANDOFF_RUNTIME_ROOT:-$WORKSPACE_ROOT}" && pwd -P)"
USE_REMOTE=0
USE_INTERACTIVE=0

# shellcheck disable=SC1091
source "$RUNTIME_ROOT/scripts/launch-preflight.sh"
launch_preflight_dispatch_disk "$RUNTIME_ROOT" "$WORKSPACE_ROOT" || exit 1
# shellcheck disable=SC1091
source "$RUNTIME_ROOT/scripts/lib/compose-agent-brief.sh"
# shellcheck disable=SC1091
source "$RUNTIME_ROOT/scripts/ai-git-identity.sh"
# shellcheck disable=SC1091
source "$RUNTIME_ROOT/scripts/lib/model-handoff-identity.sh"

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
    --interactive)
      USE_INTERACTIVE=1
      shift
      ;;
    *)
      FORWARDED_ARGS+=("$1")
      shift
      ;;
  esac
done
set -- ${FORWARDED_ARGS[@]+"${FORWARDED_ARGS[@]}"}

if [[ "$USE_REMOTE" == "1" ]]; then
  if [[ "$USE_INTERACTIVE" == "1" ]]; then
    echo 'launch-claude: --interactive requires --local' >&2
    exit 1
  fi
  if model_handoff_identity_requested; then
    echo 'launch-claude: identity handoff requires --local（VM 路徑沒有結構化身分輸出）' >&2
    exit 2
  fi
  exec bash "$WORKSPACE_ROOT/scripts/launch-claude-vm.sh" "$@"
fi

report_ai_start() {
  local message="$1"
  if model_handoff_identity_requested; then return 0; fi
  AI_NAME=Claude bash "$WORKSPACE_ROOT/scripts/ai-status.sh" start "$message" >/dev/null 2>&1 || true
}

NATIVE_CLAUDE_BIN="${HOME}/.local/bin/claude"
if [[ -x "${NATIVE_CLAUDE_BIN}" ]]; then
  PATH="$(dirname "${NATIVE_CLAUDE_BIN}"):${PATH}"
  export PATH
else
  NVM_DIR="${HOME}/.nvm"
  if [[ -s "${NVM_DIR}/nvm.sh" ]]; then
    # shellcheck disable=SC1090
    source "${NVM_DIR}/nvm.sh"
    if node_bin="$(nvm which current 2>/dev/null)" && [[ -n "${node_bin}" && -x "${node_bin}" ]]; then
      PATH="$(dirname "${node_bin}"):${PATH}"
      export PATH
    fi
  fi
fi

REDACT="$RUNTIME_ROOT/scripts/redact-secrets-stream.sh"
PERMISSION_MODE="${CLAUDE_LOCAL_PERMISSION_MODE:-bypassPermissions}"

launch_preflight_require_command claude

# model-handoff 身分 opt-in 的**唯一入口閘**：設了 MODEL_HANDOFF_IDENTITY_FD，就只剩「preflight 全過 →
# run_claude_identity」一條路。不支援的入口（--help／--version、--interactive；遠端在上面）在這裡就拒絕，
# 排在任何會啟動 provider 的分支之前——不靜默改走一般執行（Codex R14、R34：診斷參數曾先 exec provider）。
if model_handoff_identity_requested; then
  case "${1:-}" in
    --help|-h|--version|-v)
      echo "launch-claude: identity handoff 不支援 $1；拒絕啟動 provider" >&2
      exit 2
      ;;
  esac
  if [[ "$USE_INTERACTIVE" == "1" ]]; then
    echo 'launch-claude: identity handoff 不支援 --interactive；拒絕啟動 provider' >&2
    exit 2
  fi
  # 跟 launch-codex 一樣只收單一可讀的 brief 檔：inline 文字與 stdin 會讓「哪些參數是 brief」有歧義，
  # `--local brief.md --help` 曾被當成 inline brief、provider 照跑（Codex R36）
  if [[ "$#" -ne 1 || ! -f "$1" || ! -r "$1" ]]; then
    echo 'launch-claude: identity handoff 只支援單一可讀的 brief 檔；拒絕啟動 provider' >&2
    exit 2
  fi
  model_handoff_identity_preflight launch-claude CLAUDE_MODEL "$REDACT" || exit 2
fi

case "${1:-}" in
  --help|-h|--version|-v)
    exec claude "$1"
    ;;
esac

# Native CLI-only tools (such as Artifacts) can be absent in --print/SDK mode.
# Keep a real child PTY while still redacting everything before it reaches us.
if [[ "$USE_INTERACTIVE" == "1" ]]; then
  if [[ "$(uname -s)" != Darwin || ! -t 0 || "$#" -ne 1 || ! -f "$1" || ! -r "$1" ]]; then
    echo 'launch-claude: --interactive requires macOS, a TTY, one readable brief file' >&2
    exit 1
  fi
  interactive_brief="$(compose_agent_brief_file "$1")"
  interactive_args=(--ax-screen-reader --permission-mode "$PERMISSION_MODE")
  if [[ -n "${CLAUDE_MODEL:-}" ]]; then interactive_args+=(--model "$CLAUDE_MODEL"); fi
  report_ai_start "Claude 原生 CLI：brief 檔 $1"
  CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0 /usr/bin/script -q /dev/null claude "${interactive_args[@]}" "$interactive_brief" 2>&1 |
    bash "$REDACT"
  exit
fi

run_claude() {
  local model_args=()
  local output_args=()
  if [[ -n "${CLAUDE_MODEL:-}" ]]; then
    model_args=(--model "$CLAUDE_MODEL")
  fi
  case "${CLAUDE_LOCAL_OUTPUT_FORMAT:-text}" in
    text) ;;
    json) output_args=(--output-format json) ;;
    *) echo 'launch-claude: CLAUDE_LOCAL_OUTPUT_FORMAT must be text or json' >&2; return 2 ;;
  esac
  claude --print ${model_args[@]+"${model_args[@]}"} ${output_args[@]+"${output_args[@]}"} --permission-mode "$PERMISSION_MODE" --no-session-persistence 2>&1 |
    bash "$REDACT"
}

# model-handoff 身分 opt-in（S2a）。**單一啟動點**（Codex R22、R24：拒絕發生在 provider 啟動之後，兩次）：
# 會失敗的準備——preflight（上面）、暫存目錄、把 brief 組成檔——全部做完並確認成功，才啟動 provider；
# 啟動之後只剩 adapter 讀它的輸出。stream-json 才有逐則 assistant message 的 model，adapter 靠它把 model
# 綁到最後回答（json 格式只有 modelUsage 用量，綁不到）。
# $1 = 組 brief 的函式（compose_agent_brief_file／compose_agent_brief_text），其餘是它的參數
run_claude_identity() {
  local compose="$1"
  shift
  local temp_dir brief structured redacted stderr_file rc
  local provider_argv=(claude --print --model "$CLAUDE_MODEL" --safe-mode --permission-mode "$PERMISSION_MODE"
    --no-session-persistence --output-format stream-json --verbose)
  temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/claude-handoff.XXXXXX")"
  trap 'rm -rf "$temp_dir"' EXIT
  trap 'rm -rf "$temp_dir"; exit 143' HUP INT TERM
  brief="$temp_dir/brief.md"
  structured="$temp_dir/structured.jsonl"
  redacted="$temp_dir/structured.redacted.jsonl"
  stderr_file="$temp_dir/stderr.log"
  if "$compose" "$@" >"$brief" 3>&-; then
    :
  else
    rc=$?
    echo 'launch-claude: brief 組不起來；provider 沒有啟動' >&2
    # trap 讀的 temp_dir 是這個函式的 local：return 之後才觸發 EXIT trap 會在 set -u 下炸掉、蓋掉 rc
    rm -rf "$temp_dir"
    trap - EXIT HUP INT TERM
    return "$rc"
  fi
  model_handoff_identity_announce launch-claude "${provider_argv[@]}"
  if "${provider_argv[@]}" 3>&- <"$brief" >"$structured" 2>"$stderr_file"; then
    rc=0
  else
    rc=$?
  fi
  # adapter 與 runner 讀同一份 bytes：redact 成檔，stdout 印它、adapter 也讀它——讀紀錄的一方才能用同一個
  # adapter 重算出逐 byte 相同的 receipt（Codex R30：adapter 讀原始輸出時，redact 改到 observation 就對不上）
  "$BASH" "$REDACT" <"$structured" >"$redacted" 3>&-
  cat "$redacted"
  "$BASH" "$REDACT" <"$stderr_file" >&2 3>&-
  if [[ "$rc" -eq 0 ]]; then
    model_handoff_identity_emit launch-claude anthropic "$redacted"
  fi
  rm -rf "$temp_dir"
  trap - EXIT HUP INT TERM
  return "$rc"
}

# brief 交給 provider：身分 opt-in 走單一啟動點，一般路徑照舊用 pipe（pipefail 保留組裝的失敗）
send_brief() {
  if model_handoff_identity_requested; then
    run_claude_identity "$@"
    return
  fi
  "$@" | run_claude
}

if [[ "$#" -eq 1 && -f "$1" && -r "$1" ]]; then
  report_ai_start "Claude CLI 啟動：brief 檔 $1"
  send_brief compose_agent_brief_file "$1"
  exit
fi

if [[ "$#" -gt 0 ]]; then
  report_ai_start "Claude CLI 啟動：inline brief"
  send_brief compose_agent_brief_text "$*"
  exit
fi

if [[ ! -t 0 ]]; then
  body="$(cat)"
  if [[ -z "${body//[$'\t\r\n ']}" ]]; then
    echo "launch-claude: brief is empty" >&2
    exit 1
  fi
  report_ai_start "Claude CLI 啟動：stdin brief"
  send_brief compose_agent_brief_text "$body"
  exit
fi

cat >&2 <<'EOF'
Usage:
  bash scripts/launch-claude.sh --local path/to/brief.md
  bash scripts/launch-claude.sh --local --interactive path/to/brief.md  # macOS TTY; native CLI tools
  bash scripts/launch-claude.sh --remote-vm path/to/brief.md
  bash scripts/launch-claude.sh --local "brief text"
  cat path/to/brief.md | bash scripts/launch-claude.sh --local
EOF
exit 1
