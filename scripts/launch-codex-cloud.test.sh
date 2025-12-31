#!/usr/bin/env bash
# Regression：launch-codex.sh --cloud（Codex Cloud 派工）。
#
# 斷言 stub codex **實際收到的 argv 與環境**、ledger 的內容與 launcher 的退出碼，
# 不是字串出現與否。每個「拒絕」案例都同時斷言 stub 沒被叫到（沒有任何東西被送出）。
#
# 覆蓋：送出成功的 argv（slash 分支、空格路徑、preamble 先組好）／ledger intent＋result 同一個
# intentId 且 briefSha256 是組好的 brief／子程序環境不帶 token 與 git 身分／brief 含秘密或空白
# 或過大一律不送／缺 --env、--branch、壞 --attempts 不送／與 --local、--remote-vm、identity
# opt-in 衝突不送／--cloud 不在第一個不送／ledger 不能寫不送／送出結果不明只記 unknown 不重送／
# 輸出（含 stderr）經 redact／status、diff、list 參數驗證／沒有 apply。
#
# Run: bash scripts/launch-codex-cloud.test.sh   (0 = pass)

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$ROOT_DIR/scripts/launch-codex.sh"
PREAMBLE_MARKER='全 agent 資料誠實鐵律'
ENV_ID='6ad195b09fa8819196a26046c4f3f0ea'
TASK_A='task_e_6ad1ad2dd53c8323965b1eb55219ed20'
TASK_B='task_e_6ad1ad4983ac83239c5b20440898c6d5'

# 假秘密在執行時才組出來：原始碼裡不放會被 redact／秘密掃描命中的字面值
# （否則這支測試本身送進 Codex Cloud 審查時，會被 launcher 的「brief 被 redact 改動就拒送」擋下）。
FAKE_TAIL="$(printf 'abcdefghijklmnopqrstuvwxyz%s' 0123456789)"
FAKE_BEARER="$(printf '%s %s' 'Bear''er' "$FAKE_TAIL")"
FAKE_SK="$(printf '%s-%s' 's''k' "openai-$FAKE_TAIL")"
FBV="bridge-$FAKE_TAIL"
FFV="finmind-$FAKE_TAIL"

PASS=0
FAIL=0
FAIL_DETAILS=()
ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() {
  FAIL=$((FAIL + 1))
  FAIL_DETAILS+=("$1")
  printf '  ✗ %s\n' "$1"
}

echo "launch-codex.sh --cloud"
echo "-----------------------"

TMP="$(mktemp -d "${TMPDIR:-/tmp}/launch-codex-cloud.XXXXXX")"
mkdir -p "$TMP/bin" "$TMP/home" "$TMP/brief dir" "$TMP/tmpd"
trap 'rm -rf "$TMP"' EXIT

# stub codex：argv（NUL 分隔）、環境（env -0）、呼叫次數落檔；行為由 $TMP/mode 決定
# （launcher 用 env -i 啟動 codex，stub 拿不到測試設的環境變數，所以用檔案控制）。
cat > "$TMP/bin/codex" <<STUB
#!/usr/bin/env bash
printf '%s\0' "\$@" > "$TMP/argv"
env -0 > "$TMP/env"
echo x >> "$TMP/calls"
mode="\$(cat "$TMP/mode" 2>/dev/null)"
case "\$mode" in
  ok) echo "https://chatgpt.com/codex/tasks/$TASK_A" ;;
  two-ids) echo "https://chatgpt.com/codex/tasks/$TASK_A"; echo "$TASK_B" ;;
  noid) echo "submitted" ;;
  fail) echo "Error: network down" >&2; exit 7 ;;
  leak) echo "Authorization: $FAKE_BEARER" >&2; echo "https://chatgpt.com/codex/tasks/$TASK_A" ;;
  passthru) echo "stub-output" ;;
  breakledger) rm -f "$TMP/ledger/ledger.jsonl"; mkdir -p "$TMP/ledger/ledger.jsonl"; echo "https://chatgpt.com/codex/tasks/$TASK_A" ;;
  breakledger-fail) rm -f "$TMP/ledger/ledger.jsonl"; mkdir -p "$TMP/ledger/ledger.jsonl"; echo "Error: timeout" >&2; exit 7 ;;
esac
exit 0
STUB
chmod +x "$TMP/bin/codex"

BRIEF="$TMP/brief dir/brief one.md"
printf '# 測試 brief\n只讀檢查。\n' > "$BRIEF"

LEDGER="$TMP/ledger/ledger.jsonl"
OUT="$TMP/out"
ERR="$TMP/err"

# 子程序從空環境起跑（理由同 launch-codex-args.test.sh：不讓真的 codex 排到 stub 前面）；
# 額外塞假 token，驗證它們不會被帶進 codex 程序。
run_launch() {
  rm -f "$TMP/argv" "$TMP/env" "$TMP/calls"
  env -i PATH="$TMP/bin:/usr/bin:/bin" HOME="$TMP/home" USER=tester TMPDIR="$TMP/tmpd" \
    AGENT_BRIDGE_REMOTE_DEFAULT=0 \
    AI_ACTIVITY_FILE="$TMP/ai-activity.json" \
    AI_ACTIVITY_LOG_FILE="$TMP/ai-activity-log.json" \
    VM_STATUS_URL= VM_STATUS_TOKEN= \
    AGENT_BRIDGE_REMOTE_TOKEN="$FBV" \
    FINMIND_TOKEN="$FFV" \
    OPENAI_API_KEY="$FAKE_SK" \
    CODEX_CLOUD_LEDGER="${LEDGER_OVERRIDE:-$LEDGER}" \
    "$@" </dev/null >"$OUT" 2>"$ERR"
}

calls() { if [[ -f "$TMP/calls" ]]; then wc -l < "$TMP/calls" | tr -d ' '; else echo 0; fi; }
argv_list() {
  local -a args=()
  while IFS= read -r -d '' a; do args+=("$a"); done < "$TMP/argv"
  printf '%s\n' "${args[@]}"
}
argv_at() { # 1-based
  local i=0 a
  while IFS= read -r -d '' a; do
    i=$((i + 1))
    if [[ "$i" -eq "$1" ]]; then printf '%s' "$a"; return 0; fi
  done < "$TMP/argv"
  printf '<missing>'
}
expect_refused() {
  local label="$1" rc="$2"
  if [[ "$rc" -ne 0 && "$(calls)" -eq 0 ]]; then
    ok "$label：拒絕（rc=$rc）且沒有呼叫 codex"
  else
    bad "$label：rc=$rc calls=$(calls)（應拒絕且 0 次呼叫）；stderr=$(head -c 300 "$ERR")"
  fi
}

# ── 1. 送出成功 ───────────────────────────────────────────────────────────
echo ok > "$TMP/mode"
rm -rf "$TMP/ledger"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch "claude/fix-sort-abc123" "$BRIEF"
rc=$?
if [[ "$rc" -eq 0 && "$(calls)" -eq 1 ]]; then ok "1 送出成功 rc=0、codex 只被叫一次"; else bad "1 rc=$rc calls=$(calls) stderr=$(head -c 300 "$ERR")"; fi
want=(cloud exec --env "$ENV_ID" --branch "claude/fix-sort-abc123" --attempts 1)
got_ok=1
for i in "${!want[@]}"; do
  if [[ "$(argv_at $((i + 1)))" != "${want[$i]}" ]]; then got_ok=0; bad "1 argv[$((i + 1))]=$(argv_at $((i + 1))) 應為 ${want[$i]}"; fi
done
[[ "$got_ok" -eq 1 ]] && ok "1 argv 前 8 個逐一相符（slash 分支原樣、attempts 預設 1）"
query="$(argv_at 9)"
if [[ "$query" == *"$PREAMBLE_MARKER"* ]] && [[ "$query" == *"只讀檢查。"* ]]; then
  ok "1 prompt 是 preamble＋brief 組好的內容"
else
  bad "1 prompt 不含 preamble 或 brief 本文"
fi
if [[ "$(argv_list | wc -l)" -ge 9 && "$(argv_at 10)" == "<missing>" ]]; then ok "1 argv 恰 9 個（沒有夾帶其他參數）"; else bad "1 argv 數量不對：$(argv_list | head -12 | tr '\n' '|')"; fi
if grep -q "task_id=$TASK_A" "$OUT"; then ok "1 stdout 印出 task_id"; else bad "1 stdout 沒有 task_id：$(cat "$OUT")"; fi
# ledger
if [[ -f "$LEDGER" ]]; then
  n="$(wc -l < "$LEDGER" | tr -d ' ')"
  node -e '
    const fs=require("fs"),crypto=require("crypto");
    const [ledger,taskId,query,envId,branch,brief]=process.argv.slice(1);
    const lines=fs.readFileSync(ledger,"utf8").trim().split("\n").map(l=>JSON.parse(l));
    const [a,b]=lines;
    const sha=crypto.createHash("sha256").update(query).digest("hex");
    const okAll = lines.length===2 && a.type==="intent" && b.type==="result" && a.intentId===b.intentId
      && b.outcome==="submitted" && b.taskId===taskId && a.envId===envId && a.branch===branch
      && a.attempts===1 && a.briefPath===brief && a.briefSha256===sha;
    process.exit(okAll?0:1);
  ' "$LEDGER" "$TASK_A" "$query" "$ENV_ID" "claude/fix-sort-abc123" "$BRIEF"
  if [[ "$?" -eq 0 ]]; then
    ok "1 ledger：intent＋result 同 intentId、taskId 正確、briefSha256＝實際送出的 prompt、空格路徑原樣"
  else
    bad "1 ledger 內容不符（$n 行）：$(cat "$LEDGER")"
  fi
else
  bad "1 ledger 沒有寫"
fi
# 子程序環境
if [[ -f "$TMP/env" ]]; then
  envtxt="$(tr '\0' '\n' < "$TMP/env")"
  leaked=""
  for k in AGENT_BRIDGE_REMOTE_TOKEN FINMIND_TOKEN OPENAI_API_KEY GIT_AUTHOR_NAME GIT_COMMITTER_NAME AI_ACTIVITY_FILE; do
    if printf '%s\n' "$envtxt" | grep "^$k=" >/dev/null; then leaked+="$k "; fi
  done
  if [[ -z "$leaked" ]]; then ok "1 codex 子程序沒有 token、git 身分或 launcher 內部變數"; else bad "1 codex 子程序帶到：$leaked"; fi
  if printf '%s\n' "$envtxt" | grep "^HOME=$TMP/home$" >/dev/null && printf '%s\n' "$envtxt" | grep "^PATH=" >/dev/null; then ok "1 codex 子程序保有 HOME／PATH"; else bad "1 codex 子程序缺 HOME 或 PATH"; fi
else
  bad "1 stub 沒記到環境"
fi

# ── 2. attempts 指定 ──────────────────────────────────────────────────────
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main --attempts 2 "$BRIEF"
if [[ "$?" -eq 0 && "$(argv_at 8)" == "2" ]]; then ok "2 --attempts 2 原樣傳給 codex"; else bad "2 attempts 沒傳對：$(argv_at 8)"; fi

# ── 3. 拒絕案例：都不能呼叫 codex ─────────────────────────────────────────
printf 'token: Authorization: %s\n' "$FAKE_BEARER" > "$TMP/secret.md"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$TMP/secret.md"; expect_refused "3a brief 含秘密" $?
printf '  \n\n' > "$TMP/empty.md"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$TMP/empty.md"; expect_refused "3b brief 只有空白" $?
head -c 130000 /dev/zero | tr '\0' 'a' > "$TMP/big.md"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$TMP/big.md"; expect_refused "3c brief 太大" $?
run_launch bash "$SCRIPT" --cloud exec --branch main "$BRIEF"; expect_refused "3d 缺 --env" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" "$BRIEF"; expect_refused "3e 缺 --branch" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch "-x" "$BRIEF"; expect_refused "3f 分支以 - 開頭" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch "a..b" "$BRIEF"; expect_refused "3g 分支含 .." $?
for b in . 'a//b' 'a/.' 'x.lock' 'a/'; do
  run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch "$b" "$BRIEF"; expect_refused "3g2 不合法分支「$b」" $?
done
for a in 0 5 abc; do
  run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main --attempts "$a" "$BRIEF"; expect_refused "3h --attempts $a" $?
done
run_launch bash "$SCRIPT" --cloud exec --env "bad env" --branch main "$BRIEF"; expect_refused "3i ENV_ID 格式不對" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$TMP/no-such.md"; expect_refused "3j brief 檔不存在" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF" "$BRIEF"; expect_refused "3k 兩個 brief" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main --local "$BRIEF"; expect_refused "3l 與 --local 衝突" $?
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main --remote-vm "$BRIEF"; expect_refused "3m 與 --remote-vm 衝突" $?
run_launch bash "$SCRIPT" --local --cloud exec --env "$ENV_ID" --branch main "$BRIEF"; expect_refused "3n --cloud 不在第一個" $?
run_launch env MODEL_HANDOFF_IDENTITY_FD=9 bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"; expect_refused "3o identity opt-in" $?
run_launch bash "$SCRIPT" --cloud apply "$TASK_A"; expect_refused "3p 沒有 apply" $?
run_launch bash "$SCRIPT" --cloud; expect_refused "3q 沒有子指令" $?
# ledger 的上層是一個「檔案」：mkdir -p 一定失敗，root 也一樣（雲端容器以 root 跑，chmod 擋不住 root）。
printf 'not a dir\n' > "$TMP/ledger-parent-is-file"
LEDGER_OVERRIDE="$TMP/ledger-parent-is-file/sub/ledger.jsonl" run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"; expect_refused "3r ledger 不能寫" $?
if [[ "$(cat "$TMP/ledger-parent-is-file")" == "not a dir" ]]; then ok "3r 擋住時沒有動到既有檔案"; else bad "3r 既有檔案被改"; fi

# ── 4. 送出結果不明：記 unknown、不重送 ───────────────────────────────────
for mode in fail noid two-ids; do
  echo "$mode" > "$TMP/mode"
  rm -rf "$TMP/ledger"
  run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"
  rc=$?
  last="$(tail -n 1 "$LEDGER" 2>/dev/null)"
  if [[ "$rc" -ne 0 && "$(calls)" -eq 1 && "$last" == *'"outcome":"unknown"'* ]] && grep -q -- "--cloud list --env $ENV_ID" "$ERR"; then
    ok "4 $mode：rc=$rc 非零、只呼叫一次、ledger 記 unknown、提示對帳"
  else
    bad "4 $mode：rc=$rc calls=$(calls) last=$last err=$(head -c 300 "$ERR")"
  fi
done
echo fail > "$TMP/mode"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"
if [[ "$?" -eq 7 ]]; then ok "4 失敗時保留 codex 的退出碼（7）"; else bad "4 沒保留退出碼"; fi

# ── 4b. 送出後 ledger 寫不進去：要明示、非零、不重送 ──────────────────────
echo breakledger > "$TMP/mode"
rm -rf "$TMP/ledger"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"
rc=$?
if [[ "$rc" -eq 4 && "$(calls)" -eq 1 ]] && grep -q "task_id=$TASK_A" "$OUT" && grep -q "不要重送" "$ERR"; then
  ok "4b 已送出但 ledger 寫不進去：rc=4、仍印 task_id、明示不要重送、只呼叫一次"
else
  bad "4b rc=$rc calls=$(calls) out=$(head -c 200 "$OUT") err=$(head -c 300 "$ERR")"
fi
echo breakledger-fail > "$TMP/mode"
rm -rf "$TMP/ledger"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"
rc=$?
if [[ "$rc" -eq 7 && "$(calls)" -eq 1 ]] && grep -q "ledger 也寫不進去" "$ERR" && grep -q -- "--cloud list --env $ENV_ID" "$ERR"; then
  ok "4b 結果不明且 ledger 寫不進去：保留退出碼 7、明示 ledger 失敗與對帳指令"
else
  bad "4b(fail) rc=$rc calls=$(calls) err=$(head -c 300 "$ERR")"
fi
rm -rf "$TMP/ledger"

# ── 5. 輸出經 redact（含 stderr）─────────────────────────────────────────
echo leak > "$TMP/mode"
run_launch bash "$SCRIPT" --cloud exec --env "$ENV_ID" --branch main "$BRIEF"
if ! grep -q -F "$FAKE_TAIL" "$OUT" "$ERR" && grep -q 'REDACTED' "$OUT"; then
  ok "5 codex 的 stderr 秘密被遮罩後才印出"
else
  bad "5 秘密外洩或沒遮罩：$(cat "$OUT" "$ERR" | head -c 300)"
fi
if ! grep -q -F "$FAKE_TAIL" "$LEDGER"; then ok "5 ledger 沒有秘密"; else bad "5 ledger 有秘密"; fi

# ── 6. status／diff／list ─────────────────────────────────────────────────
echo passthru > "$TMP/mode"
run_launch bash "$SCRIPT" --cloud status "$TASK_A"
if [[ "$?" -eq 0 && "$(argv_list | tr '\n' ' ')" == "cloud status $TASK_A " ]]; then ok "6a status argv 正確"; else bad "6a status argv：$(argv_list | tr '\n' ' ')"; fi
run_launch bash "$SCRIPT" --cloud diff "$TASK_A" --attempt 2
if [[ "$?" -eq 0 && "$(argv_list | tr '\n' ' ')" == "cloud diff --attempt 2 $TASK_A " ]]; then ok "6b diff --attempt argv 正確"; else bad "6b diff argv：$(argv_list | tr '\n' ' ')"; fi
run_launch bash "$SCRIPT" --cloud list --env "$ENV_ID" --limit 5 --json
if [[ "$?" -eq 0 && "$(argv_list | tr '\n' ' ')" == "cloud list --env $ENV_ID --limit 5 --json " ]]; then ok "6c list argv 正確"; else bad "6c list argv：$(argv_list | tr '\n' ' ')"; fi
run_launch bash "$SCRIPT" --cloud status 'task_e_../../etc'; expect_refused "6d status 壞 TASK_ID" $?
run_launch bash "$SCRIPT" --cloud status "$TASK_A" "$TASK_B"; expect_refused "6e status 兩個 ID" $?
run_launch bash "$SCRIPT" --cloud diff "$TASK_A" --attempt 5; expect_refused "6f diff --attempt 5" $?
run_launch bash "$SCRIPT" --cloud list --limit 21; expect_refused "6g list --limit 21" $?
run_launch bash "$SCRIPT" --cloud list --apply; expect_refused "6h list 不認得的參數" $?

# ── 7. 每一條路徑（成功、拒絕、結果不明）跑完都不留暫存目錄 ─────────────────
leftover="$(ls -A "$TMP/tmpd")"
if [[ -z "$leftover" ]]; then ok "7 全部案例跑完，暫存目錄沒有殘留"; else bad "7 暫存目錄殘留：$leftover"; fi

echo
echo "PASS=$PASS FAIL=$FAIL"
if [[ "$FAIL" -ne 0 ]]; then
  printf '  - %s\n' "${FAIL_DETAILS[@]}"
  exit 1
fi
exit 0
