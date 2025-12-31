# Runbook · Claude agent-mode session wedge

**Status**：🟢 active

**Updated**：2026-08-06(Thu)

**Use case**：VS Code 啟動的 Claude agent-mode session 卡在 Bash 權限請求，前端又沒有 attach，導致該 turn 與後續訊息永久停住。

## 症狀

- VS Code session 長時間顯示「正在分析」或「已略過」，但 transcript、CPU 與任務產出都沒有進展。
- worker command 同時帶有 `--permission-prompt-tool stdio` 與 `--output-format stream-json`。
- transcript 尾端是 `assistant` 的 Bash `tool_use`，後面沒有 matching `tool_result`。
- 後續 `mcp__host__send_message` 只在 transcript 增加 `queue-operation`，沒有開始新 turn。
- agent host log 可能出現：
  - `[AgentHostStateManager] Action for unknown chat`
  - `Turn started for session not in state manager`
  - subscribe 時 `Restored session ... with N turns`
  - unsubscribe 時 `Evicting idle session`

單一 log 訊號不足以判定 wedge。至少要同時確認「未完成的 Bash tool call」與「仍存活的 exact Claude child process」。

## 為什麼會卡住

Claude 的 Bash 權限請求經 stdio 等待 VS Code 前端回答。前端沒有 attach 到該 session 時，permission promise 會一直 parked；同一 session 後送進來的訊息只能排在它後面。事後切成 bypass permissions 只影響新請求，不會完成已 parked 的舊 promise。

subscribe 只會把 transcript metadata restore 進 state manager；unsubscribe 會 evict。restore 本身不會 spawn worker process，因此 keepalive subscriber 也不能回答既有 permission request。

若前端仍能 attach，Stop/Cancel 會送出 AHP `chat/turnCancelled`，agent host 接著呼叫 `agent.chats.abort()`，Claude adapter 會 deny parked permissions。若前端無法 attach，才走下方的 exact-child termination。

不要修改 transcript。Claude replay mapper 會先把沒有 matching `tool_result` 的 `tool_use` 映成 `Cancelled` placeholder；它不會在 resume 時重播同一個 Bash 而再次卡死。

## Read-only 診斷

以下指令在同一個 Bash 或 zsh shell 執行。先填完整 session UUID，不要只填前八碼。

```bash
sid='736b510f-bea4-4bb2-ac4e-d0818b9d76b2'

transcript_candidates="$(
  rg --files --hidden "$HOME/.claude/projects" |
    rg "/${sid}\.jsonl$"
)"
transcript_count="$(
  printf '%s\n' "$transcript_candidates" |
    awk 'NF { count += 1 } END { print count + 0 }'
)"

if [ "$transcript_count" -ne 1 ]; then
  printf 'ABORT: expected one transcript, found %s\n' "$transcript_count"
  printf '%s\n' "$transcript_candidates"
  exit 1
fi

transcript="$transcript_candidates"
session_db="$HOME/.vscode-server/data/agentSessionData/$sid/session.db"

test -f "$transcript" || exit 1
test -f "$session_db" || exit 1
```

### 1. 看 transcript 尾端，但不要印 prompt 或 tool input

```bash
tail -n 40 "$transcript" | jq -r '
  def parts:
    if (.message.content? | type) == "array" then .message.content else [] end;
  [
    (.timestamp // "-"),
    (.type // "-"),
    (
      if .type == "queue-operation" then "queue-operation"
      else
        (parts | map(
          if .type == "tool_use" then "tool_use:" + (.name // "-")
          elif .type == "tool_result" then "tool_result:" + (.tool_use_id // "-")
          else .type
          end
        ) | join(","))
      end
    )
  ] | @tsv
'
```

再直接核對最後一個 Bash call 是否已有 result：

```bash
last_bash_id="$(
  jq -r '
    select(.type == "assistant")
    | .message.content[]?
    | select(.type == "tool_use" and .name == "Bash")
    | .id
  ' "$transcript" | tail -n 1
)"
last_bash_at="$(
  jq -r '
    select(.type == "assistant") as $entry
    | $entry.message.content[]?
    | select(.type == "tool_use" and .name == "Bash")
    | $entry.timestamp
  ' "$transcript" | tail -n 1
)"

if [ -z "$last_bash_id" ]; then
  printf 'ABORT: no Bash tool_use found\n'
  exit 1
fi

printf 'last_bash_at=%s last_bash_id=%s\n' "$last_bash_at" "$last_bash_id"

if jq -e --arg id "$last_bash_id" '
  select(.type == "user")
  | .message.content[]?
  | select(.type == "tool_result" and .tool_use_id == $id)
' "$transcript" >/dev/null; then
  printf 'ABORT: matching tool_result exists; diagnose another cause\n'
  exit 1
else
  printf 'wedge_candidate=true (no matching tool_result)\n'
fi
```

若要確認後續訊息只是排隊：

```bash
jq -r '
  select(.type == "queue-operation")
  | [(.timestamp // "-"), .type] | @tsv
' "$transcript" | tail -n 10
```

### 2. 用 SID 與 agent-mode flags 找 exact child PID

這段刻意只輸出 PID、PPID、elapsed time 與 executable name，不輸出完整 command line；完整 command 可能含不該進 incident log 的設定值。

```bash
candidate_pids="$(
  ps -axo pid=,ppid=,etime=,ucomm=,command= |
    awk -v sid="$sid" '
      $4 == "claude" &&
      (index($0, "--resume=" sid) || index($0, "--session-id=" sid)) &&
      index($0, "--permission-prompt-tool stdio") &&
      index($0, "--output-format stream-json") {
        print $1
      }
    '
)"
candidate_count="$(
  printf '%s\n' "$candidate_pids" |
    awk 'NF { count += 1 } END { print count + 0 }'
)"

ps -axo pid=,ppid=,etime=,ucomm=,command= |
  awk -v sid="$sid" '
    $4 == "claude" &&
    (index($0, "--resume=" sid) || index($0, "--session-id=" sid)) &&
    index($0, "--permission-prompt-tool stdio") &&
    index($0, "--output-format stream-json") {
      printf "pid=%s ppid=%s etime=%s executable=%s\n", $1, $2, $3, $4
    }
  '

if [ "$candidate_count" -ne 1 ]; then
  printf 'ABORT: expected one exact child PID, found %s\n' "$candidate_count"
  exit 1
fi

child_pid="$candidate_pids"
parent_pid="$(ps -p "$child_pid" -o ppid= | tr -d '[:space:]')"

ps -p "$child_pid" -o pid=,ppid=,etime=,ucomm=,comm=
ps -p "$parent_pid" -o pid=,ppid=,etime=,ucomm=,comm=
```

parent 應是 VS Code agent host／server 的 `node` process。若找到 0 隻、超過 1 隻、SID 不同，或 parent 不是預期的 VS Code process，停止；不要把 filter 放寬成 `pkill`。

### 3. 查 agent host log

```bash
agent_log="$(
  rg --files --hidden "$HOME/.vscode-server/data/logs" |
    rg '/agenthost\.log$' |
    sort |
    tail -n 1
)"

test -n "$agent_log" || exit 1

rg -n -F \
  -e '[AgentHostStateManager] Action for unknown chat' \
  -e 'Turn started for session not in state manager' \
  -e 'Restored session' \
  -e 'Evicting idle session' \
  "$agent_log" | tail -n 80
```

`Restored session` 只證明 metadata 被 restore，不代表 Claude child 已重生或 parked permission 已解除。

## Recovery

### 路徑 A：前端可以 attach

1. 在該 session 按 Stop/Cancel。
2. 確認 transcript 出現 matching `tool_result`，通常是 cancellation error。
3. 再送一個無副作用的新 prompt，確認新 turn 能開始。

這條會走 AHP `chat/turnCancelled` → `agent.chats.abort()` → deny parked permissions，風險最低。

### 路徑 B：前端無法 attach，終止 exact child

#### 1. 先備份 transcript 與 session DB

```bash
backup_dir="$HOME/agent-session-backups/$(date '+%Y%m%d-%H%M%S')-$sid"
umask 077
mkdir -p "$backup_dir"

before_lines="$(awk 'END { print NR }' "$transcript")"
cp -p "$transcript" "$backup_dir/transcript.jsonl"
/usr/bin/sqlite3 "file:$session_db?mode=ro" \
  ".backup '$backup_dir/session.db'"

jq -e . "$backup_dir/transcript.jsonl" >/dev/null
backup_db_check="$(
  /usr/bin/sqlite3 "$backup_dir/session.db" 'PRAGMA quick_check;'
)"
test "$backup_db_check" = 'ok' || exit 1

shasum -a 256 \
  "$backup_dir/transcript.jsonl" \
  "$backup_dir/session.db"
printf 'backup_dir=%s transcript_lines=%s db_quick_check=%s\n' \
  "$backup_dir" "$before_lines" "$backup_db_check"
```

備份驗證未全綠就停止，不要 kill。

#### 2. 再核對一次 exact PID，才送 SIGTERM

重新執行上面的 PID/PPID 診斷區塊，確認仍是同一個 `child_pid`、同一個 `parent_pid`，且 candidate 數仍為 1。

```bash
kill -TERM "$child_pid"

for wait_second in {1..20}; do
  if ! kill -0 "$child_pid" 2>/dev/null; then
    break
  fi
  sleep 1
done

if kill -0 "$child_pid" 2>/dev/null; then
  printf 'ABORT: child still alive after SIGTERM; escalate without widening target\n'
  exit 1
fi

if ! kill -0 "$parent_pid" 2>/dev/null; then
  printf 'WARNING: parent host also exited; inspect agenthost.log before continuing\n'
fi
```

不要自動升級成 `kill -KILL`。若 SIGTERM 沒收掉，保留備份與 PID receipt 後交管理者處理。

#### 3. 驗證 live JSONL 與 DB 完整性

```bash
after_lines="$(awk 'END { print NR }' "$transcript")"
jq -e . "$transcript" >/dev/null
tail -n 1 "$transcript" | jq -e . >/dev/null

live_db_check="$(
  /usr/bin/sqlite3 "file:$session_db?mode=ro" 'PRAGMA quick_check;'
)"
test "$live_db_check" = 'ok' || exit 1
test "$after_lines" -ge "$before_lines" || exit 1

shasum -a 256 "$transcript" "$session_db"
printf 'before_lines=%s after_lines=%s live_db_quick_check=%s\n' \
  "$before_lines" "$after_lines" "$live_db_check"
```

最後重跑 exact-PID query。若同一 SID 立刻被 spawn，新 subscriber 仍在驅動 session；先從前端取消／unsubscribe，不要反覆 loop-kill。

## 繞道：改派外部 Codex CLI worker

時效性工作不要繼續塞進 wedged session。把自足 brief 寫成實體檔後，從目標 worktree 執行：

```bash
mkdir -p .tmp/agent-wedge-reroute

CODEX_LAST_MESSAGE=.tmp/agent-wedge-reroute/last-message.md \
  bash scripts/launch-codex.sh --local \
    .tmp/agent-wedge-reroute/brief.md \
    >.tmp/agent-wedge-reroute/transcript.log 2>&1
```

這條走外部 Codex CLI，不經 VS Code agent host，也不需要 stdio permission response。brief 必須寫清楚 worktree、authorized scope、驗證與禁止事項。

## 不要做

- 不要補造、刪除或手改 transcript 的 `tool_use`／`tool_result`。
- 不要用 `pkill -f`、`killall claude` 或任何寬條件清理。
- 不要 kill VS Code server、agent host parent 或同 SID 以外的 process。
- 不要靠重送 `send_message` 解卡；它只會增加 `queue-operation`。
- 不要把 bypass permissions 當成舊 permission promise 的解鎖器。
- 不要把 `Restored session` 或 keepalive subscriber 當成 worker 已重生的證據。

## 2026-08-06(Thu) incident receipt

- 四條 session：`3e6e6e30`、`736b510f`、`8e4d3d5e`、`8ea161bb`。
- 最後一個 Bash `tool_use` 發生於 `2026-08-06(Thu) 08:56–09:03 CST`；其中 `736b510f` 為 `01:03 UTC`，`8ea161bb` 為 `00:56 UTC`。
- `2026-08-06(Thu) 18:15 CST` 備份後終止四隻 exact child PID；每條實際 wedge 約 9.2–9.3 小時。
- transcript JSONL 尾行可解析，session DB `PRAGMA quick_check` 為 `ok`，未發現資料損失。
- 未完成工作改派 `scripts/launch-codex.sh` 外部 worker 後完成。

## Evidence template

| Date / timezone            | SID       | Last Bash timestamp | Matching result  | Child PID / PPID | Backup path + SHA-256        | SIGTERM result       | JSONL parse | DB quick_check | Reroute                    |
| -------------------------- | --------- | ------------------- | ---------------- | ---------------- | ---------------------------- | -------------------- | ----------- | -------------- | -------------------------- |
| `YYYY-MM-DD(Day) HH:MM TZ` | full UUID | ISO timestamp       | absent / present | exact values     | private backup path + hashes | exited / still alive | pass / fail | ok / error     | new session / external CLI |
