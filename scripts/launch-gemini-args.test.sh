#!/usr/bin/env bash
# Regression：launch-gemini.sh 的 argv round-trip 不得吃掉含換行／空白的參數。
#
# 2026-07-27 抓到的既有 bug：build_gemini_args 用 `printf '%s\n'` 輸出、
# collect_gemini_args 用 `while IFS= read -r line` 讀回，於是任何含換行的參數
# 都被拆成一行一個 array 元素。實測三行 brief 派給 Gemini，`-p` 只拿到第一行，
# 第 2 行之後變成散落的位置參數 —— 等於每份多行 brief 都被截成第一行送出，
# 而且不會報錯。修法：改用 NUL 分隔（argv 不可能含 NUL，round-trip 無損）。
#
# 這支測試的斷言是「gemini 實際收到的 -p 值」與「argv 個數」，不是「有沒有呼叫」。
# 退回 printf '%s\n' + read -r line 會讓案例 1／2／4 直接紅。
#
# Run: bash scripts/launch-gemini-args.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/launch-gemini.sh"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "launch-gemini.sh argv round-trip regression"
echo "-------------------------------------------"

TMP="$(mktemp -d)"
mkdir -p "$TMP/bin" "$TMP/home"

# launch-gemini.sh 硬要這個 key 檔存在才會走到派工（env 不算數）。
# 只在缺檔時補 stub，跑完刪掉，不動使用者真的 key。
GEMINI_KEY_FILE="$ROOT_DIR/.tmp/secrets/GEMINI_API_KEY.txt"
GEMINI_KEY_STUBBED=0
if [[ ! -f "$GEMINI_KEY_FILE" ]]; then
  mkdir -p "$(dirname "$GEMINI_KEY_FILE")"
  printf 'stub-key-not-real\n' > "$GEMINI_KEY_FILE"
  GEMINI_KEY_STUBBED=1
fi
cleanup() {
  rm -rf "$TMP"
  if [[ "$GEMINI_KEY_STUBBED" == "1" ]]; then rm -f "$GEMINI_KEY_FILE"; fi
}
trap cleanup EXIT

# stub gemini：把 argv 個數與 -p 的值原封不動落檔
cat > "$TMP/bin/gemini" <<STUB
#!/usr/bin/env bash
printf '%s' "\$#" > "$TMP/argc"
prev=""
for a in "\$@"; do
  if [ "\$prev" = "-p" ]; then printf '%s' "\$a" > "$TMP/prompt"; fi
  prev="\$a"
done
STUB
chmod +x "$TMP/bin/gemini"

run_gemini() {
  PATH="$TMP/bin:$PATH" HOME="$TMP/home" \
    AGENT_BRIDGE_REMOTE_DEFAULT=0 \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" \
    AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    bash "$SCRIPT" "$@" >/dev/null 2>&1
}

# ── 1. 多行 brief：每一行都要到得了 -p ─────────────────────────────────────
BRIEF="$TMP/multi.md"
printf 'LINE_ONE\nLINE_TWO\nLINE_THREE\n' > "$BRIEF"
rm -f "$TMP/prompt" "$TMP/argc"
run_gemini "$BRIEF"
if [[ -f "$TMP/prompt" ]]; then
  missing=()
  for want in LINE_ONE LINE_TWO LINE_THREE; do
    grep -q "$want" "$TMP/prompt" || missing+=("$want")
  done
  if [[ "${#missing[@]}" -eq 0 ]]; then
    ok "多行 brief：三行全部進了 -p"
  else
    bad "多行 brief 被截斷，-p 缺：${missing[*]}（修前只有 LINE_ONE 進得去）"
  fi
else
  bad "多行 brief：stub 沒收到 -p"
fi

# ── 2. argv 不得因為換行而膨脹 ─────────────────────────────────────────────
# 3 行的 brief 若被拆開，argv 會比正常多 2 個。斷數量才擋得住「內容湊巧包含」的假綠。
if [[ -f "$TMP/argc" ]]; then
  argc_multi="$(cat "$TMP/argc")"
  SINGLE="$TMP/single.md"
  printf 'ONLY_ONE_LINE\n' > "$SINGLE"
  rm -f "$TMP/argc"
  run_gemini "$SINGLE"
  argc_single="$(cat "$TMP/argc" 2>/dev/null || echo -1)"
  if [[ "$argc_multi" == "$argc_single" ]]; then
    ok "argv 個數與 brief 行數無關（多行 $argc_multi 個 == 單行 $argc_single 個）"
  else
    bad "argv 被換行撐大：多行 $argc_multi 個 vs 單行 $argc_single 個"
  fi
else
  bad "argv 個數沒被記錄"
fi

# ── 3. 含空白的內文不得被 word-split ───────────────────────────────────────
SPACED="$TMP/spaced.md"
printf 'alpha beta   gamma\ndelta\n' > "$SPACED"
rm -f "$TMP/prompt"
run_gemini "$SPACED"
if [[ -f "$TMP/prompt" ]] && grep -q 'alpha beta   gamma' "$TMP/prompt" &&
  grep -q 'delta' "$TMP/prompt"; then
  ok "含連續空白與換行的內文原樣保留"
else
  bad "含空白的內文被改動或截斷"
fi

# ── 4. 空行不得讓 round-trip 提早結束 ──────────────────────────────────────
# read -r line 版本遇到空行仍會繼續，但 NUL 版本若寫錯分隔符會在此爆掉；
# 兩側都要有 witness，這個案例守的是修法本身不要引入新截斷。
BLANKS="$TMP/blanks.md"
printf 'HEAD_MARK\n\n\nTAIL_MARK\n' > "$BLANKS"
rm -f "$TMP/prompt"
run_gemini "$BLANKS"
if [[ -f "$TMP/prompt" ]] && grep -q 'HEAD_MARK' "$TMP/prompt" && grep -q 'TAIL_MARK' "$TMP/prompt"; then
  ok "中間夾空行：頭尾標記都在（分隔符沒把空行當結束）"
else
  bad "中間夾空行導致截斷，TAIL_MARK 沒進 -p"
fi

echo "-------------------------------------------"
echo "pass=$PASS fail=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'FAILED: %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
