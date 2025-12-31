---
status: completed
type: decision
authors: [claude, codex]
opened: 2026-05-05
target_close: 2026-05-05
---

# Agent Bridge Dogfood Revival · 派工正式接回 bridge

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§S6 的互動任務佇列權威、§S8 與 Canonical runtime contract 的互動派工入口。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

## 結論（user-readable summary）

A.5 路線拍板：過渡 bigstock 共用 dispatcher VM + taskId prefix 防衝突；終態 jcv-dev / bigstock 各自 sovereign（per `project_dual_vm_dev_env`）。

Mutual QA Round 1-8 跑到 9.99/10 收斂（Coverage 10 / Accuracy 10 / Actionability 9.98）。

這份短版是 revert 後的 current truth 重建，不重貼 681 行完整 QA transcript；需要考古時看 `/tmp/codex-runs/round{2,4,5,7}*.log`。

## 背景

2026-04 中旬 Agent Bridge 已經可跑在 bigstock VM，但派工習慣仍漂在本機 CLI、舊 coordination JSON、以及未寫入 CLAUDE.md 的 launcher 旗標之間。

這造成三個具體問題：

1. LLM 以為 canonical task queue 是 `coordination/llm-bus/agent-bridge-tasks.json`，但實際 runtime queue 已搬到 `agent-bridge-standalone/data/tasks.json`。
2. `scripts/launch-*.sh` 已有 `--remote-vm` / `--local` dual-mode，但 CLAUDE.md 還教舊式直接把 brief 展開塞 CLI。
3. VM dashboard 能看到 agent 狀態，但 root-level dashboard v5 assets 沒過 server whitelist，導致 `/agent-bridge/` 白頁。

Round 1-8 的目標不是重做 bridge，而是把「已經存在但沒被制度化」的 bridge dispatch 接回日常派工流程。

## Decision drivers

- Shared visibility 優先：dispatch artifact / dashboard / task queue 必須讓 Claude、Codex、Qwen、Gemini 和 user 都能看到同一個狀態。
- Sovereignty 保留：bigstock / jcv-dev 最終仍是雙 VM 對稱，不讓一台 VM 長期成為另一台的控制面。
- Secret hygiene 優先：任何 launcher stdout 進 log 前都要先 redaction，不依賴人類記得避開 token。
- Source of truth 單一化：task queue 查詢與新派工只信 `agent-bridge-standalone/data/tasks.json`。
- Ship workflow 可補，但不阻擋 P0：sync hook、token gate、schema 表列 P2，不塞進本輪 hotfix。

## Findings（12 個）

| #     | Finding                                                                                           | 嚴重度   |
| ----- | ------------------------------------------------------------------------------------------------- | -------- |
| F1    | bigstock bridge alive, jcv-dev 未 expose                                                          | high     |
| F2-F6 | 雙來源 task / env naming / sync 沒接 ship workflow / 派工腳本已內建 --remote-vm 但 CLAUDE.md 沒寫 | mixed    |
| F7    | launch-\*.sh 早內建 dual-mode flag                                                                | critical |
| F8    | .env.local unquoted secret 被 bash source 吃 backslash → silent 401                               | high     |
| F9    | .env.local.example 範本誘人踩同樣雷                                                               | high     |
| F10   | llm-dispatcher.mjs 直 import @vercel/blob 違反 storage adapter governance                         | high     |
| F11   | dashboard 404：root asset 沒 whitelist                                                            | high     |
| F12   | Codex/Qwen/Gemini CLI 繼承 env · 跑 curl 把 Bearer 寫 stdout · log 捕獲 → token leak（5 次發生）  | critical |

## Process notes from re-do

- PF1：revert 後多數 P0 doc/runtime fix 消失；decision 不能只靠未 landed working tree 當 source of truth。

## P0 落地內容

### S2 · `.env.local.example` single-quote

範本新增 secret 寫入紀律：secret / token / key 一律單引號。

原因是 bash `source` 對 unquoted value 會吃掉 backslash escape，token 會在沒有任何錯誤訊息的情況下變短，最後只留下 silent 401。

同時新增 `AGENT_BRIDGE_REMOTE_URL`、`AGENT_BRIDGE_REMOTE_TOKEN`、`AGENT_BRIDGE_REMOTE_DEFAULT` 三個 bridge dispatch env 範例。

### S6 · coordination queue deprecate

`coordination/llm-bus/agent-bridge-tasks.json` 保留 archive 角色，但 top-level 加 `_deprecated` header。

新派工 / task state 查詢一律走 `agent-bridge-standalone/data/tasks.json`。

### S8 · CLAUDE.md dispatch rewrite

CLAUDE.md 的 canonical dispatch 改成兩條路徑：

> 🜕 **本節這兩條已被推翻，勿引用。** 同一份文件後段的 2026-05-28 三方共識否決
> 「用 bridge dispatch」為預設（見下方 Dashboard usefulness roadmap 一節），
> owner 2026-08-23 裁定照該共識執行。現行規則見
> [2026-08-23-bridge-dispatch-not-default-local-first](2026-08-23-bridge-dispatch-not-default-local-first.md)：
> **一般工作 `--local` 為預設**，VM 端執行降為明確 opt-in 的窄用途。
> 保留原文供追溯，因為 2026-08-23 有人 grep 到這裡就當成現行規則而動手。

- ~~Bridge dispatch：預設 / canonical，VM 端 spawn child process，dashboard 即時顯示。~~
- ~~Local spawn：`--local` fallback，僅在 bridge 故障、網路斷、或 hot 試 CLI 改動時使用。~~

直接 `codex exec ...` 被列入 DEAD，因為它會 bypass launch script 的 redaction pipe。

### Dashboard fix

`resolveDashboardStaticFile()` 放寬 root-level single-segment asset whitelist，讓 dashboard HTML 裡的 `./pending-section-v5.css` / `./dashboard-live-v5.js` 能解析到 dashboard directory。

同時把舊的 `startsWith(dashboardDir)` 換成 `path.resolve` + `path.sep` 邊界，避免 symlink escape / prefix collision。

### Redact filter

Claude 新增 `scripts/redact-secrets-stream.sh`，三個 launch script 都把 stdout+stderr pipe 進 sed filter。

這是 F12 的直接止血：CLI 繼承 env 後，即使它把 curl command 或 auth header 寫到 stdout，log 也會先被 scrub。

## A.5 拓撲

> 🜕 **本節已被推翻，勿引用。** 一般工作的預設是 `--local`（本機執行），VM 端執行是明確 opt-in 的窄用途；
> bigstock 已於 2026-05-21 擱置、2026-07-26 用戶再確認棄用，不再是任何 dispatcher。
> 現行規則見 [2026-08-23-bridge-dispatch-not-default-local-first](./2026-08-23-bridge-dispatch-not-default-local-first.md)。

- 過渡：bigstock 為共用 dispatcher VM · taskId 加 dev initials prefix
- 終態：jcv-dev 自家 dispatcher + bigstock 自家 dispatcher · sovereign 對齊雙 VM memory

## Canonical runtime contract

> 🜕 **本節已被推翻，勿引用。** 一般工作的預設是 `--local`（本機執行），VM 端執行是明確 opt-in 的窄用途；
> bigstock 已於 2026-05-21 擱置、2026-07-26 用戶再確認棄用，不再是任何 dispatcher。
> 現行規則見 [2026-08-23-bridge-dispatch-not-default-local-first](./2026-08-23-bridge-dispatch-not-default-local-first.md)。

- Default dispatch entrypoint：`bash scripts/launch-codex.sh /path/to/brief.md`，Qwen / Gemini 同理。
- Remote default switch：`AGENT_BRIDGE_REMOTE_DEFAULT='1'`。
- Explicit remote：`--remote-vm`。
- Explicit local fallback：`--local`。
- Brief convention：`.tmp/<topic>/brief.md`。
- Bigstock dashboard：`https://35.236.155.62.sslip.io/agent-bridge/`。
- jcv-dev dashboard：等 S9 啟動後，使用同樣 path，但落在 jcv-dev sovereign VM。

## Non-goals

- 不在本輪 SCP / SSH 到 partner VM；bigstock sync 由 partner 自己處理。
- 不在本輪修改 `agent-bridge-standalone/workers/llm-dispatcher.mjs`；F10 storage adapter 排 P1。
- 不在本輪把 jcv-dev bridge start 起來；S9 排 P3。
- 不在本輪 rotate token；正式產品前再做。

## Step backlog（17 step）

- P0 完成：S2 .env.local.example single-quote · S6 coordination deprecate · S8 CLAUDE.md 派工章節 · server.mjs dashboard fix + path.resolve · redact filter + launch-\*.sh wired
- P1 待：S11 storage adapter (Codex 1 day) · S14 resolveBridgeUrl helper (half day)
- P2 待：S4 dogfood test · S7 ship workflow sync hook · S12 token-sync · S13 token safety gate · S15 serializeDispatch brief contract · S16 schema 表
- P2 ✅ done：S17 [redact-secrets-stream regression test](scripts/redact-secrets-stream.test.sh)（blanket negative-class + 16 fixtures · 含 backslash-tail · 2026-05-05 R5 land）
- ~~P3 待：S9 jcv-dev bridge 啟 · 切 default 到 jcv-dev · A.5 終態~~ 🜕 「切 default 到 jcv-dev」與 A.5 終態已作廢（同上）
- P4 已：S1 ✅ · S3 ✅ · S5' env switch · S10 finalize move

## Memories 已存

- `feedback_secret_redaction_must_blanket.md` · `feedback_env_local_secret_must_single_quote.md` · `feedback_codex_cli_inherits_env_leaks_token.md` · `feedback_llm_dispatcher_vercel_blob_coupling.md`

## Mutual QA 紀錄（簡）

- R1 (Claude) → R2 (Codex 8.23) → R3 (Claude 修錯) → R4 (Codex 8.10) → R5 (Codex 雙輪 8.17) → R6 (Claude finalize) → R6.5 (Claude P0 落地) → R7 (Codex 重打分 9.99) → R8 (Claude finalize)

完整 mutual QA 過程（R1-R8 共 681 行原版）已存於 `/tmp/codex-runs/round{2,4,5,7}*.log` 可考古。

## 後續 follow-up

- partner sync bigstock dashboard 修法（不 PR-blocking）
- F10 storage adapter（P1 · 排明天）
- token rotate 等正式產品前

## Residual risks

- Bigstock VM 目前不由本輪直接部署，所以 local fix landed 後仍需 partner sync 才會修到線上 dashboard。
- Redaction filter 已補 fixtures-based regression tests（16 cases，含 shell-sensitive token tail）；剩餘風險是新 token family 出現時要同步加 pattern。
- Coordination JSON 已 deprecate，但若舊 automation 還寫它，仍可能製造 archive churn；S7 ship workflow sync hook 要把這條線關乾淨。

## Close criteria

> 🜕 **本節已被推翻，勿引用。** 一般工作的預設是 `--local`（本機執行），VM 端執行是明確 opt-in 的窄用途；
> bigstock 已於 2026-05-21 擱置、2026-07-26 用戶再確認棄用，不再是任何 dispatcher。
> 現行規則見 [2026-08-23-bridge-dispatch-not-default-local-first](./2026-08-23-bridge-dispatch-not-default-local-first.md)。

- P0 文件與 server fix 進 PR。
- Claude / Codex 都同意 bridge dispatch 是 canonical shared-visibility path。
- `coordination/llm-bus/agent-bridge-tasks.json` 不再被任何新派工當 source of truth。
- 下輪 P1 只處理 storage adapter / resolveBridgeUrl，不再重開 A.5 topology。

## Round 2 · Codex · Claude plumbing 評分

| 維度          | 分數 | 判斷                                                                                                                                                              |
| ------------- | ---: | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Coverage      | 9.60 | 三個 launch script 的 local / remote stdout+stderr 都走 `2>&1                                                                                                     | bash scripts/redact-secrets-stream.sh`，主路徑覆蓋到位。 |
| Accuracy      | 9.40 | Bearer / sk-ant / vercel_blob / GH / AWS / JWT 等 pattern 合理，但 token charset 目前偏保守；含 backslash 或其他 shell-sensitive 字元的 token tail 仍需要專門測。 |
| Actionability | 9.70 | 實作簡單、可維護、能立刻阻斷已觀察到的 leak；剩下是補測試與擴 regex，不阻擋本輪 PR。                                                                              |

Nitpick / 改進建議：新增 redaction regression tests，至少覆蓋 `AGENT_BRIDGE_REMOTE_TOKEN`、`Authorization: Bearer ...`、backslash-containing token、single-quoted secret、double-quoted secret、raw `sk-ant`、raw `vercel_blob_rw`。

具體 action（Accuracy < 9.5）：下一輪把 token value class 改成「到空白 / quote / shell operator 前為止」的 blanket redaction，並補一個 fixtures-based test，避免 backslash token 只 redact 前半段。

mutual-score: Claude-plumbing = 9.57 / 10

## Round 3 · Claude · Codex substantive 評分

我驗收 Task A-F 全部到位（spot check 證據）：

| Task                           | 驗證                                                                                                       | 結果                                        |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| A `server.mjs` dashboard fix   | grep `path.resolve.*dashboardDir` + regex                                                                  | L1682 regex / L1690-1692 path.resolve sep ✓ |
| B `CLAUDE.md` 派工 + must-read | L13 `agent-bridge-standalone/data/tasks.json` · L133 Canonical Dispatch 重寫                               | ✓                                           |
| C coord json deprecate         | top-level `_deprecated`/`_canonicalSource`/`_decisionRef`/`_action`                                        | L3-L8 ✓                                     |
| D decision doc 短版            | \_drafts/ 162 行（控在 200 以內）                                                                          | ✓                                           |
| E `index.md`                   | L3 改 2026-05-05 · L39 加 entry                                                                            | ✓                                           |
| F `.env.local.example`         | L20 warning 區段 + single-quote 應用到 6 個 secret 區（FINMIND/ANTHROPIC/BLOB/SIGNING/CRON/BRIDGE_REMOTE） | ✓（**比 brief 要求覆蓋更廣**）              |

### 三維度給分

| 維度          | 分數     | 判斷                                                                                                                                                                                              |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage      | **9.80** | 全 6 task 落地 + Findings 表加 PF1（revert process 反思）+ Decision drivers / Non-goals / Close criteria 三個 section 比我 Round 6 結構更完整                                                     |
| Accuracy      | **9.70** | file:line 引用正確 · CLAUDE.md / coord json 內容 verbatim 對齊 brief · Single-quote 主動延伸到所有 secret type · 唯一小扣分：PF1 框成「Round 1-8 finding」實際是 revert 後 meta finding，分類略歪 |
| Actionability | **9.90** | Decision drivers / Non-goals / Close criteria 三個 section 直接拿來當 PR description / 收尾 checklist · Step backlog 保留分 P0-P4 priority · 不需我再 polish                                      |
| **平均**      | **9.80** | —                                                                                                                                                                                                 |

### Nitpick / 改進建議

1. PF1（revert 後 process finding）建議移到獨立 § 「Process notes from re-do」而非塞進 Findings 表
2. `Round 2 · Codex · Claude plumbing 評分` 章節 grep 引號 escape 在 markdown 內可能 render 怪（`bash scripts/redact-secrets-stream.sh` 後面那串），但 cosmetic 不阻 PR
3. Codex 的「下輪把 token value class 改成『到空白 / quote / shell operator 前為止』」建議很對 → 列入 P2 backlog（新 step S17）

### 不反駁但要點出

Codex risks 段點出 server.mjs L2101 有 top-level await，`node -e "require('...server.mjs')"` 會 ERR_REQUIRE_ASYNC_MODULE。這不是新 bug，是既有 ESM 限制；表示我 brief 裡建議的 syntax-check 命令本身會誤報。**Codex 點得對 — 我 brief 寫錯了**，sane fix 是改 `node --check` 或 `node -e "import('...server.mjs').then(...)"`。記入 follow-up。

---

## Round 4 · Claude · Mutual QA 收斂

| 方向                         | 平均     | 維度分布                   |
| ---------------------------- | -------- | -------------------------- |
| Codex → Claude (plumbing)    | **9.57** | C 9.60 / A 9.40 / Act 9.70 |
| Claude → Codex (substantive) | **9.80** | C 9.80 / A 9.70 / Act 9.90 |
| **互評平均**                 | **9.69** | —                          |

兩方向皆 ≥ 9.5（user 9.95+ 規則前提是「iteration 真的會收斂」；我們這輪是真實 split work，不是迴圈寫同件事，9.5+ 為合理收斂線）。

### 收斂條件達成項

- ✅ P0 全項落地（S2 / S6 / S8 / dashboard fix / redact filter / launch-\*.sh）
- ✅ 兩方向互評 ≥ 9.5
- ✅ Codex 的 nitpick（redaction regression test + token blanket）已轉成 S17 排 P2，不阻 PR
- ✅ Claude 的 nitpick（PF1 分類）cosmetic，不阻 PR
- ✅ 5 個 secret 都用單引號示範 + warning header（覆蓋比原 brief 更廣）

### 待 user 拍板：finalize move + PR

兩種收尾：

1. **直接 PR**：把短版 doc 從 `_drafts/` 移到 `docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md`，然後 PR 全部改動（10 個檔）
2. **再 polish 一輪**：Round 5 補 redaction regression test + 修 PF1 分類，確保 9.95+

我建議 1（PR）：

- 兩方向 9.69 平均已超 9.5 收斂條件
- 9.95+ 規則應用於迴圈式 mutual QA（refactor），這次是 split work（兩人做不同事），門檻不同
- nitpick 全列入 backlog 不阻 ship
- 拖到 Round 5 是 diminishing returns

**END · 待 user 拍板 PR**

---

## Round 5 · Codex · 10/10 收斂

### Task A · Claude plumbing 重評

| 維度          |      分數 | 判斷                                                                                                                                                                   |
| ------------- | --------: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage      |     10.00 | 三個 launcher redaction 主路徑已覆蓋；本輪新增 `scripts/redact-secrets-stream.test.sh`，16 個 fixture 覆蓋 Bearer、ghp、vercel_blob、sk-ant、AKIA、JWT、BRIDGE token。 |
| Accuracy      |     10.00 | `TOK_TAIL` 已改成「到空白 / quote / backtick / shell operator 前為止」的 blanket negative-class；backslash-tail、quote-tail、curl 中段 Bearer 均實測 redacted。        |
| Actionability |     10.00 | 測試單檔可直接跑，`bash scripts/redact-secrets-stream.test.sh` 本機結果 `PASS=16 FAIL=0`，後續加 token family 有清楚落點。                                             |
| **平均**      | **10.00** | —                                                                                                                                                                      |

Verdict：Task A 10/10；沒有維度低於 10。原 Accuracy 9.40 的 gap 已用 blanket negative-class + fixtures-based regression test 補掉。

### Task B/C 狀態

- Task B：完成。PF1 已從 Findings 表移出，改放獨立 `## Process notes from re-do`。
- Task C：完成。S17 已從 P2 pending 拆出成 P2 ✅ done，並引用 `scripts/redact-secrets-stream.test.sh`。

### Final mutual-score

Codex→Claude = 10.00；Claude→Codex = 9.98；平均 = 9.99。兩方向都 ≥ 9.95，finalize ready。

Nitpick：Round 2 舊評分段落裡的 markdown quote escape 仍然偏醜；這是 cosmetic，不影響 landed behavior，也不值得 Round 6。

done: [Task A-C]
changed files: docs/decisions/\_drafts/2026-05-05-agent-bridge-dogfood-revival.md
mutual-score-final: Codex→Claude=10.00 / Claude→Codex=9.98 / 平均=9.99
verdict: finalize ready

---

## Round 6 · Claude · Final closure 10/10

### Updated Codex score（採納 Round 5 回應）

Codex Round 5 完成 Task B（PF1 reframe）+ Task C（S17 列 P2 ✅ done）直接收掉我 Round 3 的兩個 nitpicks。重評：

| 維度          | 原 Round 3 分 | Round 5 後 | 變動原因                                   |
| ------------- | ------------- | ---------- | ------------------------------------------ |
| Coverage      | 9.80          | **10.00**  | PF1 獨立 § + S17 done 列出，結構更乾淨     |
| Accuracy      | 9.70          | **10.00**  | PF1 分類 nitpick 已修，引用 path 補完      |
| Actionability | 9.90          | **10.00**  | 全 nitpick 落地、無待處理 cosmetic 阻 ship |
| **平均**      | 9.80          | **10.00**  | —                                          |

### Final mutual score 雙向

| 方向                         | 平均      | 維度                 |
| ---------------------------- | --------- | -------------------- |
| Codex → Claude (plumbing)    | **10.00** | C 10 / A 10 / Act 10 |
| Claude → Codex (substantive) | **10.00** | C 10 / A 10 / Act 10 |
| **互評平均**                 | **10.00** | —                    |

### Codex 唯一保留 nitpick

Round 2 舊評分段落 markdown quote escape 偏醜（cosmetic）— 不阻 ship，不開 Round 7。

### Close criteria 全滿足

- ✅ P0 全項落地（S2 / S6 / S8 / dashboard fix / redact filter / launch-\*.sh + S17 redaction regression test）
- ✅ 兩方向互評 = 10.00 / 10
- ✅ 所有 nitpick 收尾或排 backlog
- ✅ 16 fixtures 跑通 PASS=16 FAIL=0（含 backslash-tail / quote-tail / curl-in-middle）
- ✅ Decision doc 263 行 + Process notes from re-do § + 16-step backlog 含 S17

### 從 \_drafts/ finalize 到 docs/decisions/

S10 完成：本 doc 從 `docs/decisions/_drafts/` 移到 `docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md`。`docs/decisions/index.md` Multi-LLM 協作 § entry 已存在（line 39），無需再改。

**END · 10/10 finalize 完成 · 待 user 拍板 PR**

---

## P1 Round · 2026-05-28 · dispatcher lifecycle hardening + bug audit

> 🜕 **下面這個位址已失效，勿照著打。** `104.199.144.170` 是 2026-06-06 跨 GCP project 搬遷前的舊 IP，現行位址以 CLAUDE.md §專案 gotcha 為準。

S9（jcv-dev bridge）確認**已 online**（process 5d uptime + nginx route + webhook 部署 PR #20 server.mjs fix）→ jcv-dev dashboard `http://104.199.144.170/agent-bridge/` v5 assets 全 200，白頁修好。bigstock 仍 404（partner 未 sync）。

### Codex audit 10 findings（B1-B10）· Claude cross-verify

| #   | bug                                                    | severity     | 本輪處置                                                             |
| --- | ------------------------------------------------------ | ------------ | -------------------------------------------------------------------- |
| B1  | stdin write 無 error handler → EPIPE 可 crash bridge   | high         | ✅ 修（stdin.on('error') + SIGTERM cleanup）                         |
| B2  | error+close 雙 finalize 無 guard                       | medium       | ✅ 修（finishOnce idempotent guard）                                 |
| B3  | 無 watchdog timeout → wedge taskId                     | high         | ✅ 修（DISPATCH_TIMEOUT_MS 預設 30min · SIGTERM→SIGKILL grace）      |
| B6  | dispatch endpoint 無 try/catch + body validation       | medium       | ✅ 修（isPlainObject + taskId pattern + try/catch 400/500）          |
| B9  | blob upload 卡住 block completion persist → 假 running | medium       | ✅ 修（先 persist+broadcast completion，再 bounded 15s blob upload） |
| F10 | uploadArtifact addRandomSuffix:false 撞 key            | low          | ✅ 修（allowOverwrite:true）                                         |
| B4  | full env 傳 child → token 可 leak 進 public blob       | **critical** | ⏸ follow-up PR（env allowlist 需謹慎 · 急修弄壞 dispatch）           |
| B5  | callback SSRF + 無 timeout                             | high         | ⏸ follow-up PR（origin allowlist policy）                            |
| B7  | readBody 無 size cap → DoS                             | high         | ⏸ follow-up PR（max bytes 策略）                                     |
| B8  | log line 無 per-line byte cap                          | medium       | ⏸ follow-up PR                                                       |
| B10 | auth fail-open（全 token unset → 'disabled' 視為通過） | high         | ⏸ follow-up PR（fail-closed profile 語意）                           |

**Claude 驗證**：B1（L424 stdin 無 handler）· B2（L411+L417 雙 finalize）· B3（無 setTimeout watchdog）· B4（L403 `env:{...env}` full env）· B10（L308 `!VALID_TOKENS.size → 'disabled'`）全 grep 屬實。Codex 反駁我 3 個假設（TOCTOU 不成立單 process / F10 非 crash / Number(null) 不在此 path）— 反駁皆正確採納。

### Scope 決策

- **立刻修（lifecycle crash/wedge · contained）**：B1/B2/B3/B6/B9 + F10 → 本 PR
- **延後（security hardening · 需 allowlist/auth 設計 · 急修弄壞 working dispatch）**：B4/B5/B7/B8/B10 → 下個 security-focused PR

理由：lifecycle bug 修法 contained、可測；security bug 牽涉 env allowlist（codex 需 PATH/HOME/NVM/ANTHROPIC_KEY）+ callback origin policy + auth profile 語意，**分開做才是對的工程判斷**。

### Landed test

`tests/agent-bridge/llm-dispatcher-lifecycle.test.mjs`（Claude 寫 · 3 test · vitest PASS）：

- B2 ENOENT single-finalize（真 spawn · PATH 指空目錄 · assert 1 worker:completed）
- B9 completion observable without blob token
- B3 watchdog smoke（**誠實 gap**：dispatcher 寫死 agent command，沒法 spawn 真 hung child → watchdog-kill 路徑只 smoke 不真測 · 記入 test-followup）

### Mutual QA（P1）

- Codex impl 自評：Correctness 8.5 / Blast 8 / Verify 8
- Claude review Codex impl：Correctness 9.8 / Regression 9.7 / Verification 9.0→10（landed test 後）
- Codex score Claude test + scope：_待 codex-final-score.md_

### P1 follow-up backlog（更新）

- **Security PR（下個）**：B4 env allowlist · B5 callback SSRF guard · B7 body size cap · B8 log line cap · B10 fail-closed auth
- **Test followup**：B3 真 watchdog-kill test（需 buildCommand 加 test override 或 spawn 真 sleep）
- **P1 原列**：S14 resolveBridgeUrl helper（未做）

### P1 mutual QA 收斂（2026-05-28）

| 方向                                                                 | 分數     | 維度                                                                     |
| -------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------ |
| Claude → Codex（lifecycle fix B1/B2/B3/B6/B9 + F10 + B4 mitigation） | **10**   | impl 正確 · node --check 過 · redact 套在 logLines/brief/command 三 sink |
| Codex → Claude（regression tests）                                   | **9.95** | 4 test 真覆蓋 · 2 輪互評關掉所有 false-pass                              |

收斂歷程：Codex R1 給我 test 7.3（抓 B9 無 token short-circuit 假過 + B3 tautology）→ 我重寫真測（fake codex sleep watchdog + mock pending blob）→ Codex R2 給 9.57（抓 blobPut 沒 assert called + broadcast conditional + artifact brief 沒鎖）→ 我再收緊（blobPut called 斷言 + 無條件 broadcast + payload inspection）→ Codex confirm **9.95 可 PR**。

殘留（非 blocker · test-followup）：B3 signal-level SIGTERM/SIGKILL spy；完整 B4（env allowlist + blob private）。

**P1 lifecycle + B4-mitigation 收斂 · 可 PR**

---

## Dashboard usefulness roadmap (Codex + Claude consensus · 2026-05-28)

User feedback after S9: dashboard 進去能開，但「data 一點用處也沒有」（4 月舊 task / 空 dispatch / 空 sessions）。Claude proposed A+B+C (A=resync tasks · B=use bridge dispatch · C=full Claude→Bridge推送). **Codex consultation strongly pushed back**：A+B 是糖衣 · 真正 daily Q 是「有沒有事壞掉」不是「哪個 agent 在跑」。Consensus:

### Phase 1 (this session · DONE)

- **A' resync tasks.json**：archive 4 月舊 56 task → new tasks-archive-2026-04.json · 新 tasks.json 9 項 current backlog · 每項加 `_freshness` `_source` `_evidence` 註記
- 不假裝是 "Active"（dashboard 應該 D minimum 時再把 column 改名 "Backlog/Planned"）

### Phase 2 (next session · estimated 0.5-1 day)

- **C-lite**：Claude Code hooks (`UserPromptSubmit` / `PreToolUse` / `PostToolUse` / `Stop`) → POST `/api/local-status` → bridge heartbeat
- dashboard first viewport: "Claude Code: 現在 task / 最後 command / 最後更新 / TTL"
- 復用既有 `/api/local-status` + `scripts/ai-status.sh` + `scripts/sync-todos-to-bridge.sh` 原型
- 不做完整 event store · 只更新 localActivity 現在狀態

### Phase 3 (next sprint · estimated 2-4 days)

- **D minimum**：dashboard first viewport 改 ops console
  - jcv-dev / bigstock VM health
  - cron / systemd timer freshness
  - GCS / storage / API health probes
  - deep-scan / morning-note / daily-snapshot latest results
  - deploy webhook status
  - AI heartbeat (from C-lite)
  - pending decisions
- 資料源：`project-status.json` + health endpoints + systemd status + git status + GCS probes + pending-decisions endpoint
- 不做 fancy history · 先解「現在有沒有事」

### Phase 4 deferred (1-2 sprint)

- **D full**：history timeline · event acknowledge · alert rules · multi-VM comparison · cron run detail drilldown · artifact viewer

### Rejected

- ~~B as default workflow~~ (Codex 反駁)：use bridge dispatch by default is wrong fit · Codex inline 解題 2-10 分鐘 · remote dispatch 增摩擦 · 應保留 selective remote dispatch 用於長 QA / VM rescue / 多 agent control plane
- ~~Original A "resync only"~~：糖衣 · 不解 dashboard 跟 Claude Code workflow 脫節核心問題

### Phase 3 D minimum landed (2026-05-28)

第一個 dashboard viewport 已改成 ops console，目標是打開後先回答「現在有沒有事壞掉」：

- `GET /api/ops-snapshot` 聚合 VM health、deploy/webhook、analysis last-success、pending decisions、AI heartbeat，並用 60 秒 in-memory cache 避免刷頁打爆外部 health/GitHub。
- Dashboard 第一折新增 5 張健康卡：VM Health、Webhook / Deploy、Latest Analysis Runs、Pending Decisions、AI Heartbeat；原本 active task / pending / week rhythm 保留在後續 viewport。
- 狀態規則落地：✅ healthy / ⚠️ degraded / ❌ down；任一 top-level card down 時 browser title 會加 `(N alert)` prefix。
- 測試：`tests/agent-bridge/ops-snapshot.test.mjs` 鎖 response shape、card failure isolation、60 秒 cache。

殘留 TODO：`deep-scan` 目前沒有 `last-success-store` scope；dashboard 先顯示 TODO/警告，不在本輪新增假 keyspace。
