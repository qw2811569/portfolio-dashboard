#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent codex "$_DENY_ROOT" "$@"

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
# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/lib/model-handoff-identity.sh"

# ── session 檔預設不落地 ────────────────────────────────────────────────
#
# 2026-08-26：`~/.codex/sessions` 長到 4.2G / 560 個檔案，磁碟五度爆滿到連 Bash
# 都建不了自己的 output 檔。單輪 review 實測吃 ~470MB——那些 jsonl 是 Codex 讀過的
# **完整檔案內容**，而交付只有 `CODEX_LAST_MESSAGE` 指定的那幾 KB。
#
# `codex exec --ephemeral`（"Run without persisting session files to disk"）
# 本來就存在，identity-adapter 那條路徑也已經在用；**一般執行路徑漏了**，
# 於是每一輪派工都寫一份完整 transcript 到磁碟。這是 Codex 自己在清理任務裡
# 指出來的（他清掉 432 個舊 session、釋放 2.62G 之後回報的建議）。
#
# 代價：結束後不能 `codex exec resume` / `fork`。真的需要跨程序續跑、
# 或 raw trace 本身是正式證據時，用 `CODEX_KEEP_SESSION=1` opt-in。
# macOS 內建 /bin/bash 是 3.2.57，`set -u` 下展開空陣列會 `unbound variable`
# 直接把腳本炸掉。`${arr[@]+"${arr[@]}"}` 在空陣列展開成 0 個 word、
# 有值時逐一保留引號（實測 argc=0 / 1 / 2）。bash 5 不會報這個錯，
# 所以 CI（Linux）驗不到——只有使用者的 Mac 會炸。
CODEX_EPHEMERAL_ARGS=()
if [[ "${CODEX_KEEP_SESSION:-0}" != "1" ]]; then
  CODEX_EPHEMERAL_ARGS=(--ephemeral)
fi

# ── 派工固定模型與推理強度 ──────────────────────────────────────────────
#
# 2026-10-02：重開機後 `~/.codex/config.toml` 的 model_reasoning_effort 變成 low，
# 而前面幾十輪審查都是 high——派工的審查深度靜默跟著互動 app 的設定走。
# 用戶裁示：派工一律 gpt-6.1-sol＋high。用 -m／-c 只覆寫這一次執行，
# 不改 config.toml（用戶自己開的 Codex app 照它自己的設定）。
# 個別派工要換：CODEX_DISPATCH_MODEL=… CODEX_DISPATCH_REASONING_EFFORT=…（空值＝預設）。
# effort 是一般派工與 model-handoff opt-in 共用的同一份（S2a R55）：opt-in 的 model 由身分 pin（CODEX_MODEL）指定、
# 不疊第二個 -m，但推理強度照樣是這裡的預設 high／空值 high／個別覆寫。
CODEX_DISPATCH_EFFORT_ARGS=(-c "model_reasoning_effort=\"${CODEX_DISPATCH_REASONING_EFFORT:-high}\"")
CODEX_DISPATCH_ARGS=(-m "${CODEX_DISPATCH_MODEL:-gpt-6.1-sol}" "${CODEX_DISPATCH_EFFORT_ARGS[@]}")

# ── Codex Cloud：`--cloud` 必須是第一個參數，早期分流 ──────────────────────
#
# 2026-10-16：四個 repo 的 Legacy 雲端環境建好後，`codex cloud exec --env <ENV_ID>` 實測可送出、
# status／diff 可取回（A2）。雲端任務在雲端跑，本機只送 prompt、收 task id，所以在
# ai-git-identity／nvm／.env.local／Bridge 之前就交給 helper：不碰本機 git 身分、不讀 dotenv、
# 不啟動本機模型。與 --local／--remote-vm／identity opt-in 衝突一律拒絕，不靜默改走別的模式。
# 實作與規則：scripts/lib/codex-cloud-dispatch.sh
if [[ "${1:-}" == "--cloud" ]]; then
  shift
  for arg in "$@"; do
    case "$arg" in
      --local|--remote-vm)
        echo "launch-codex: --cloud 不能和 $arg 一起用；拒絕啟動" >&2
        exit 2
        ;;
    esac
  done
  if model_handoff_identity_requested; then
    echo 'launch-codex: identity handoff 不支援 --cloud；拒絕啟動' >&2
    exit 2
  fi
  exec "$BASH" "$ROOT_DIR/scripts/lib/codex-cloud-dispatch.sh" "$@"
fi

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
    --cloud)
      echo 'launch-codex: --cloud 必須是第一個參數；拒絕啟動' >&2
      exit 2
      ;;
    *)
      FORWARDED_ARGS+=("$1")
      shift
      ;;
  esac
done
set -- ${FORWARDED_ARGS[@]+"${FORWARDED_ARGS[@]}"}

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/ai-git-identity.sh"

report_ai_start() {
  local message="$1"
  if model_handoff_identity_requested; then return 0; fi
  AI_NAME=Codex bash "$ROOT_DIR/scripts/ai-status.sh" start "$message" >/dev/null 2>&1 || true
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

REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"
# 2026-05-05: pipe stdout through redact filter to prevent CLI from leaking
# inherited env tokens (Bearer / sk-ant / vercel_blob / etc) into logs.
# pipefail (set at top) preserves CLI exit code through the pipe.
# Memory: feedback_codex_cli_inherits_env_leaks_token.md

# model-handoff 身分 opt-in：--help／--version 也不例外。下面那個 if 讓診斷參數直接走一般 `codex exec`，
# 所以在它之前拒絕——任何 provider 都還沒啟動（Codex R34）。其他 opt-in 檢查在下面的 opt-in 區塊。
if model_handoff_identity_requested; then
  case "${1:-}" in
    --help|-h|--version|-v)
      echo "launch-codex: identity handoff 不支援 $1；拒絕啟動 provider" >&2
      exit 2
      ;;
  esac
fi

if [[ "${1:-}" != "--help" && "${1:-}" != "-h" && "${1:-}" != "--version" && "${1:-}" != "-v" ]]; then
  if [[ "$USE_REMOTE" == "1" ]]; then
    if model_handoff_identity_requested; then
      echo 'launch-codex: identity handoff requires --local（VM 路徑沒有結構化身分輸出）' >&2
      exit 2
    fi
    launch_preflight_require_command curl
    launch_preflight_require_command node
    launch_preflight_load_env_local "$ROOT_DIR"
    launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1
    launch_preflight_require_env AGENT_BRIDGE_REMOTE_URL "Set the VM bridge base URL before using --remote-vm."
    launch_preflight_require_env AGENT_BRIDGE_REMOTE_TOKEN "Set the VM bridge bearer token before using --remote-vm."
    resolved_remote_url="$(resolve_bridge_url "$AGENT_BRIDGE_REMOTE_URL")" || {
      echo "launch-codex: invalid AGENT_BRIDGE_REMOTE_URL" >&2
      exit 2
    }
    report_ai_start "Codex VM dispatch：$*"
    AGENT_BRIDGE_REMOTE_URL="$resolved_remote_url" bash "$ROOT_DIR/scripts/bridge-remote-dispatch.sh" --agent codex "$@" 2>&1 | bash "$REDACT"
    exit
  fi

  launch_preflight_require_command codex

  # model-handoff 身分 opt-in（S2a）：設定不完整就在啟動 provider 之前拒絕，不靜默改走一般執行。
  # 只支援 brief 檔；session 一律不落地（CODEX_KEEP_SESSION 在這條路徑不生效）。
  # **單一啟動點**（Codex R22、R24）：preflight、暫存目錄、把 brief 組成檔全部成功，才啟動 provider。
  if model_handoff_identity_requested; then
    if [[ "$#" -ne 1 || ! -f "$1" || ! -r "$1" ]]; then
      echo 'launch-codex: identity handoff 只支援單一可讀的 brief 檔；拒絕啟動 provider' >&2
      exit 2
    fi
    model_handoff_identity_preflight launch-codex CODEX_MODEL "$REDACT" || exit 2
    for root_var in MODEL_HANDOFF_EXECUTION_ROOT MODEL_HANDOFF_WORKSPACE_ROOT; do
      if [[ ! -d "${!root_var:-}" ]]; then
        echo "launch-codex: identity handoff 需要 ${root_var} 指向存在的目錄；拒絕啟動 provider" >&2
        exit 2
      fi
    done
    provider_argv=(codex exec --model "$CODEX_MODEL" "${CODEX_DISPATCH_EFFORT_ARGS[@]}" --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check
      --ephemeral --ignore-user-config --ignore-rules
      -C "$MODEL_HANDOFF_EXECUTION_ROOT" --add-dir "$MODEL_HANDOFF_WORKSPACE_ROOT" --json)
    if [[ -n "${CODEX_LAST_MESSAGE:-}" ]]; then provider_argv+=(-o "$CODEX_LAST_MESSAGE"); fi
    provider_argv+=(-)
    temp_dir="$(mktemp -d "${TMPDIR:-/tmp}/codex-handoff.XXXXXX")"
    trap 'rm -rf "$temp_dir"' EXIT
    trap 'rm -rf "$temp_dir"; exit 143' HUP INT TERM
    brief="$temp_dir/brief.md"
    structured="$temp_dir/structured.jsonl"
    redacted="$temp_dir/structured.redacted.jsonl"
    stderr_file="$temp_dir/stderr.log"
    if compose_agent_brief_file "$1" >"$brief" 3>&-; then
      :
    else
      rc=$?
      echo 'launch-codex: brief 組不起來；provider 沒有啟動' >&2
      exit "$rc"
    fi
    model_handoff_identity_announce launch-codex "${provider_argv[@]}"
    if "${provider_argv[@]}" 3>&- <"$brief" >"$structured" 2>"$stderr_file"; then
      rc=0
    else
      rc=$?
    fi
    # adapter 與 runner 讀同一份 bytes（見 launch-claude.sh 同一段；Codex R30）
    "$BASH" "$REDACT" <"$structured" >"$redacted" 3>&-
    cat "$redacted"
    "$BASH" "$REDACT" <"$stderr_file" >&2 3>&-
    if [[ "$rc" -eq 0 ]]; then
      model_handoff_identity_emit launch-codex openai "$redacted"
    fi
    rm -rf "$temp_dir"
    trap - EXIT HUP INT TERM
    exit "$rc"
  fi

  if [[ "$#" -eq 1 && -f "$1" && -r "$1" ]]; then
    report_ai_start "Codex CLI 啟動：brief 檔 $1"
    # compose_agent_brief_file 把資料誠實 preamble 黏在 brief 前面；preamble 缺檔
    # 會 return 3，pipefail 讓整條失敗（fail-closed，不靜默派出沒 gate 的 brief）。
    #
    # CODEX_LAST_MESSAGE=<file>：把「最終回覆」另外寫一份。
    # stdout 收的是整段 transcript（探索、rg、被讀的檔案內容全在裡面），交付段落在最尾巴。
    # 任務一長就兩種死法：撞上游輸出上限被截掉、或看太早以為它卡死。
    # 2026-08-02 實測：transcript 3109 行 → 231 行，交付 72 行乾淨落檔。
    compose_agent_brief_file "$1" |
      codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check "${CODEX_DISPATCH_ARGS[@]}" ${CODEX_EPHEMERAL_ARGS[@]+"${CODEX_EPHEMERAL_ARGS[@]}"} \
        ${CODEX_LAST_MESSAGE:+-o "$CODEX_LAST_MESSAGE"} - 2>&1 | bash "$REDACT"
    exit
  fi

  if [[ "$#" -gt 0 ]]; then
    report_ai_start "Codex CLI 啟動：$*"
  else
    report_ai_start "Codex CLI 啟動，等待任務輸入"
  fi
fi

launch_preflight_require_command codex
codex exec --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check "${CODEX_DISPATCH_ARGS[@]}" ${CODEX_EPHEMERAL_ARGS[@]+"${CODEX_EPHEMERAL_ARGS[@]}"} ${CODEX_LAST_MESSAGE:+-o "$CODEX_LAST_MESSAGE"} "$@" 2>&1 | bash "$REDACT"
