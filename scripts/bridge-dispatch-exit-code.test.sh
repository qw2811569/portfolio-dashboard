#!/usr/bin/env bash
# --wait 的退出碼必須帶出 worker 的真實結果。
#
# dispatcher 的失敗終態是 done:true + status:'failed' + exitCode 非零
# （agent-bridge-standalone/workers/llm-dispatcher.mjs）。腳本原本只讀 done，
# 看到 true 就 exit 0 —— 於是 `spawn codex ENOENT` 這種明確失敗，對任何看退出碼的
# 呼叫端（CI、supervisor、上層腳本）都長得像成功。
#
# 這是今天在六支 systemd unit 上遇到的同一個形狀：**失敗看起來像成功**。
#
# Run: bash scripts/bridge-dispatch-exit-code.test.sh   (0 = pass)

set -uo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0; FAIL=0
ok()  { PASS=$((PASS+1)); printf '  ✓ %s\n' "$1"; }
bad() { FAIL=$((FAIL+1)); printf '  ✗ %s\n' "$1"; }

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"; [[ -n "${SRV_PID:-}" ]] && kill "$SRV_PID" 2>/dev/null' EXIT

# $1 = 狀態查詢要回傳的 JSON
start_server() {
  node -e '
const http = require("http"); const fs = require("fs")
const statusJson = process.argv[1]
const srv = http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c))
  req.on("end", () => {
    res.writeHead(200, { "Content-Type": "application/json" })
    if (req.url.endsWith("/api/workers/dispatch")) { res.end(JSON.stringify({ taskId: "t1" })); return }
    res.end(statusJson)
  })
})
srv.listen(0, "127.0.0.1", () => fs.writeFileSync(process.argv[2], String(srv.address().port)))
' "$1" "$TMP/port" &
  SRV_PID=$!
  for _ in $(seq 1 40); do [[ -s "$TMP/port" ]] && return 0; sleep 0.1; done
  return 1
}

run_wait() {
  AGENT_BRIDGE_REMOTE_URL="http://127.0.0.1:$(cat "$TMP/port")" \
  AGENT_BRIDGE_REMOTE_TOKEN="t" \
    bash "$ROOT_DIR/scripts/bridge-remote-dispatch.sh" \
      --agent codex --task-id t1 --wait "hello" >/dev/null 2>&1
  echo $?
}

check() {
  local label="$1" json="$2" expect="$3"
  rm -f "$TMP/port"; start_server "$json"
  local code; code=$(run_wait)
  kill "$SRV_PID" 2>/dev/null; wait "$SRV_PID" 2>/dev/null
  if [[ "$expect" == "nonzero" ]]; then
    [[ "$code" != "0" ]] && ok "${label}（exit=${code}）" || bad "$label —— 回了 0"
  else
    [[ "$code" == "$expect" ]] && ok "${label}（exit=${code}）" || bad "$label —— 期望 $expect 得到 $code"
  fi
}

echo "bridge dispatch --wait 退出碼"
echo "-----------------------------"

check "worker 失敗要帶出非零" \
  '{"done":true,"status":"failed","exitCode":1,"error":"spawn codex ENOENT"}' nonzero

check "失敗但 exitCode 是 0 也不得回 0" \
  '{"done":true,"status":"failed","exitCode":0}' nonzero

check "失敗且完全沒有 exitCode 欄位" \
  '{"done":true,"status":"failed"}' nonzero

check "verdict=failed 同樣算失敗" \
  '{"done":true,"verdict":"failed","exitCode":0}' nonzero

check "worker 成功要維持 0" \
  '{"done":true,"status":"succeeded","exitCode":0}' 0

check "沒有 exitCode 的成功也回 0" \
  '{"done":true,"status":"succeeded"}' 0

echo "-----------------------------"
echo "pass=$PASS fail=$FAIL"
[ "$FAIL" -eq 0 ]
