#!/usr/bin/env bash
# launch_preflight_load_env_local 的行為測試。
#
# `dispatch-agents` SKILL.md 把 .env.local 寫成 AGENT_BRIDGE_REMOTE_* 的來源，
# 但在這支 helper 之前沒有任何程式讀它 —— launcher 只檢查變數有沒有 export，
# 而非互動 shell 什麼都沒 export，所以 --remote-vm 在設定正確的 repo 上照樣
# preflight 失敗，文件標為 canonical 的那條路徑從來沒跑起來過。
#
# 兩件事都要驗：檔案裡的值要載進來，而**已存在的環境變數不能被蓋掉**。
#
# Run: bash scripts/launch-preflight-env-local.test.sh   (0 = pass)

set -uo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=/dev/null
source "$ROOT_DIR/scripts/launch-preflight.sh"

PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  ✓ %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  ✗ %s\n' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

cat > "$TMP/.env.local" <<'ENVFILE'
# comment line
AGENT_BRIDGE_REMOTE_URL=https://example.test/agent-bridge
AGENT_BRIDGE_REMOTE_TOKEN='tok en with space'
PLAIN_VALUE=hello
ENVFILE

echo "launch_preflight_load_env_local"
echo "-------------------------------"

# 1. 檔案的值載得進來（含引號內的空白）
(
  unset AGENT_BRIDGE_REMOTE_URL AGENT_BRIDGE_REMOTE_TOKEN PLAIN_VALUE
  launch_preflight_load_env_local "$TMP"
  [ "$AGENT_BRIDGE_REMOTE_URL" = "https://example.test/agent-bridge" ] || exit 1
  [ "$AGENT_BRIDGE_REMOTE_TOKEN" = "tok en with space" ] || exit 2
  [ "$PLAIN_VALUE" = "hello" ] || exit 3
) && ok "未設定時從 .env.local 載入（含引號內空白）" || bad "載入失敗 (exit $?)"

# 2. 已存在的值不被檔案蓋掉 —— 這半最容易寫錯
(
  export AGENT_BRIDGE_REMOTE_URL="https://explicit.test/override"
  unset AGENT_BRIDGE_REMOTE_TOKEN
  launch_preflight_load_env_local "$TMP"
  [ "$AGENT_BRIDGE_REMOTE_URL" = "https://explicit.test/override" ] || exit 1
  # 沒設定的仍然要被載入
  [ "$AGENT_BRIDGE_REMOTE_TOKEN" = "tok en with space" ] || exit 2
) && ok "已 export 的值優先於檔案，其餘照常載入" || bad "覆蓋保護失敗 (exit $?)"

# 3. 檔案不存在時安靜返回，不得非零
( launch_preflight_load_env_local "$TMP/nope" ) && ok "檔案不存在時安靜返回 0" || bad "檔案不存在時回了非零"

# 4. 空 root 不得爆掉
( launch_preflight_load_env_local "" ) && ok "空 root 安靜返回 0" || bad "空 root 回了非零"

# 5. 三支 launcher 都真的呼叫了它（宣告了要接電，就要驗接了沒）
missing=""
for f in launch-codex launch-qwen launch-gemini; do
  grep -q "launch_preflight_load_env_local" "$ROOT_DIR/scripts/$f.sh" || missing="$missing $f"
done
[ -z "$missing" ] && ok "codex / qwen / gemini 三支都接上了" || bad "沒接上:$missing"

echo "-------------------------------"
echo "pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
