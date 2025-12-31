#!/usr/bin/env bash
# Regression：launch-codex.sh 派工時一定帶 -m／-c model_reasoning_effort，不靜默跟著 ~/.codex/config.toml。
#
# 2026-10-02 事故：重開機後 config.toml 的 model_reasoning_effort 變成 low，派出去的審查
# 就跟著變 low（前面幾十輪都是 high），launch log 只有一行 `reasoning effort: low` 看得出來。
# 用戶裁示派工一律 gpt-6.1-sol＋high；修法是 launcher 用 -m／-c 只覆寫這次執行。
#
# 斷言的是「codex 實際收到的 argv 裡，-m 後面那一個值、-c 後面那一個值」，不是字串出現與否。
# 拿掉 CODEX_DISPATCH_ARGS、或只在其中一條 codex exec 帶，案例 1／4 會紅。
#
# Run: bash scripts/launch-codex-args.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/launch-codex.sh"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "launch-codex.sh dispatch model／effort pin"
echo "-------------------------------------------"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/launch-codex-args.XXXXXX")"
mkdir -p "$TMP/bin" "$TMP/home"
trap 'rm -rf "$TMP"' EXIT

# stub codex：argv 以 NUL 分隔原樣落檔，stdin 也落檔（證明真的是 stub 被叫到）。
# 子程序一律用 env -i 從空環境起跑，只給必要的值：
# - HOME 指到空目錄，launcher 就不會 source nvm 把真的 codex 排到 PATH 前面；
# - 不繼承父程序的 BASH_ENV（非互動 bash 啟動時會先讀它，可能把真的 codex 排到 stub 前面，
#   測試還沒發現就已經派出真的工作）、CODEX_DISPATCH_*（會讓預設案例誤紅）、CODEX_HOME 等。
# 覆寫用的變數由各案例在 "$@" 裡明確帶入。案例 5／6 是這兩種繼承環境的回歸。
cat > "$TMP/bin/codex" <<STUB
#!/usr/bin/env bash
printf '%s\0' "\$@" > "$TMP/argv"
cat > "$TMP/stdin"
STUB
chmod +x "$TMP/bin/codex"

run_codex() {
  rm -f "$TMP/argv" "$TMP/stdin"
  env -i PATH="$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" \
    AGENT_BRIDGE_REMOTE_DEFAULT=0 \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" \
    AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    "$@" </dev/null >/dev/null 2>&1
}

# 印出 argv 裡緊接在 $1 後面的那一個值；出現次數不是剛好一次就印 <count=N>。
value_after() {
  local flag="$1" prev="" count=0 found=""
  local -a args=()
  while IFS= read -r -d '' a; do args+=("$a"); done < "$TMP/argv"
  for a in "${args[@]}"; do
    if [[ "$prev" == "$flag" ]]; then
      count=$((count + 1))
      found="$a"
    fi
    prev="$a"
  done
  if [[ "$count" -eq 1 ]]; then printf '%s' "$found"; else printf '<count=%s>' "$count"; fi
}

check_pins() {
  local label="$1" want_model="$2" want_effort="$3"
  if [[ ! -f "$TMP/argv" ]]; then
    bad "${label}：stub codex 沒被呼叫"
    return
  fi
  local got_model got_effort
  got_model="$(value_after -m)"
  got_effort="$(value_after -c)"
  if [[ "$got_model" == "$want_model" && "$got_effort" == "model_reasoning_effort=\"$want_effort\"" ]]; then
    ok "${label}：-m ${got_model}、-c $got_effort"
  else
    bad "${label}：-m 是 [$got_model]（要 ${want_model}），-c 是 [$got_effort]（要 model_reasoning_effort=\"$want_effort\"）"
  fi
}

BRIEF="$TMP/brief.md"
printf 'BRIEF_MARK\n' > "$BRIEF"

# ── 1. brief 檔派工（正式派工路徑）：預設 gpt-6.1-sol＋high ────────────────
run_codex /bin/bash "$SCRIPT" --local "$BRIEF"
check_pins "brief 檔派工" "gpt-6.1-sol" "high"
if [[ -f "$TMP/stdin" ]] && grep -q 'BRIEF_MARK' "$TMP/stdin"; then
  ok "brief 檔派工：brief 內容從 stdin 送到 stub"
else
  bad "brief 檔派工：stub 的 stdin 沒有 brief 內容"
fi

# ── 2. 環境變數覆寫 ─────────────────────────────────────────────────────────
run_codex CODEX_DISPATCH_MODEL=model-x CODEX_DISPATCH_REASONING_EFFORT=medium /bin/bash "$SCRIPT" --local "$BRIEF"
check_pins "環境變數覆寫" "model-x" "medium"

# ── 3. 環境變數是空字串：照預設，不送出空的 -m ─────────────────────────────
run_codex CODEX_DISPATCH_MODEL= CODEX_DISPATCH_REASONING_EFFORT= /bin/bash "$SCRIPT" --local "$BRIEF"
check_pins "空字串環境變數" "gpt-6.1-sol" "high"

# ── 4. 不是 brief 檔的直接參數路徑（最後那條 codex exec）也要帶 ───────────────
run_codex /bin/bash "$SCRIPT" --local "not-a-file prompt"
check_pins "直接參數路徑" "gpt-6.1-sol" "high"

# ── 5. 父程序已 export 覆寫變數：預設案例不受影響（只有明確帶入才算覆寫）───────
export CODEX_DISPATCH_MODEL=leaked-model CODEX_DISPATCH_REASONING_EFFORT=minimal
run_codex /bin/bash "$SCRIPT" --local "$BRIEF"
unset CODEX_DISPATCH_MODEL CODEX_DISPATCH_REASONING_EFFORT
check_pins "父程序 export 了覆寫變數" "gpt-6.1-sol" "high"

# ── 6. 父程序有 BASH_ENV，把另一個 codex 排到 PATH 前面：不得被叫到 ─────────────
mkdir -p "$TMP/intercept"
cat > "$TMP/intercept/codex" <<STUB
#!/usr/bin/env bash
printf 'INTERCEPTED\n' >> "$TMP/intercepted"
cat > /dev/null
STUB
chmod +x "$TMP/intercept/codex"
printf 'export PATH="%s:$PATH"\n' "$TMP/intercept" > "$TMP/startup.sh"
rm -f "$TMP/intercepted"
export BASH_ENV="$TMP/startup.sh"
run_codex /bin/bash "$SCRIPT" --local "$BRIEF"
unset BASH_ENV
if [[ -f "$TMP/intercepted" ]]; then
  bad "父程序的 BASH_ENV：替身 codex 被叫到 $(wc -l < "$TMP/intercepted" | tr -d ' ') 次（換成真的 codex 就是誤派工作）"
else
  check_pins "父程序的 BASH_ENV 不影響" "gpt-6.1-sol" "high"
fi

echo "-------------------------------------------"
echo "pass=$PASS fail=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'FAILED: %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
