# 跨對話協調 hook · 歷史設計紀錄

> **狀態：provenance only，非規則 authority。** 現行 producer policy 與行為以 `docs/AI_COLLABORATION_GUIDE.md`、`.claude/hooks-template.json`、`scripts/claude-coordinate.mjs` 及其測試為準；本文保留 Qwen R1 與 Codex R2 的設計交鋒，不能單獨授權 ship／destructive 動作。

## Round 1 · Qwen · 2026-07-28

### 0. 實查結果：EVENT_JSON 欄位與環境變數

**hook stdin JSON**（從 `tests/agent-bridge/claude-code-hook.test.mjs:107-112` 的 test fixture 推斷）：

```json
{
  "hook_event_name": "UserPromptSubmit",
  "prompt": "Implement C-lite heartbeat"
}
```

Test fixture 只含 `hook_event_name` + event-specific 欄位，**沒有 `session_id`**。但 test 只驗 POST payload，不驗 stdin 完整結構——fixture 不等於完整 schema。

**從 Claude Code binary 實查**（`strings .../claude.exe | grep`，v2.1.191）：

```
CLAUDE_CODE_SESSION_ID        ← 環境變數，每個 session 唯一
CLAUDE_CODE_SESSION_NAME      ← 環境變數，human-readable（如果用户命名了 session）
CLAUDE_CODE_SESSION_KIND      ← session 類型
CLAUDE_CODE_JSONL_TRANSCRIPT  ← transcript 路徑（檔名 = session ID）
suppressOutput                ← "Hide stdout from transcript (default: false)"
```

`suppressOutput` default false **確認 hook stdout 會注入 session context**。

**結論**：session 身分有兩條路：
1. `$CLAUDE_CODE_SESSION_ID`（env var，bash 直接讀，不需 parse JSON）——唯一但 opaque
2. `$CLAUDE_CODE_SESSION_NAME`（env var，human-readable）——但只在用户 `claude --session-name podcast` 時有值；未命名 session 可能為空

**實查限制**：本輪禁改 code，無法 dump 真實 EVENT_JSON 驗證 `session_id` 是否也在 stdin JSON 裡。實作輪第一步應加一行 `echo "$EVENT_JSON" >> /tmp/hook-debug.jsonl` 確認。

---

### 1. 要不要做：**是**

三个理由，按強度排序：

**R1（結構性）**：事故 #3（並行刪除互砸）不是「慢」的問題，是「斷掉不會報錯」的問題。`vm-deploy-webhook.mjs:289-291`：

```javascript
if (error?.code === 'ENOENT') {
  log(`no deep-scan report at ${deepScanPath}; skipping gate (first run / fresh VM)`)
  return { gated: false, reason: 'missing-report' }
}
```

`.tmp/deep-scan/latest.json` 被掃掉 → deploy gate 靜默 pass → P0 問題直接部署上去。用戶轉貼解決不了這個——因為沒人知道要轉貼什麼。hook 通道能在每個 turn 開始時喊「gate 輸入不見了」。

**R2（成本）**：通道已存在。`scripts/claude-code-hook.sh` 已安裝在 10 個 hook 上（`.claude/settings.local.json` hooks 節），settings 指路徑、腳本每次呼叫才讀。MVP 是在現有 157 行裡加 ~20 行 bash。不需要新 infra、不需要改 settings、不需要重啟。

**R3（頻率）**：一天三次同型事故。用戶轉貼的延遲不是常數——它隨 session 數量線性增長、隨用戶注意力反比下降。三條線已經顧不過來，五條線會崩。

---

### 2. 反駁 Claude 初步設計（至少 1 點）

**反駁 1（致命）：`.tmp/coordination/` 是重複事故 #3 的失敗模式。**

Claude 提議把協調訊息放在 `.tmp/coordination/`。但 `.tmp/` 在專案裡的語義是「disposable LLM dispatch artifacts」（`.gitignore:26-27`：`# .tmp is transient LLM dispatch artifacts`），而且 CLAUDE.md 工作樹整潔節明寫「死檔案、舊備份刪掉」。事故 #3 的根因正是：有人對 `.tmp/` 跑了 `find -mtime +30 -exec rm -rf {} +`，掃掉 569 個目錄，包含 CLAUDE.md 明列為 deploy gate 輸入的 `.tmp/deep-scan/latest.json`。

把協調通道放在一個「語義上 disposable、實務上會被批量刪除」的目錄裡，等於把消防栓裝在停車場裡——下次清 `.tmp/` 的人不會知道 `.tmp/coordination/` 不是 dispatch artifact。

**替代方案**：用 repo root 的 `.hook-bus/`（或 `coordination/hook-bus/`），單獨加進 `.gitignore`。它不在 `.tmp/` 底下，所以 `.tmp/` 的 cleanup 不會碰到它。它的目錄名本身就傳達「這是通道，不是 artifact」。

**反駁 2（設計）：read receipt 在 MVP 階段是過度工程。**

Claude 的設計裡「誰還沒讀」需要：(a) session 身分、(b) read receipt 寫入、(c) receipt 的原子性（兩條線同時寫同一個 receipt 檔）。這三個問題在 MVP 階段都不需要解。

原因：MVP 的目標是驗證「印出來會不會被無視」。如果印出來就被無視，read receipt 救了它也沒用——問題不在「沒看到」而在「看到了不關心」。如果印出來有效，read receipt 是第二輪才需要的優化（減少噪音）。

先做「每輪印全部」，觀察三件事：(1) 有沒有被無視、(2) 噪音有多嚴重、(3) 哪類訊息真的有用。有數據再決定 read receipt 的形狀。

**反駁 3（次要）：Stop hook 不該在 MVP 裡。**

Claude 問「Stop hook 是不是更適合放宣告」。答案是：對，但不是現在。Stop hook 的 stdout 不會注入下一個 turn 的 context（session 已經結束了）。Stop hook 的價值是寫一份「我做完了什麼」的檔案，讓其他 session 的 UserPromptSubmit hook 在下一輪讀到。這是 production side，而 MVP 應該只做 consumption side。原因：如果沒有人讀，寫了也沒用；先確認有人讀，再加寫入端。

---

### 3. 最小可行版本：具體設計

**一句話**：UserPromptSubmit hook 在 `prompt` 分支、`main` 之前，讀 `.hook-bus/` 底下所有 `*.md` 檔，把內容印到 stdout。不追蹤已讀、不寫 receipt、不做身分。

**3.1 目錄結構**

```
.hook-bus/                    ← repo root，加進 .gitignore
  2026-07-28-pr-scope-rule.md ← 任何 session 手動或腳本寫入
  2026-07-28-tmp-cleanup.md
  ...
```

每個檔是一條訊息。檔名 = 日期 + 主題（human-readable）。內容 = 純文字，≤500 字。

**3.2 hook 改動（偽碼，~20 行 bash）**

```bash
# === 在 main 之前，独立函数 ===
emit_coordination() {
  local bus_dir="$ROOT_DIR/.hook-bus"
  [[ -d "$bus_dir" ]] || return 0    # 沒目錄 = 安靜（MVP 不喊）
  local files
  files="$(find "$bus_dir" -maxdepth 1 -name '*.md' -type f 2>/dev/null | sort)"
  [[ -n "$files" ]] || return 0      # 沒訊息 = 安靜
  printf '\n📢 Cross-session coordination (%s message(s)):\n' \
    "$(echo "$files" | wc -l | tr -d ' ')"
  while IFS= read -r f; do
    printf '--- %s ---\n' "$(basename "$f")"
    head -c 500 "$f"
    printf '\n'
  done <<< "$files"
}

# 在 main 之前呼叫（stdout 不被 /dev/null 吃）
emit_coordination
main >/dev/null 2>&1 || true
exit 0
```

**關鍵設計決策**：

| 決策 | 選擇 | 理由 |
|------|------|------|
| 位置 | `.hook-bus/`（非 `.tmp/`） | 反駁 1：不被 `.tmp/` cleanup 掃掉 |
| 已讀追蹤 | 無 | 反駁 2：MVP 先驗證有效性 |
| session 身分 | 不用 | 全員看全部；身分是 R2 才需要 |
| 格式 | 純文字 `*.md` | 任何 editor/LLM 都能寫；不需要 JSON schema |
| 大小限制 | `head -c 500` per file | 5 秒 timeout 保護；10 個檔 × 500 字 = 5KB stdout，node 不需要啟動 |
| 目錄不存在 | 安靜跳過 | MVP 不裝牙齒（見 §4） |
| 與現有 POST 的關係 | 獨立、在 `main` 之前 | `main >/dev/null 2>&1` 只吃 main 的 stdout；`emit_coordination` 的 stdout 直接到 Claude Code |

**3.3 不弄壞現有回報**

現有 `main` 函數（`scripts/claude-code-hook.sh:107-155`）做三件事：讀 env → build_summary → POST to agent-bridge。全部在 `main >/dev/null 2>&1 || true` 裡。`emit_coordination` 在 `main` 之前獨立跑，不共用任何變數、不影響 POST。即使 `emit_coordination` 失敗（bash `return 0` 語義），`main` 照常跑。

**3.4 5 秒 timeout 分析**

`emit_coordination` 的成本：
- `[[ -d ]]`：stat syscall，<1ms
- `find -maxdepth 1`：單目錄 readdir，<5ms（即使 100 個檔）
- `head -c 500` × N：N 次 open+read，<1ms/檔
- 無 node 啟動（純 bash）
- 無網路

總計 <50ms，远在 5 秒內。

**3.5 誰寫訊息？**

MVP：手動。任何 session（或用戶）用 `write_file` / `echo >` 寫一個 `.md` 到 `.hook-bus/`。

R2（如果 MVP 有效）：Stop hook 自動寫「本 session 做了什麼」的摘要。

**3.6 誰刪訊息？**

手動。過期的訊息由用戶或 session 刪。MVP 不做 auto-expire（auto-expire 需要時間判斷 = node = 更多複雜度）。

---

### 4. 牙齒怎麼裝

**MVP 不裝牙齒。這是刻意的。**

理由：牙齒的前提是「你知道什麼狀態是錯的」。MVP 階段我們還不知道：
- 什麼訊息該存在（沒有 schema）
- 什麼訊息過期了（沒有 TTL）
- 目錄不存在是「還沒建」還是「被掃了」（沒有 baseline）

在不知道什麼是「正常」的時候裝牙齒，結果是假陽性（每次新 session 都喊「協調目錄不存在！」）或假陰性（目錄存在但內容是錯的，牙齒不檢查內容）。

**R2 牙齒（MVP 驗證有效後）**：

1. **目錄消失 = 大聲喊**。如果 `.hook-bus/` 不存在但 `.hook-bus/.expected` 存在（一個 sentinel 檔，在第一次成功讀取時建立），印 `⚠️ .hook-bus/ was deleted — coordination channel is down`。這直接防止事故 #3 的「斷掉不會報錯」。

2. **deploy gate 輸入檢查**。如果 `.tmp/deep-scan/latest.json` 不存在但 `vm-deploy-webhook.mjs:79` 期望它在，印警告。這把 `vm-deploy-webhook.mjs:289-291` 的靜默 pass 變成每個 turn 的 visible warning。

3. **訊息過期**。超過 7 天的 `.md` 檔印 `[STALE]` 標記但不自動刪。

**牙齒不該做的事**：
- 不 block（hook 沒有 block 語義，只有 stdout 注入）
- 不寫檔（MVP 的 hook 是 pure reader）
- 不做網路呼叫（5 秒 timeout + 現有 POST 已經用了網路）

---

### 5.「不要做」的論證（認真版）

**最強反對論點**：

> 今天三次事故用「用戶轉貼」都解決了。協調通道是一個新的 failure surface：它會腐爛（訊息過期但沒人清）、會被無視（噪音 → 假 gate）、會給人虛假安全感（「有通道了」→ 不再手動確認）。現有的 `coordination/llm-bus/` 就是前車之鑑——建了、用了、死了（runs archived、task JSON deprecated、board.md 最後更新 2026-04-28）。為什麼第八個協調機制會跟前七個不一樣？

**我的反駁**：

這個論點對「主動式協調」（llm-bus：每個 LLM 要主動讀寫）成立，但對「被動式注入」（hook：資訊自動出現在 context 裡）不成立。

llm-bus 死了是因為它要求參與者改變行為（「先讀 shared brief 再回報」——見 `coordination/llm-bus/README.md:44-46`）。hook 通道不要求任何行為改變——它利用的是 Claude Code 已有的 hook stdout 注入機制（`suppressOutput` default false，從 binary strings 確認）。LLM 不需要「決定要不要讀」，因為內容已經在 context 裡了。

但反對論點有一個部分我接受：**如果訊息品質不控制，通道會變成噪音**。所以 MVP 的「手動寫入」是刻意限制——不是因為自動寫入難做，而是因為自動寫入會產生大量低品質訊息。先讓人類控制品質，觀察什麼有用，再自動化。

**結論**：反對論點不成立，但它指出的風險（噪音 → 無視）是真實的。MVP 的「只印、不管已讀、手動寫入」設計正是為了控制這個風險。

---

### 6. Stop hook 的角色（R2，非 MVP）

Stop hook（`scripts/claude-code-hook.sh` args=`idle`）在 session 結束時觸發。它的 stdout 不會注入任何 context（session 已經結束）。

**R2 用法**：Stop hook 寫一份摘要到 `.hook-bus/`：

```bash
# Stop hook 裡
if [[ "$ACTION" == "idle" ]]; then
  local session_name="${CLAUDE_CODE_SESSION_NAME:-$CLAUDE_CODE_SESSION_ID}"
  printf 'Session %s ended. Last message: %s\n' \
    "$session_name" "$raw_message" >> "$ROOT_DIR/.hook-bus/session-log.md"
fi
```

這樣其他 session 的 UserPromptSubmit hook 在下一輪會讀到「podcast session 剛結束，最後做了 X」。

**為什麼不在 MVP**：Stop hook 的 `build_summary` 已經在 parse EVENT_JSON（`scripts/claude-code-hook.sh:48-82`），但 `idle` 分支的 `data.last_assistant_message` 可能很長。寫入 `.hook-bus/` 需要 truncate + 格式控制，這是 MVP 驗證有效後才值得做的。

---

### 7. 實作輪 checklist

- [ ] 第一步：dump 真實 EVENT_JSON（`echo "$EVENT_JSON" >> /tmp/hook-debug.jsonl`），確認 `session_id` 欄位存在與否
- [ ] 確認 `$CLAUDE_CODE_SESSION_ID` 和 `$CLAUDE_CODE_SESSION_NAME` env var 在 hook 環境裡可讀
- [ ] 建 `.hook-bus/` 目錄 + `.gitignore` 条目
- [ ] 在 `scripts/claude-code-hook.sh` 加 `emit_coordination` 函數
- [ ] 寫第一條測試訊息，開兩個 Claude session 驗證注入
- [ ] 跑現有 test：`npx vitest run tests/agent-bridge/claude-code-hook.test.mjs`
- [ ] 觀察 3 天：有沒有被無視、噪音程度、哪類訊息有用

---

### 8. 風險

| 風險 | 嚴重度 | 緩解 |
|------|--------|------|
| 訊息被無視（噪音 → 假 gate） | 高 | MVP 手動寫入控制品質；3 天觀察期 |
| `.hook-bus/` 被誤刪 | 中 | 不在 `.tmp/` 底下；R2 加 sentinel 牙齒 |
| 弄壞現有 agent-bridge POST | 高 | `emit_coordination` 在 `main` 之前獨立跑；現有 test 必綠 |
| 5 秒 timeout | 低 | 純 bash + 單目錄 readdir，<50ms |
| `CLAUDE_CODE_SESSION_ID` 在 hook 環境不可讀 | 中 | MVP 不用身分；R2 才需要，到時再驗 |
| 過度工程（做了沒人用） | 中 | MVP 是 ~20 行 bash；如果 3 天內被無視就砍掉，沉沒成本極低 |

---

## Round 2 · Codex · 2026-07-28

### 0. 結論先講

**要做：是，但只把它定義成「下一次 prompt 的跨 session 單次投遞 inbox」。否決 Round 1 的 repo-root `.hook-bus/` + 每輪重印全部訊息。**

這個窄版能降低事故 2 的重複踩 gate，也能把事故 3 的已知 hazard 在其他線**下一次動作前**送進 context；成本小，因為 hook 與測試入口已存在（`.claude/settings.local.json:32-44`；`scripts/claude-code-hook.sh:1-9`；`tests/agent-bridge/claude-code-hook.test.mjs:56-73`）。

但它**不能宣稱解掉事故 1**。`UserPromptSubmit` 只在目標 session 再收到 prompt 時執行；已 idle、正等綠燈的 podcast session 不會因另一條線寫檔而醒來。官方文件的實查輸出是：

```text
$ curl -Ls https://code.claude.com/docs/en/hooks | <HTML-to-text extractor>
UserPromptSubmit Runs when the user submits a prompt, before Claude processes it.
Stop Runs when the main Claude Code agent has finished responding.
```

來源：[Claude Code Hooks Reference](https://code.claude.com/docs/en/hooks)，2026-07-28 讀取。設定也只把 reader 掛在 `UserPromptSubmit`（`.claude/settings.local.json:33-43`），沒有任何 watcher / wake / resume path。若驗收標準是「不用再碰 podcast 視窗，它自己因綠燈繼續」，**這版不要做**；那是另一個 wake/resume control plane，不是 UserPromptSubmit hook。

### 1. Evidence packet

後文的設計不靠猜 EVENT_JSON，也不需要實作輪先 dump 私人 prompt。

#### E1 · 本機版本與官方 stdin schema

```text
$ claude --version
2.1.191 (Claude Code)

$ curl -Ls https://code.claude.com/docs/en/hooks | <HTML-to-text extractor>
UserPromptSubmit input ... {
  "session_id": "abc123",
  "transcript_path": "/Users/.../00893aaf-....jsonl",
  "cwd": "/Users/...",
  "permission_mode": "default",
  "hook_event_name": "UserPromptSubmit",
  "prompt": "Write a function ..."
}
Plain text stdout: any non-JSON text written to stdout is added as context.
```

官方 common fields 還明列 `session_id` 是 current session identifier；新版的 `prompt_id` 要 Claude Code v2.1.196+，而本機是 2.1.191，所以 MVP **只依賴 `session_id`，不依賴 `prompt_id`**。Round 1 從 binary strings 推論 `$CLAUDE_CODE_SESSION_ID` 可讀（本檔 `:20-36`）不足以證明該名稱真的 export 到 command hook；stdin schema 已直接解題。

`CLAUDE_PROJECT_DIR` 也不是 session 身分。官方文件的 command output 是：

```text
${CLAUDE_PROJECT_DIR}: the project root.
Handlers run in the current directory with Claude Code's environment.
```

所以：`session_id` 做唯一身分，`cwd` 做 routing context，`CLAUDE_PROJECT_DIR` 只做 script location。

#### E2 · worktree 的真正共享 anchor

```text
$ for wt in test test-podcast jianzhidui-wt; do
>   git -C "$wt" rev-parse --path-format=absolute --git-common-dir
> done
/Users/chenkuichen/app/test       -> /Users/chenkuichen/app/test/.git
/Users/chenkuichen/app/test-podcast -> /Users/chenkuichen/app/test/.git
/Users/chenkuichen/app/jianzhidui-wt -> /Users/chenkuichen/app/test/.git
```

三個 worktree 的 repo root 不同，但 git common dir 相同。Round 1 的 `$ROOT_DIR/.hook-bus`（本檔 `:87-135`）會在三個 worktree 產生三個 mailbox，仍然互相看不到。

另有 rollout 風險：

```text
$ stat -f '%i %N' <三份 scripts/claude-code-hook.sh>
64604203 /Users/chenkuichen/app/test/scripts/claude-code-hook.sh
98176442 /Users/chenkuichen/app/test-podcast/scripts/claude-code-hook.sh
83190306 /Users/chenkuichen/app/jianzhidui-wt/scripts/claude-code-hook.sh
```

內容 hash 目前相同，但 inode 不同。`command` 每次重新執行的確代表「改到它實際指向的那份 script 不需重啟」；不代表所有不同 `${CLAUDE_PROJECT_DIR}` 都自動改到同一實體檔。`.claude/settings.local.json` 又是 ignored local file（`.gitignore:38-40`）。實作輪必須做跨 worktree canary，不能只驗本線。

#### E3 · `.tmp` 現況與 I/O budget

```text
$ git ls-files .tmp | wc -l
38
$ git ls-files -d .tmp | wc -l
26
$ test -e .tmp/deep-scan/latest.json
DEEP_SCAN=missing

$ /usr/bin/time <git-common-dir + direct queue lookup>   # 3 runs
direct_lookup_run_1=0.02s
direct_lookup_run_2=0.02s
direct_lookup_run_3=0.02s

$ /usr/bin/time find .tmp -type f -print | wc -l
6251
real 0.07
```

`.tmp/` 的 canonical 語義本來就是 transient（`.gitignore:26-27`；`CLAUDE.md:89-93`），而本 repo 已把會反覆遺失的 backlog 從 `.tmp` promote 進 git 當 safety net（`docs/audits/2026-07-project-backlog/README.md:1-12`）。協調 runtime 不該再放 `.tmp`，也不需要每 prompt 掃 6,251 個檔；direct common-dir lookup 已是 0.02 秒量級，遠低於 5 秒 timeout（`.claude/settings.local.json:38-40`）。

### 2. 對 Qwen Round 1 的逐點交鋒

#### 2.1 Session 身分：**DISAGREE**

不加 dump。官方 schema 已確認 `session_id`、`cwd`、`prompt`；把完整 EVENT_JSON 追加到 `/tmp/hook-debug.jsonl`（Round 1 checklist，本檔 `:229-236`）反而會持久化真實 user prompt，新增隱私與 cleanup 負擔。現行 hook 本來只在記憶體讀 stdin（`scripts/claude-code-hook.sh:7-10`）。

MVP 身分拆兩層：

- **唯一 receipt key**：`EVENT_JSON.session_id`。
- **人看得懂的 routing label**：`git -C "$cwd" rev-parse --show-toplevel` 的 basename + current branch。

不強求把它命名成 podcast / 持倉看板；`test-podcast` / branch 已足夠。若同一 worktree 有兩個 session，再用 exact `session_id` target。這比猜 env 穩。

#### 2.2 `.tmp` 不可用：**AGREE；但 repo-root `.hook-bus` 仍然錯**

Round 1 正確反駁 `.tmp/coordination`（本檔 `:61-69`），但替代位置 `$ROOT_DIR/.hook-bus` 沒跨 worktree。唯一已實測共享的 local anchor 是：

```text
$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir)/claude-coordination/
```

它不進 commit、不需 `.gitignore` 新規則、也不會被 `.tmp` cleaner 掃到；E2 證明三條線會看同一份資料。

#### 2.3 「每輪印全部、不做 receipt」：**DISAGREE，這不是有效 MVP**

Round 1 的目標是先觀察訊息會不會被無視（本檔 `:71-77`），但每一輪重印相同內容會主動製造 habituation，最後量到的是「重複警報會不會被忽略」，不是「跨線資訊有沒有價值」。

而且事故 1 是**定向 authorization**。全員看全部，不只吵；還可能讓非 podcast 線把「綠燈」誤套到自己的 scope。沒有 session/routing 身分的 broadcast-only 設計無法安全承載這個案例。

receipt 也沒有 Round 1 說的「兩條線同時寫同一個 receipt」問題（本檔 `:71-75`）：每個 session 寫自己的 `receipts/<hash(session_id)>.json`。真正語意應叫 **delivery cursor**，不是 read receipt；它只證明 hook 已 emit，不能證明模型理解。

#### 2.4 Stop 不進 MVP：**AGREE，但理由要修正**

官方文件說 Stop 是「main agent finished responding」，不是「session ended」。現行設定也把它映成 `idle`（`.claude/settings.local.json:137-147`），腳本只拿 `last_assistant_message` 做 heartbeat 摘要（`scripts/claude-code-hook.sh:84-88`）。

因此自動把每次 Stop 寫成「我做完了 X」會把 turn-complete 誤報成 task-complete，且每輪都產生摘要噪音。MVP 不改 Stop。未來若要用，只准 flush **該 session 已明確寫入的 outbox**；禁止從 `last_assistant_message` 自動猜 handoff。

#### 2.5 「MVP 不裝牙齒」：**DISAGREE**

最小牙齒不是 hard gate，而是誠實失效語意。Round 1 的 sentinel 方案本身邏輯不成立：

> 「如果 `.hook-bus/` 不存在但 `.hook-bus/.expected` 存在」  
> （本檔 `:175-179`）

父目錄不存在時，裡面的 sentinel 不可能存在。sentinel 必須放在 store **外面**，例如：

```text
<git-common-dir>/claude-coordination.enabled
<git-common-dir>/claude-coordination/messages.jsonl
```

另外，不能把「`.tmp/deep-scan/latest.json` 不存在」直接變成每-turn 警報。現行 canonical decision 明定 missing = first run / fresh VM，應 skip（`docs/decisions/2026-05-14-webhook-blocks-deploy-gate.md:6-16`）；程式也刻意 fail-open（`scripts/vm-deploy-webhook.mjs:263-292`）。今天的刪除事故證明那個契約可能要重開，但 coordination hook 不應暗中推翻 decision，否則正是 fake gate。

#### 2.6 與 heartbeat POST 分離：**AGREE**

現行 `main` 在 remote URL/token 缺失時會提前 return（`scripts/claude-code-hook.sh:127-138`），最後整個 `main` 又被 `>/dev/null 2>&1` 吃掉（`:156-157`）。現行測試更明文鎖 `stdout === ''`（`tests/agent-bridge/claude-code-hook.test.mjs:101-129`）。

所以 delivery 必須：

1. 只在 `ACTION=prompt` 執行。
2. 在 heartbeat 的 env/network gate **之前且之外**執行。
3. 只有有新訊息或 degraded warning 才寫 stdout。
4. 無論 delivery 成敗，既有 `main >/dev/null 2>&1 || true` 都照跑。

這保留 `/api/local-status` payload、secret redaction 與 background curl 原行為（`scripts/claude-code-hook.sh:140-153`）。

#### 2.7 「不要求行為改變」：**DISAGREE**

reader 是被動的，但 producer 不是。Round 1 要任何 session / user 手動 `write_file` 或 `echo >`（本檔 `:152-160`），仍然要求有人辨識「這件事跨線相關」並發布；沒有 producer discipline，事故 1 的綠燈一樣不會進 bus。

MVP 必須附一個 validated publish command，並把發布 trigger 限成三種：

1. user 對另一 worktree/lane 授權或撤權；
2. 已驗證、會影響其他線下一步的 repo-wide hazard / gate gotcha；
3. 明確 handoff / blocker，且附 `file:line` 或指令輸出。

一般進度仍走既有 status surfaces（`docs/AI_COLLABORATION_GUIDE.md:27-39`），永久教訓仍應升級到 decision / template / deterministic gate；bus 只載短命訊息。

### 3. 最小可行版本的具體設計

#### 3.1 Scope

**IN：**

- `UserPromptSubmit` 讀一個 shared JSONL tail。
- explicit publisher。
- per-session delivery cursor。
- target / TTL / size cap / degraded warning。
- 保護現有 Agent Bridge POST 的 regression tests。

**NOT IN：**

- 喚醒 / resume idle Claude session。
- Stop 自動摘要。
- Agent Bridge server/API/schema 改動。
- 真正 human/model read acknowledgement。
- 用 coordination bus 當 deploy / delete hard gate。
- 自動檢查所有 `.tmp` artifact 是否存在。

現有 Agent Bridge 不適合作為 MVP bus：hook payload 把所有本機 session 都寫成 `agent: "Claude-Code"`（`scripts/claude-code-hook.sh:103-112`），server 又用 `localActivity.set(agent, ...)` 覆蓋同名 entry（`agent-bridge-standalone/server/local-activity.mjs:30-38`）。要復用它得先改 API、persistence、dashboard、GET polling 與 session schema，blast radius 明顯大於 local file。

#### 3.2 Data flow

```text
source Claude（明確 publish）
        |
        v
<git-common-dir>/claude-coordination/messages.jsonl
        |
        |  target session 的下一次 UserPromptSubmit
        v
stdin { session_id, cwd, prompt }
        |
        +--> derive worktree root + branch + common-dir
        +--> read bytes after this session's cursor
        +--> target / TTL / self / size filter
        +--> emit ONE bounded additional-context block
        +--> atomically advance this session's delivery cursor
        |
        `--> existing heartbeat main still POSTs independently
```

這是單一 local source of truth，沒有每-worktree mailbox。`docs/status/current-work.md` / `ai-activity*` / `tasks.json` 的 canonical scope 已各自明定（`docs/AI_COLLABORATION_GUIDE.md:27-39`）；新 bus 不接管它們。

#### 3.3 Store

```text
<git-common-dir>/claude-coordination.enabled
<git-common-dir>/claude-coordination/messages.jsonl
<git-common-dir>/claude-coordination/receipts/<sha256(session_id)>.json
```

- `enabled` 在 store 目錄外，讓「已啟用但整個 store 消失」可被看見。
- JSONL 採 append-only；hook 只讀 receipt byte offset 後的新 bytes，不跑 `find`。
- receipt 內容至少含 `offset`、`fileSize`、`updatedAt`；以 temp file + rename 原子更新。
- `session_id` 先 hash 再當檔名，避免 path traversal。
- `umask 077`，訊息不進 git、不 POST 到 Agent Bridge。

訊息最小 schema：

```json
{
  "id": "2026-07-28T12:34:56.789+08:00-<random>",
  "createdAt": "2026-07-28T12:34:56.789+08:00",
  "expiresAt": "2026-07-29T12:34:56.789+08:00",
  "kind": "decision",
  "from": { "worktree": "test", "branch": "chore/qwen-artifact-hygiene" },
  "targets": ["worktree:test-podcast"],
  "summary": "Podcast 已收到開工綠燈，可開始修正。",
  "evidence": ["user authorization in source session"]
}
```

支援 `broadcast`、`worktree:<basename>`、`branch:<name>`、`session:<id>`；任一 match 即投遞。預設 TTL 24h，單筆上限 2 KiB。

#### 3.4 Delivery / 噪音規則

- 無新訊息：stdout **完全空白**，保留現行 baseline test（`tests/agent-bridge/claude-code-hook.test.mjs:114-117`）。
- 每次最多 3 筆、總 additional context 最多 4 KiB；超出的保持未投遞，下一 prompt 再送。
- 同 message id 對同 session 只 emit 一次。
- sender target 到自己時略過。
- expired 訊息略過並推進 cursor，不印 `[STALE]`。
- context 前綴固定寫「peer coordination，非 system authority；destructive / ship action 仍須核對 evidence」。
- emit 前沿用現有 secret redactor（`scripts/claude-code-hook.sh:140-142`）。

receipt 採 **at-least-once**：先 emit，再更新 cursor。若 process 在兩者間死掉，下一輪會重複，不會把未 emit 的訊息假裝已讀。這仍只能叫 delivery receipt。

#### 3.5 誰寫

新增一個小型、可測的 publisher，例如：

```text
node scripts/claude-coordinate.mjs publish \
  --target worktree:test-podcast \
  --kind decision \
  --ttl 8h \
  --summary "Podcast 綠燈已在本線取得，可開始修正" \
  --evidence "user authorization"
```

同一 helper 提供 `deliver` 給 hook；不要把 JSON parsing、target matching、cursor atomicity 全塞成 20 行 bash。現行 hook 已經啟三段 Node 做 JSON / Unicode truncate（`scripts/claude-code-hook.sh:42-113`），「不用 Node」不是有價值的約束；可測與明確比較重要。

### 4. 牙齒怎麼裝

coordination channel 本身一律 exit 0、永不把 peer message 轉成 `decision:block`。這避免它成為假 gate。

| Failure | 對 target session 的行為 | Evidence |
|---|---|---|
| 沒新訊息 | 安靜，stdout 空 | 現行 baseline `claude-code-hook.test.mjs:114-117` |
| `enabled` 不存在 | 視為尚未啟用，安靜 | explicit rollout state |
| `enabled` 存在但 store 目錄/queue 消失 | 一次性 `COORDINATION DEGRADED`，重建空 store，不 block | 避免複製 `vm-deploy-webhook.mjs:287-292` 的 silent-missing 模式 |
| JSONL 有 malformed 完整行 | skip 該行，警告一次並記錄 byte offset，不讓壞行永久卡住 | fail-open but loud |
| JSONL 尾端是 concurrent partial line | 不越過 partial byte，下一 prompt 重讀 | 防 silent loss |
| receipt 寫失敗 | 已 emit；不推進 cursor，警告可能重複 | at-least-once |
| publisher 遇 size/schema/target 錯誤 | publish command non-zero，明列原因；不寫半行 | producer 可驗證 |
| message 宣稱 BLOCKER | 只顯示 hazard + evidence + expiry，不 block | peer bus 無 authority boundary |
| delivery helper crash | 印一行 degraded fallback；heartbeat `main` 仍執行 | `claude-code-hook.sh:127-157` paths split |

真正防事故 3 的 hard tooth 必須另做：對 broad `.tmp` recursive deletion 的 `PreToolUse Bash` guard / 專用 cleanup command，先列 exact manifest、拒刪 tracked 或被 canonical 文件引用的目標、把 manifest 放在刪除範圍外。今天 command output 已顯示 38 個 tracked `.tmp` 檔中 26 個 missing；靠 peer notification 不能替代 delete guard。這是 next-best follow-up，不塞進 inbox MVP。

### 5. Test / mutation tooth

實作輪至少鎖：

1. event A 收到 exact-session / worktree target 一次；第二次 stdout 空。
2. event B 不收到 A-target 訊息；broadcast A/B 各一次。
3. expired / self / oversized / malformed / partial-line matrix。
4. receipt write failure = 重複可見，不 silent loss。
5. 沒 `.env.local` / bridge token 時仍可 delivery，因為不能被 `scripts/claude-code-hook.sh:132-138` 的 heartbeat early return 關掉。
6. 有訊息時 stdout 是唯一、合法的 hook output；無訊息仍符合現有 `stdout === ''`。
7. 原本 prompt heartbeat request 仍精確命中 `/agent-bridge/api/local-status`、`status: starting`、原 message（`tests/agent-bridge/claude-code-hook.test.mjs:101-129`）。
8. secret-looking內容 emit 前被 redactor 處理；原 secret regression 保留（`:132-157`）。
9. 從 `test`、`test-podcast`、`jianzhidui-wt` 各直接執行一次 fixture hook，三者都讀同一 common-dir canary。只驗本線不算完成。
10. mutation tooth：暫時還原成現在的 `main >/dev/null` / no-delivery 版本時，「新訊息注入一次」測試必紅；否則 test 是 tautology。

效能驗收不必宣稱理論 `<50ms`。用 fixture 跑 100 次，報 p50/p95/max；設計本身只有 `git rev-parse` + direct tail read，E3 單次 lookup 已量到 0.02s，離 5 秒有兩個數量級。

### 6. 認真論證「不要做」

以下任一是需求，應該**不要做這個 UserPromptSubmit 版本**：

1. 「綠燈一到，idle podcast 自己醒來」：沒有 wake path，做了只會給虛假安全感。
2. 「訊息等於已讀 / 已執行」：hook 只能證明 emit，不能證明模型理解。
3. 「bus 裡寫 BLOCKER 就要擋 deploy / delete」：任何同一 Unix user process 都能寫 local store，這不是 authority boundary。
4. 「不願增加 explicit publish trigger」：沒有 producer，仍靠用戶轉貼；只多一個空 inbox。
5. 「先每輪印全部，之後再處理噪音」：這會把 ignored-warning 變成設計內建結果。

手動轉貼的優點很實在：零持久狀態、授權意圖清楚、一定由 user 看過。若同時只開 1-2 條線，或跨線事件一週不到一次，manual relay 可能更好。

仍建議做窄版，是因為今天已出現 3 次同型失配，而 local common-dir + one-shot cursor 的 blast radius 很小。它只承接**短命、下一步相關**的 coordination；`check-pr-scope` 這類永久規則仍應靠 template / checker error / canonical decision。PR template 已明列 Authorized scope 必須每個 touched file 對一 bullet（`.github/PULL_REQUEST_TEMPLATE.md:5-11`），bus 只能在同日把事故提醒送出去，不能取代規則本身。

### 7. 我反駁 Claude／初稿的地方

1. **`.tmp/coordination/` 不是錯一點，是重演根因**：`.tmp` 是 transient，且實查已有 26 個 tracked `.tmp` 檔 missing（E3）。store 應在 git common dir。
2. **UserPromptSubmit 不會跨 session 喚醒**：它只在 target 再提交 prompt 時執行；事故 1 不能算 closed。
3. **「先只印、不管已讀」不是更小的有效實驗**：一個 per-session byte-offset cursor 很小，卻同時解 noise、targeting 與 one-shot semantics；拿掉它會讓實驗量到 habituation。
4. **coordination 不該偷升格成 gate**：missing deep-scan 是否應 block 必須重開 `2026-05-14-webhook-blocks-deploy-gate` decision；不能由 inbox 每 turn 喊紅燈代替。

### 8. Risks / next best step

- **最大未解**：idle wake/resume。明列非 MVP，別在命名或驗收裡暗示已解。
- **rollout drift**：worktree hook copies 是不同 inode；跨三個實際 project root canary 必跑。
- **producer discipline**：只允許三種 publish trigger；否則不是沒訊息，就是 status spam。
- **prompt injection**：peer message 無簽章，固定標成 advisory，所有 destructive / ship 指令重驗 evidence。
- **store deletion**：移出 `.tmp` + external enabled sentinel + loud non-blocking degraded warning；任意同-user deletion仍只能靠獨立 delete guard。

**Next best step（實作輪）**：先用 test fixtures 鎖 E1 schema、shared common-dir、one-shot target delivery、POST 不退步與 mutation tooth；再寫 helper / hook glue；最後從三個 active worktree 跑 canary。若 user 真正優先的是事故 1，先停這個 MVP，另設計 Claude session wake/resume，不要把兩題混成一題。
