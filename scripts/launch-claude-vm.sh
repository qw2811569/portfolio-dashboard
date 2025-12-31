#!/usr/bin/env bash
set -euo pipefail

# #1361: reject deny intent before any external side effect.
_DENY_ROOT="$(cd "$(/usr/bin/dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
source "$_DENY_ROOT/scripts/lib/launcher-deny-intent.sh"
launcher_deny_intent launch-claude-vm "$_DENY_ROOT" "$@"

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Redaction parity (comms charter C-4 · 2026-06-25): scrub Bearer / sk-ant / ghp_ /
# vercel_blob / *_TOKEN secrets from the REMOTE VM stdout before it reaches the local
# log/context — same guard launch-codex.sh / launch-qwen.sh already apply to their CLI
# stdout. Without this, a token echoed by the remote `claude --print` run (or an env dump
# in an error) would land unredacted in this side's logs.
REDACT="$ROOT_DIR/scripts/redact-secrets-stream.sh"
SSH_KEY="${GCE_SSH_KEY:-$HOME/.ssh/google_compute_engine}"
# Default points to jcv-dev (your dev VM · 34.80.207.76 · 2026-04-28).
# Override with VM_HOST=chenkuichen@35.236.155.62 to launch on bigstock (partner dev VM).
VM_HOST="${VM_HOST:-chenkuichen@34.80.207.76}"
CLAUDE_VM_AUTH_MODE="${CLAUDE_VM_AUTH_MODE:-auto}"
CLAUDE_VM_PERMISSION_MODE="${CLAUDE_VM_PERMISSION_MODE:-bypassPermissions}"
# Remote cwd for `claude --print`. Without this the run starts in the SSH login
# cwd, so the repo's rule file / memory never load into context (claude-md slim
# R6 prerequisite; PM2-canonical path per docs runbook).
CLAUDE_VM_REPO_DIR="${CLAUDE_VM_REPO_DIR:-/home/chenkuichen/app/portfolio-dashboard}"

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/launch-preflight.sh"
launch_preflight_dispatch_disk "$ROOT_DIR" || exit 1

# shellcheck disable=SC1091
source "$ROOT_DIR/scripts/ai-git-identity.sh"

show_help() {
  cat <<'EOF'
Usage:
  bash scripts/launch-claude-vm.sh "brief text"
  bash scripts/launch-claude-vm.sh path/to/brief.md
  cat path/to/brief.md | bash scripts/launch-claude-vm.sh

Environment:
  GCE_SSH_KEY           SSH private key path
  VM_HOST               SSH target, default chenkuichen@34.80.207.76 (jcv-dev · your dev VM)
                        Override e.g. chenkuichen@35.236.155.62 (bigstock · partner dev VM)
  CLAUDE_VM_AUTH_MODE   auto | claude-auth | api-key (default: auto)
  CLAUDE_VM_PERMISSION_MODE  Claude permission mode (default: bypassPermissions)
  CLAUDE_VM_REPO_DIR    Remote cwd for the claude run (default: /home/chenkuichen/app/portfolio-dashboard)
EOF
}

# --help／-h 在這裡就處理完，不進 preflight、不讀 brief。以前放在 read_brief 裡，而 read_brief 是在
# `BRIEF_TEXT="$(read_brief "$@")"` 的子 shell 裡跑——那個 exit 0 只結束子 shell，說明文字被當成 brief，
# 照樣用 bypassPermissions SSH 到 VM 派工（`launch-claude.sh --remote-vm --help` 也會轉到這裡）。
# 任何位置的獨立參數都算：`brief.md --help`、`launch-claude.sh --remote-vm brief.md -h` 也是要看說明，
# 不是要把「brief.md --help」整串派出去。只比對整個參數——一句文字裡提到 --help 的 brief 照常派工。
for arg in "$@"; do
  case "$arg" in
    --help | -h)
      show_help
      exit 0
      ;;
  esac
done

report_ai_start() {
  local message="$1"
  AI_NAME=Claude bash "$ROOT_DIR/scripts/ai-status.sh" start "$message" >/dev/null 2>&1 || true
}

# 跑在 $( ) 子 shell 裡：這裡的 exit 只結束子 shell。沒有輸入時的 exit 1 靠呼叫端 set -e 擋下
# （賦值的狀態就是子 shell 的狀態）；--help 已在上面處理，不能放回這裡。
read_brief() {
  if [[ "$#" -gt 0 ]]; then
    if [[ "$#" -eq 1 && -f "$1" && -r "$1" ]]; then
      cat "$1"
      return 0
    fi
    printf '%s' "$*"
    return 0
  fi

  if [[ ! -t 0 ]]; then
    cat
    return 0
  fi

  show_help >&2
  exit 1
}

launch_preflight_require_command ssh
launch_preflight_require_file "$SSH_KEY" "Set GCE_SSH_KEY to the VM SSH private key path."

BRIEF_TEXT="$(read_brief "$@")"
if [[ -z "${BRIEF_TEXT//[$'\t\r\n ']}" ]]; then
  echo "launch-claude-vm: brief is empty" >&2
  exit 1
fi
BRIEF_B64="$(printf '%s' "$BRIEF_TEXT" | base64 | tr -d '\n')"
REPO_DIR_B64="$(printf '%s' "$CLAUDE_VM_REPO_DIR" | base64 | tr -d '\n')"

report_ai_start "Claude VM dispatch：${BRIEF_TEXT:0:80}"

ssh \
  -i "$SSH_KEY" \
  "$VM_HOST" \
  bash -s -- "$CLAUDE_VM_AUTH_MODE" "$CLAUDE_VM_PERMISSION_MODE" "$BRIEF_B64" "$REPO_DIR_B64" <<'EOF' 2>&1 | bash "$REDACT"
set -euo pipefail

auth_mode="${1:-auto}"
permission_mode="${2:-bypassPermissions}"
brief_b64="${3:-}"
repo_dir_b64="${4:-}"

# repo path 走 Base64（同 brief）：ssh remote exec 是 command string，local argv
# quoting 不會存活到 remote shell — 空白/metacharacter path 會被切爛或先被展開。
if [[ -n "$repo_dir_b64" ]]; then
  repo_dir="$(printf '%s' "$repo_dir_b64" | base64 -d)"
  case "$repo_dir" in
    /*) ;;
    *)
      echo "launch-claude-vm: CLAUDE_VM_REPO_DIR must be an absolute path, got: $repo_dir" >&2
      exit 1
      ;;
  esac
  # `cd --`：擋 option-like path（如 -P 會被 cd 當 flag 吃掉、切去 HOME 還回 0）
  if ! cd -- "$repo_dir"; then
    echo "launch-claude-vm: repo dir missing on VM: $repo_dir" >&2
    exit 1
  fi
fi

load_env_file() {
  local env_file="$1"
  if [[ -f "$env_file" ]]; then
    set -a
    # shellcheck disable=SC1090
    source "$env_file"
    set +a
  fi
}

has_claude_auth() {
  env -u ANTHROPIC_API_KEY claude auth status 2>/dev/null | grep -q '"loggedIn":[[:space:]]*true'
}

run_claude() {
  local auth_kind="$1"
  if [[ "$auth_kind" == "claude-auth" ]]; then
    printf '%s' "$brief_b64" | base64 -d | env -u ANTHROPIC_API_KEY claude --print --permission-mode "$permission_mode"
    return
  fi
  printf '%s' "$brief_b64" | base64 -d | claude --print --permission-mode "$permission_mode"
}

case "$auth_mode" in
  claude-auth)
    run_claude claude-auth
    ;;
  api-key)
    if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
      load_env_file "$HOME/.env"
    fi
    if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
      load_env_file "$HOME/.agent-bridge-runtime.env"
    fi
    if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
      echo "launch-claude-vm: ANTHROPIC_API_KEY missing on VM" >&2
      exit 1
    fi
    run_claude api-key
    ;;
  auto)
    if has_claude_auth; then
      run_claude claude-auth
      exit 0
    fi
    if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
      load_env_file "$HOME/.env"
    fi
    if [[ -z "${ANTHROPIC_API_KEY:-}" ]]; then
      load_env_file "$HOME/.agent-bridge-runtime.env"
    fi
    if [[ -n "${ANTHROPIC_API_KEY:-}" ]]; then
      run_claude api-key
      exit 0
    fi
    echo "launch-claude-vm: no usable Claude auth on VM" >&2
    exit 1
    ;;
  *)
    echo "launch-claude-vm: unsupported CLAUDE_VM_AUTH_MODE=$auth_mode" >&2
    exit 1
    ;;
esac
EOF
