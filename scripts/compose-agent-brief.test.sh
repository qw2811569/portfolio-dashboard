#!/usr/bin/env bash
# Smoke test：資料誠實 preamble 真的被注入每份 brief 檔派工。
#
# 2026-07-27 之前 AGENTS.md 與 agent-data-integrity-preamble.md 兩處都宣稱
# 「scripts/launch-*.sh 會把這段自動注入每份 brief」，但四條派工路徑
# （launch-codex/qwen/gemini + bridge-remote-dispatch）沒有任何 prepend 的 code。
# 這支測試的存在就是讓那句宣稱從此有牙：斷言 CLI 真的收到 preamble 內文，
# 不是斷言「有呼叫某個函式」。
#
# 涵蓋：
#   1. codex  brief 檔派工 → stdin 含 preamble，且 preamble 在 brief 之前
#   2. brief 內文一字不漏保留（注入不得吃掉原文）
#   3. claude local wrapper 與 qwen -p 都含 preamble
#   4. gemini brief 檔派工 → -p 參數含 preamble
#   5. preamble 缺檔 → fail-closed（非 0 離開 + 明確訊息），不靜默派出無 gate 的 brief
#   6. brief 自帶 preamble → 不重複注入
#
# Run: bash scripts/compose-agent-brief.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PREAMBLE="$ROOT_DIR/scripts/lib/agent-data-integrity-preamble.md"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "compose-agent-brief 注入 smoke"
echo "-------------------------------"

TMP="$(mktemp -d)"
mkdir -p "$TMP/bin"

# launch-gemini.sh:53 的 load_gemini_api_key 硬要 .tmp/secrets/GEMINI_API_KEY.txt
# 這個檔存在（env GEMINI_API_KEY 不算數），且路徑由 ROOT_DIR 推導無法用 env 改。
# 沒有這個檔 gemini 那關會在派工前就 return 1，測不到注入。
# 只在檔案不存在時補一份 stub，跑完刪掉；本機真的有 key 就原封不動用它。
GEMINI_KEY_FILE="$ROOT_DIR/.tmp/secrets/GEMINI_API_KEY.txt"
GEMINI_KEY_STUBBED=0
if [[ ! -f "$GEMINI_KEY_FILE" ]]; then
  mkdir -p "$(dirname "$GEMINI_KEY_FILE")"
  printf 'stub-key-not-real\n' > "$GEMINI_KEY_FILE"
  GEMINI_KEY_STUBBED=1
fi

cleanup() {
  rm -rf "$TMP"
  # 只刪自己補的那份，別動使用者真的 key
  if [[ "$GEMINI_KEY_STUBBED" == "1" ]]; then
    rm -f "$GEMINI_KEY_FILE"
  fi
  # preamble 若卡在搬移狀態（測試中途被打斷）要還原，否則會弄壞工作區
  if [[ -f "$PREAMBLE.testbak" && ! -f "$PREAMBLE" ]]; then
    mv "$PREAMBLE.testbak" "$PREAMBLE"
  fi
}
trap cleanup EXIT

# brief 內文用一個不會出現在 preamble 裡的哨兵字串，才能證明原文沒被吃掉
BRIEF_SENTINEL='BRIEF_SENTINEL_9f3a2c'
BRIEF="$TMP/brief.md"
printf '# 任務\n\n%s\n' "$BRIEF_SENTINEL" > "$BRIEF"

# preamble 裡的一句原文。抓內容不抓檔名——檔名對了但內容沒進去就是假綠。
PREAMBLE_QUOTE='禁手算 epoch'

# 三個 stub CLI：把真正收到的東西原封不動落檔，供斷言比對。
cat > "$TMP/bin/codex" <<STUB
#!/usr/bin/env bash
cat > "$TMP/codex.stdin"
STUB

cat > "$TMP/bin/claude" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$@" > "$TMP/claude.args"
cat > "$TMP/claude.stdin"
STUB

cat > "$TMP/bin/qwen" <<STUB
#!/usr/bin/env bash
prev=""
for a in "\$@"; do
  if [ "\$prev" = "-p" ]; then printf '%s' "\$a" > "$TMP/qwen.prompt"; fi
  prev="\$a"
done
STUB

cat > "$TMP/bin/gemini" <<STUB
#!/usr/bin/env bash
prev=""
for a in "\$@"; do
  if [ "\$prev" = "-p" ]; then printf '%s' "\$a" > "$TMP/gemini.prompt"; fi
  prev="\$a"
done
STUB

chmod +x "$TMP/bin/codex" "$TMP/bin/claude" "$TMP/bin/qwen" "$TMP/bin/gemini"

# HOME 導向空目錄：launch-*.sh 的 NVM_DIR 寫死 "${HOME}/.nvm"，若真的 source 到
# nvm 就會把 nvm 的 bin 插到 PATH 最前面、蓋過本測試的 stub，於是叫起真 CLI
# （實測會真的開一次 codex session）。指到不存在的 HOME 才保證跑的是 stub。
mkdir -p "$TMP/home"
run_launcher() {
  local script="$1"
  shift
  PATH="$TMP/bin:$PATH" \
    HOME="$TMP/home" \
    AGENT_BRIDGE_REMOTE_DEFAULT=0 \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" \
    AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    GEMINI_API_KEY=stub-key-not-real \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    bash "$ROOT_DIR/scripts/$script" "$@" 2>&1
}

# 前置：確認 stub 真的贏過真 CLI。這關沒過，後面全部的「綠」都不算數。
probe="$(run_launcher launch-codex.sh "$BRIEF" 2>&1)"
if [ -f "$TMP/codex.stdin" ]; then
  ok "stub 生效：跑的是測試替身不是真 codex"
  rm -f "$TMP/codex.stdin"
else
  bad "stub 沒生效（PATH 被蓋掉？）——後面斷言全部不可信 out=$probe"
fi

# ── 1. codex：stdin 含 preamble 且順序在 brief 之前 ────────────────────────
run_launcher launch-codex.sh "$BRIEF" >/dev/null 2>&1
if [ -f "$TMP/codex.stdin" ] && grep -q "$PREAMBLE_QUOTE" "$TMP/codex.stdin"; then
  p_line="$(grep -n "$PREAMBLE_QUOTE" "$TMP/codex.stdin" | head -1 | cut -d: -f1)"
  b_line="$(grep -n "$BRIEF_SENTINEL" "$TMP/codex.stdin" | head -1 | cut -d: -f1)"
  if [ -n "$b_line" ] && [ "$p_line" -lt "$b_line" ]; then
    ok "codex：preamble 進了 stdin，且在 brief 內文之前（第 $p_line 行 vs 第 $b_line 行）"
  else
    bad "codex：順序錯或 brief 內文遺失 preamble_line=$p_line brief_line=$b_line"
  fi
else
  bad "codex：stdin 沒有 preamble 內文（$(ls -la "$TMP" | grep -c codex.stdin) 個 stdin 檔）"
fi

# ── 2. brief 原文一字不漏 ──────────────────────────────────────────────────
if [ -f "$TMP/codex.stdin" ] && grep -q "$BRIEF_SENTINEL" "$TMP/codex.stdin"; then
  ok "brief 原文哨兵字串保留（注入沒吃掉正文）"
else
  bad "brief 原文哨兵字串遺失——注入吃掉了正文"
fi

# ── 3. claude + qwen：都必須收到 preamble ─────────────────────────────────
run_launcher launch-claude.sh --local "$BRIEF" >/dev/null 2>&1
if [ -f "$TMP/claude.stdin" ] && grep -q "$PREAMBLE_QUOTE" "$TMP/claude.stdin" &&
  grep -q "$BRIEF_SENTINEL" "$TMP/claude.stdin" &&
  grep -q -- '--no-session-persistence' "$TMP/claude.args"; then
  ok "claude：local wrapper stdin 同時含 preamble 與 brief，且不留 session"
else
  bad "claude：local wrapper 缺 preamble／brief，或未關閉 session persistence"
fi

# qwen：-p 參數含 preamble
run_launcher launch-qwen.sh "$BRIEF" >/dev/null 2>&1
if [ -f "$TMP/qwen.prompt" ] && grep -q "$PREAMBLE_QUOTE" "$TMP/qwen.prompt" &&
  grep -q "$BRIEF_SENTINEL" "$TMP/qwen.prompt"; then
  ok "qwen：-p 同時含 preamble 與 brief 內文"
else
  bad "qwen：-p 缺 preamble 或缺 brief 內文（AGENTS.md 到不了 Qwen，這條是它唯一的通道）"
fi

# ── 4. gemini：-p 參數含 preamble ──────────────────────────────────────────
run_launcher launch-gemini.sh "$BRIEF" >/dev/null 2>&1
if [ -f "$TMP/gemini.prompt" ] && grep -q "$PREAMBLE_QUOTE" "$TMP/gemini.prompt" &&
  grep -q "$BRIEF_SENTINEL" "$TMP/gemini.prompt"; then
  ok "gemini：-p 同時含 preamble 與 brief 內文"
else
  bad "gemini：-p 缺 preamble 或缺 brief 內文"
fi

# ── 5. preamble 缺檔 → fail-closed ─────────────────────────────────────────
# 反向 fixture：把 preamble 藏起來，證明 gate 真的會擋，不是永遠回綠。
HIDDEN="$TMP/preamble.hidden"
cp "$PREAMBLE" "$HIDDEN"
mv "$PREAMBLE" "$PREAMBLE.testbak"
rm -f "$TMP/codex.stdin"
code=0
out="$(run_launcher launch-codex.sh "$BRIEF")" || code=$?
mv "$PREAMBLE.testbak" "$PREAMBLE"
if [ "$code" -ne 0 ] && printf '%s' "$out" | grep "fail-closed" >/dev/null; then
  ok "preamble 缺檔：非 0 離開 + 明確訊息（exit=${code}）"
else
  bad "preamble 缺檔應 fail-closed，實得 exit=${code} out=$out"
fi
if [ ! -s "$TMP/codex.stdin" ]; then
  ok "preamble 缺檔：codex 沒收到任何 brief（沒靜默派出無 gate 的 brief）"
else
  bad "preamble 缺檔卻仍把 brief 派了出去——fail-closed 沒生效"
fi

# ── 6. brief 自帶 preamble → 不重複注入 ────────────────────────────────────
DOUBLE="$TMP/already.md"
cat "$PREAMBLE" > "$DOUBLE"
printf '\n%s\n' "$BRIEF_SENTINEL" >> "$DOUBLE"
rm -f "$TMP/codex.stdin"
run_launcher launch-codex.sh "$DOUBLE" >/dev/null 2>&1
if [ -f "$TMP/codex.stdin" ]; then
  n="$(grep -c "$PREAMBLE_QUOTE" "$TMP/codex.stdin")"
  if [ "$n" -eq 1 ]; then
    ok "brief 自帶 preamble：只出現 1 次，沒疊第二份"
  else
    bad "brief 自帶 preamble：preamble 出現 $n 次，應為 1"
  fi
else
  bad "brief 自帶 preamble：codex 沒收到東西"
fi

echo "-------------------------------"
echo "pass=$PASS fail=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf 'FAILED: %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
