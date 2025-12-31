#!/usr/bin/env bash
# Codex Cloud 派工入口（`launch-codex.sh --cloud …` 的實作；不要直接呼叫）。
#
#   launch-codex.sh --cloud exec --env ENV_ID --branch BRANCH [--attempts N] BRIEF.md
#   launch-codex.sh --cloud status TASK_ID
#   launch-codex.sh --cloud diff TASK_ID [--attempt N]
#   launch-codex.sh --cloud list [--env ENV_ID] [--limit N] [--cursor CURSOR] [--json]
#
# 為何是這個形狀（2026-10-16 A2 實測：四個 repo 的 Legacy 環境各送一張驗證任務，全部 READY、HEAD 相符、diff 完整取回）：
# - `codex cloud exec` 只認 Legacy 環境的 ENV_ID；四個 repo 的 ID 由本人在
#   chatgpt.com/settings/cloud-environments 建立，CLI 對假 ID 回 not found。
# - 任務在雲端跑，本機只送 prompt、收 task id，之後用 status／diff 取回。
#   所以這條路不碰本機 git 身分、不讀 .env.local、不啟動本機模型，也不 apply／push／開 PR。
#
# 規則：
# - 所有 CLI 輸出（stdout＋stderr，含失敗路徑）先過 redact 才印出；原文不落地。
# - 子程序用 env -i 起跑，只給 HOME／PATH／USER／LANG（＋有設才給 CODEX_HOME），
#   開發機 env 裡的 token 不會被帶進 codex 程序（memory feedback_codex_cli_inherits_env_leaks_token）。
# - exec 送出前：brief 經 compose（資料誠實 preamble）→ 組好的 brief 過 redact 必須原封不動
#   （被遮掉＝brief 裡有疑似秘密，拒絕送出）→ ledger 寫 intent；送出後寫 result。
#   沒拿到唯一 task id 一律記 unknown 並提示對帳，**不自動重送**（重送會重複計費）。

set -euo pipefail

CLOUD_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CLOUD_ROOT_DIR="$(cd "$CLOUD_LIB_DIR/../.." && pwd)"
REDACT="$CLOUD_ROOT_DIR/scripts/redact-secrets-stream.sh"
CLOUD_LEDGER="${CODEX_CLOUD_LEDGER:-$CLOUD_ROOT_DIR/.tmp/codex-cloud/ledger.jsonl}"
# Linux 單一 argv 字串上限是 131072 bytes（MAX_ARG_STRLEN）；`codex cloud exec` 只收 argv 形式的
# prompt，留餘裕在 120000。
CLOUD_BRIEF_MAX_BYTES=120000

# shellcheck disable=SC1091
source "$CLOUD_ROOT_DIR/scripts/launch-preflight.sh"
launch_preflight_dispatch_disk "$CLOUD_ROOT_DIR" || exit 1
launch_preflight_require_disk "$CLOUD_LEDGER" || exit 1

# shellcheck disable=SC1091
source "$CLOUD_ROOT_DIR/scripts/lib/compose-agent-brief.sh"

die() {
  echo "launch-codex --cloud: $1" >&2
  exit "${2:-2}"
}

usage() {
  printf '%s\n' \
    'usage:' \
    '  launch-codex.sh --cloud exec --env ENV_ID --branch BRANCH [--attempts N] BRIEF.md' \
    '  launch-codex.sh --cloud status TASK_ID' \
    '  launch-codex.sh --cloud diff TASK_ID [--attempt N]' \
    '  launch-codex.sh --cloud list [--env ENV_ID] [--limit N] [--cursor CURSOR] [--json]' \
    '不提供 apply：雲端結果只讀取回，要套用請另行審查。'
}

valid_env_id() { [[ "$1" =~ ^[A-Za-z0-9_-]{8,128}$ ]]; }
valid_task_id() { [[ "$1" =~ ^task_[a-z]_[0-9a-f]{16,64}$ ]]; }
valid_branch() {
  # 字元 allowlist 擋注入；`git check-ref-format --branch` 擋 `.`、`a//b`、`a/.` 這類字元合法但不是合法分支的名字
  # （送到雲端才被拒＝白白多一次付費請求＋ledger 噪音）。
  local b="$1"
  [[ "$b" =~ ^[A-Za-z0-9._/-]+$ ]] && [[ "$b" != -* ]] && git check-ref-format --branch "$b" >/dev/null 2>&1
}
in_range() { [[ "$1" =~ ^[0-9]+$ ]] && (( 10#$1 >= $2 && 10#$1 <= $3 )); }

json_str() {
  # 只用於路徑／ID 等短字串；含控制字元就拒絕，不靜默改寫。
  local s="$1"
  if [[ "$s" =~ [[:cntrl:]] ]]; then
    die "ledger 欄位含控制字元，拒絕寫入"
  fi
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '"%s"' "$s"
}

run_codex() {
  # 用空環境啟動 codex，輸出全部過 redact。回傳 codex 自己的 exit code。
  local -a env_args=(HOME="$HOME" PATH="$PATH" USER="${USER:-}" LANG=C.UTF-8)
  if [[ -n "${CODEX_HOME:-}" ]]; then env_args+=(CODEX_HOME="$CODEX_HOME"); fi
  set +e
  env -i "${env_args[@]}" codex cloud "$@" 2>&1 | "$BASH" "$REDACT"
  local rc="${PIPESTATUS[0]}"
  set -e
  return "$rc"
}

ledger_append() {
  printf '%s\n' "$1" >>"$CLOUD_LEDGER"
}

cmd_exec() {
  local env_id="" branch="" attempts=1 brief=""
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --env) env_id="${2-}"; shift 2 ;;
      --branch) branch="${2-}"; shift 2 ;;
      --attempts) attempts="${2-}"; shift 2 ;;
      --*) die "exec 不認得的參數 $1" ;;
      *)
        if [[ -n "$brief" ]]; then die "exec 只收一個 brief 檔"; fi
        brief="$1"; shift ;;
    esac
  done
  if ! valid_env_id "$env_id"; then die "exec 需要有效的 --env ENV_ID（Legacy 環境 ID）"; fi
  if ! valid_branch "$branch"; then die "exec 需要有效的 --branch（已推上 GitHub 的分支名）"; fi
  if ! in_range "$attempts" 1 4; then die "--attempts 只接受 1–4"; fi
  if [[ ! -f "$brief" ]]; then die "exec 需要一個可讀的 brief 檔"; fi
  if [[ ! -r "$brief" ]]; then die "exec 需要一個可讀的 brief 檔"; fi
  if ! grep -q '[^[:space:]]' "$brief"; then die "brief 是空的，拒絕送出"; fi

  local ledger_dir
  ledger_dir="$(dirname "$CLOUD_LEDGER")"
  if ! mkdir -p "$ledger_dir" 2>/dev/null; then die "ledger 目錄建不起來：$ledger_dir"; fi
  if ! { : >>"$CLOUD_LEDGER"; } 2>/dev/null; then die "ledger 不能寫：$CLOUD_LEDGER；拒絕送出"; fi

  # EXIT trap 在函式返回之後才跑，那時 local 變數已經不在（set -u 會讓 trap 報錯、把退出碼改成 1）；
  # 所以暫存目錄放在全域變數。
  CLOUD_TMP="$(mktemp -d "${TMPDIR:-/tmp}/codex-cloud.XXXXXX")"
  trap 'rm -rf "${CLOUD_TMP:-}"' EXIT
  local tmp="$CLOUD_TMP"
  if compose_agent_brief_file "$brief" >"$tmp/brief.md"; then
    :
  else
    local crc=$?
    die "brief 組不起來；沒有送出" "$crc"
  fi
  "$BASH" "$REDACT" <"$tmp/brief.md" >"$tmp/brief.redacted.md"
  if ! cmp -s "$tmp/brief.md" "$tmp/brief.redacted.md"; then
    die "brief 內容被 redact 改動（疑似含秘密）；拒絕送出，請先移除"
  fi
  local size
  size="$(wc -c <"$tmp/brief.md" | tr -d ' ')"
  if (( size > CLOUD_BRIEF_MAX_BYTES )); then die "組好的 brief ${size} bytes，超過 ${CLOUD_BRIEF_MAX_BYTES}；請縮短"; fi

  local brief_abs brief_sha intent ts
  brief_abs="$(cd "$(dirname "$brief")" && pwd)/$(basename "$brief")"
  brief_sha="$(sha256sum "$tmp/brief.md" | cut -d' ' -f1)"
  intent="$(date -u +%Y%m%dT%H%M%SZ)-$$-$RANDOM"
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  ledger_append "{\"type\":\"intent\",\"intentId\":$(json_str "$intent"),\"ts\":$(json_str "$ts"),\"envId\":$(json_str "$env_id"),\"branch\":$(json_str "$branch"),\"attempts\":$attempts,\"briefPath\":$(json_str "$brief_abs"),\"briefSha256\":$(json_str "$brief_sha")}"

  local rc
  if run_codex exec --env "$env_id" --branch "$branch" --attempts "$attempts" "$(cat "$tmp/brief.md")" >"$tmp/out.txt"; then
    rc=0
  else
    rc=$?
  fi
  cat "$tmp/out.txt"

  local ids count task_id=""
  ids=""
  count=0
  if grep -o -E 'task_[a-z]_[0-9a-f]{16,64}' "$tmp/out.txt" >"$tmp/ids.txt"; then
    ids="$(sort -u "$tmp/ids.txt")"
    count="$(printf '%s\n' "$ids" | wc -l | tr -d ' ')"
  fi
  ts="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # 送出之後 result 一定要有人看見：ledger 寫不進去（磁碟滿、路徑被換掉）也不能靜默失敗，
  # 否則呼叫者只看到 I/O 錯誤，不知道任務其實可能已經送出，容易手動重送、重複計費。
  if [[ "$rc" -eq 0 && "$count" -eq 1 ]]; then
    task_id="$ids"
    echo "launch-codex --cloud: task_id=$task_id"
    if ledger_append "{\"type\":\"result\",\"intentId\":$(json_str "$intent"),\"ts\":$(json_str "$ts"),\"outcome\":\"submitted\",\"exit\":0,\"taskId\":$(json_str "$task_id")}" 2>/dev/null; then
      return 0
    fi
    {
      echo "launch-codex --cloud: 任務已送出（task_id=$task_id），但 ledger 寫不進去：$CLOUD_LEDGER；**不要重送**，請手動補記。"
    } >&2
    return 4
  fi
  local ledger_note=""
  if ! ledger_append "{\"type\":\"result\",\"intentId\":$(json_str "$intent"),\"ts\":$(json_str "$ts"),\"outcome\":\"unknown\",\"exit\":$rc,\"taskIdsFound\":$count}" 2>/dev/null; then
    ledger_note="（ledger 也寫不進去：$CLOUD_LEDGER）"
  fi
  {
    echo "launch-codex --cloud: 送出結果不明（exit=$rc，找到 ${count} 個 task id）${ledger_note}；**不要重送**。"
    echo "  先對帳：bash scripts/launch-codex.sh --cloud list --env $env_id --json"
  } >&2
  if [[ "$rc" -eq 0 ]]; then return 3; fi
  return "$rc"
}

cmd_status() {
  if [[ "$#" -ne 1 ]]; then die "status 需要一個有效的 TASK_ID"; fi
  if ! valid_task_id "$1"; then die "status 需要一個有效的 TASK_ID"; fi
  run_codex status "$1"
}

cmd_diff() {
  local task_id="" attempt=""
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --attempt) attempt="${2-}"; shift 2 ;;
      --*) die "diff 不認得的參數 $1" ;;
      *)
        if [[ -n "$task_id" ]]; then die "diff 只收一個 TASK_ID"; fi
        task_id="$1"; shift ;;
    esac
  done
  if ! valid_task_id "$task_id"; then die "diff 需要一個有效的 TASK_ID"; fi
  if [[ -n "$attempt" ]]; then
    if ! in_range "$attempt" 1 4; then die "--attempt 只接受 1–4"; fi
    run_codex diff --attempt "$attempt" "$task_id"
  else
    run_codex diff "$task_id"
  fi
}

cmd_list() {
  local -a args=()
  while [[ "$#" -gt 0 ]]; do
    case "$1" in
      --env)
        if ! valid_env_id "${2-}"; then die "list --env 需要有效的 ENV_ID"; fi
        args+=(--env "$2"); shift 2 ;;
      --limit)
        if ! in_range "${2-}" 1 20; then die "list --limit 只接受 1–20"; fi
        args+=(--limit "$2"); shift 2 ;;
      --cursor)
        if [[ ! "${2-}" =~ ^[A-Za-z0-9_=+/.-]{1,512}$ ]]; then die "list --cursor 格式不對"; fi
        args+=(--cursor "$2"); shift 2 ;;
      --json) args+=(--json); shift ;;
      *) die "list 不認得的參數 $1" ;;
    esac
  done
  run_codex list ${args[@]+"${args[@]}"}
}

main() {
  local sub="${1-}"
  if [[ "$#" -gt 0 ]]; then shift; fi
  case "$sub" in
    exec) cmd_exec "$@" ;;
    status) cmd_status "$@" ;;
    diff) cmd_diff "$@" ;;
    list) cmd_list "$@" ;;
    -h|--help) usage ;;
    *)
      usage >&2
      die "不支援的子指令「${sub}」（沒有 apply）"
      ;;
  esac
}

main "$@"
