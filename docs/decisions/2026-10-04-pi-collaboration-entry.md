# 協作入口：GPT 經 pi 唯讀交叉確認；Claude 就是 Claude Code；查碼走 codebase-memory 並核對盲點

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§1 的 MCP pi 必問、唯讀／無 CLI 與舊 launcher 派工入口；§4 對應落點。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- **日期**：2026-10-04(Sun)
- **狀態**：Adopted（test-7b R5、test-c1 R5b／R7 簽；Codex R6 同意三件並給兩處修字，照其原文套用；PR 複審逐字核對）
- **來源**：本人 2026-10-04 指示：「接上pi吧，讓chatgpt跟codex協調語意跟邏輯，你這邊接上cladue / 程式碼與除錯則用codebase-memory-mcp」；後續選「不經 pi，Claude 就是我」；「跟另一個對話也叫他這樣的模式溝通，然後你們可以優化 claude.md 跟 agent.md，進行跨對話和 gpt、codex 溝通達到共識再修改」。
- **討論全文**：`.tmp/claude-agents-md-optimization/discussion.md` R1–R7（本機，不進 git）。

## 1. pi：唯讀的語意與邏輯交叉確認

- 路徑：Codex 的 MCP 工具 `pi`（pi-mcp-bridge）→ pi → ChatGPT `gpt-6.1-sol`。bridge 一律用 pi 的預設模型，所以本機用 wrapper `~/.local/bin/pi-gpt` 固定 `--model openai-codex/gpt-6.1-sol`，Codex 的 `~/.codex/config.toml` 以 `PI_BIN` 指向它（本機設定，不在 repo）。
- **pi 僅用於唯讀的語意與邏輯交叉確認，不承接實作或檔案交付任務、不改檔、不執行 CLI、不另行派工；實作與交付型派工沿用 dispatch-agents 的 launch 入口及既有注入、遮罩流程。**（工具自己的描述叫「Delegate a coding task」，所以要寫清楚「派工」指的是實作與交付，不是任何第二個模型請求。）
- 用法：Codex 下結論前先問；該輪寫 ChatGPT 的原話或摘要＋threadId，標明採納或駁回哪些。「問過 GPT」不是驗收，也不是共識票。

## 2. 簽字資格（本次設定）

- 本次設定 ChatGPT 與 Codex 是同一個模型（本人選的）。它可以協助推演與取捨，但**沒有獨立簽字資格**，不是第三方。這是本次設定的資格判定，不是「GPT 在任何設定都不能跨模型複審」。
- **鐵律 17**：Codex 執行的 delete、作為刪除依據的 `SUPERSEDED`／`COVERED` 裁決，不能用這個 GPT thread 填 `cross_model_review`，仍需 Claude 複審（`docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`）。
- **Claude 就是 Claude Code**：經 pi 呼叫 Claude 會算 Anthropic 的額外用量，本人裁決不花，所以 Claude 不經 pi。兩個 Claude 對話（例如 test-c1、test-7b）各自寫、各自簽、各自負責，但模型方合計仍是一方，不能補滿鐵律 7 的「Codex＋Claude」，也不能替對方簽。
- 鐵律 6／7／12 其餘不變。

## 3. 程式碼定位

- **Codex**：MCP `codebase-memory-mcp` 先行（`search_graph`／`trace_path`／`get_code_snippet`）。候選路徑確定後、引用圖譜前，對全部證據 paths 批次跑 `check_index_coverage`（否定／窮盡結論含 scopes）；有缺口或版本不符就讀相關 source（指定 base 用 `git show <SHA>:<path>`）。
- **Claude**：本機 router 提示由使用者層級 hook 注入，所以 CLAUDE.md 只寫盲點；沒有 MCP 的 checkout 照樣讀 source，不因此卡住。
- **盲點（雙方共用）**：圖譜「零呼叫者／不存在」不是結論——要另以 `git grep` 與相關 source 核對當值傳遞、間接呼叫及子程序入口；查無字串不等於不存在；陰性證據要標 revision 與搜尋範圍（ignored、untracked、獨立 repo、動態 discovery 不能憑主 repo 一次零命中宣稱不存在）。實例：Codex R3 遇到 coverage clean，但圖譜的檔是工作樹版本、跟指定 base 不同。

## 4. 落點

- `CLAUDE.md` §情境觸發：「語意與邏輯交叉確認」「查程式碼／除錯」各一行；Debug Protocol P1 補「有掛且可用時，定位先走 codebase-memory」。
- `AGENTS.md`：新增「協作入口」一節；資料誠實那節的注入說明更正（入口含 `launch-claude.sh`；inline 由 `launch-claude.sh` 與 bridge 注入；`launch-qwen.sh` 仍在但不派）；工具路由回到「美股／ADR／指數」並明寫工具缺口（followups #32）；Notion 兩句同義規則合併（保留 exact page、narrow、再 fetch、block order／counts、非自己改的就 stop／report）。
- `.claude/skills/dispatch-agents/SKILL.md`：Qwen 標停用、加 pi 一節；另一個 commit 加「派工後掛背景終態通知、通知不等於驗收」。
- `scripts/lib/agent-data-integrity-preamble.md`：fetch-us 那句同步改成「工具尚未符合本條 gate（followups #32）……逐檔自檢」，跟 AGENTS.md 一致。
- `agent-bridge-standalone/project-status.json` improvements：派工佔用的原子化 runner（另案）。why：2026-10-04 兩次失守——協調檔的插隊行被漏讀、之後連派四輪；等待殼層被時間上限停掉，「跑完」那行沒寫，另一方收不到釋放訊號。

## 5. 已知缺口（另案）

- `fetch-us-market.py`（self-media repo）只在**全部** symbol 都沒涵蓋目標日時才中止，先印各檔數字；preamble 原先寫的「沒涵蓋就 ABORT、不給數字」是 gate 的要求，工具要跟上（每一檔都要涵蓋）。規則不降。修好前 AGENTS.md 與 preamble 明寫「工具尚未符合本條 gate（followups #32）」並要求逐檔自檢；這行字不算修好（owner＝test-7b lane，另案、另 review）。
  - **2026-10-04 補記（已修）**：self-media `f15e1e9` 起，工具先抓完全部代碼，任一檔抓取失敗、無資料、未涵蓋目標日，或收盤價不合法（非數字、bool、非有限、≤0、四捨五入後非正）／漲跌幅非有限，就 exit 2、整次不印行情數值；零檔也中止。測試 `podcast/tests/test_fetch_us_market.py`（`test:python` 範圍），三個新檢查各自拿掉都會紅。Codex 在 EP59 複審 R1–R3 審過（R3 三維度 10／10／10），AGENTS.md 與 preamble 那句依 R3 逐字修文替換並加註版本。self-media 該 commit 尚未 push，其他 checkout 若是舊版仍要逐檔自檢。
