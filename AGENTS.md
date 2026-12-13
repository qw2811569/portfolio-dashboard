# Codex Workspace Rules

共通工作規則（角色、審查、合併、部署、機器與資料）看 `/Volumes/JCV-Projects/tools/WORKFLOW.md`。本檔只寫這個 repo 自己的規則。

核對 `WORKFLOW.md` 2026-12-13 版時，執行 `shasum -a 256 /Volumes/JCV-Projects/tools/WORKFLOW.md`。若無法讀取原檔，改用工作樹副本 `shasum -a 256 .tmp/WORKFLOW.md`。預期 SHA-256 為 `962ea0bc62bdae35ad66cdef1a109ddaaed0f05e95291644699810e4a390c9a0`。雜湊不符或兩者皆讀不到，須停止並回報，不得沿用舊規則。

**本檔不是獨立的規則權威。** 專案行為規則的單一來源是 `CLAUDE.md`（層1 路由）
→ `docs/decisions/`（全文）→ `.claude/skills/`（操作流程）。本檔補 Codex 需要自動載入的
協作紀律、資料誠實鐵律可注入版本與這台 Mac 的 Notion 操作紀律；不複製各領域 SOP。
與 `CLAUDE.md` 衝突時 `CLAUDE.md` 贏。

開工先讀 `CLAUDE.md` 的「Session 開頭先讀」那七項（含 `docs/NOW.md`、
`docs/decisions/index.md`、待修 bug backlog）。`docs/AI_COLLABORATION_GUIDE.md`
是次讀，不確定知識庫狀態時才翻。

## Codex 主責紀律（2026-09-09 使用者回饋）

- **先交使用者此刻要用的成品。** 要錄音就先完成整稿；查證、圖卡、工程修復可獨立時立即開 Herdr 任務，避免讓後製卡住錄音。先說清楚主責與交付，不把主持人變成逐項催辦的專案經理。
- **以整體體驗驗收。** 補齊五項要求不等於成品好用；重要插入、改題或重排後，重新檢查整份輸出。檔案存在、schema PASS、雜湊一致與模型自評分數，各自只證明其實際驗證範圍。
- **一份成品有一位整合者。** 平行分工用來查證與反駁，不把各 agent 寫好的片段直接拼成主稿。Cowork 主筆時由它取捨及重排；Codex 急件代修即承擔最後整體驗收，舊版審核不能沿用。
- **先驗能力，再設計限制。** 分清 Cowork、Claude Code、原生 sub-agent、MCP 與本機／雲端；先看現行官方文件及實際工具回傳。專案分工限制不能說成產品做不到，缺某模式的工具也不等於整個產品沒能力。
- **重複工作接入真正入口。** 沿用既有排程、runner、狀態與教訓紀錄，驗一次無逐步人工提示的實際消費路徑。文件已改、手動補救成功與自然排程成功分開回報；尚缺哪個外部步驟就明說。
- **收到負評先找系統原因。** 回查最後交付版本、修改過程與既有規範，先修責任、順序或驗收缺口；不靠堆禁詞、更多表單或更多審稿輪數掩蓋問題。Podcast 細則只維護 `docs/self-media/podcast/editorial-method.md` 與 `cowork-workflow.md`；已錄作品、本人交易與公開舊主張保留原事實。

## ⚠️ 資料誠實鐵律（外部數據／日期 · 2026-07-17 EP38 年份事故後立 · 全 LLM 適用）

事故：手算 epoch 時間戳誤成 2025 年 → Yahoo 回去年美股 → 「美股沒跌」假結論 → 推翻正確原研究。防呆硬 gate：

1. **禁手算 epoch／時間戳**。日期用 `YYYY-MM-DD` 交 datetime 轉；輸出每列必印**完整西元年＋星期**（`2026-07-16(Thu)`），不得省成 `07/16`。
2. 抓美股／ADR／指數走 `fetch-us-market.py`（`--expect <目標交易日>`）。工具先驗全部代碼：任一檔抓取失敗、無有效資料、未涵蓋目標交易日（含年份不符），或檢出非法收盤價（含四捨五入後不是有限正數）／非有限漲跌幅，就 ABORT exit 2，整次不印任何行情數值；零檔也中止。（這是 self-media `f15e1e9` 起的行為；更舊的版本只在全部代碼都沒涵蓋時才中止，遇到舊版要逐檔自檢、任一檔不符就停。）操作者仍須逐檔核對目標交易日、回傳年份及資料口徑，並與官方／第二來源及當日新聞交叉確認；G3 不證明行情本身已獲雙證。**該工具住在獨立的 self-media repo（本 repo 的 `docs/self-media/` 掛的是另一個 git repo），fresh clone 不會有**；環境裡找不到時不得改用手算，改為明講缺工具並停下。
3. 新數據與已知事實矛盾（明明有崩盤、資料卻平靜）→ 預設「我查錯了」，停下重驗，禁止用敘事合理化可疑數據。
4. 發布數字前官方／第二源 ＋ 當日新聞至少雙證；口徑標清楚（億 vs 張、報酬指數 vs 價指數、對加權 vs 對櫃買）。
5. 推翻已驗結論＝真決策，不得單方拍板；把疑點交叉給其他 agent。

資料誠實鐵律：`scripts/lib/agent-data-integrity-preamble.md`。Herdr 不注入 preamble；`CLAUDE.md` 同步提供 pointer。
產品程式保留的 launcher 注入範圍與接線見 `docs/decisions/2026-07-27-agent-brief-preamble-injection.md`；
`docs/decisions/2026-11-13-herdr-workflow.md` 僅供查閱 Herdr 不注入 preamble 的背景。該決策的派工、審查、合併規則自 2026-12-14 起由 `WORKFLOW.md` 取代，推翻紀錄見 `docs/decisions/2026-12-14-workflow-md-supersedes-pi.md`。

## 協作入口

- 本專案的合併紀律與跨模型複審見 `CLAUDE.md` 鐵律 4、17。
- 施工單須列准改檔案、測試及禁止事項，P3 正式製作線相關檔案也須明列授權。PR 內文須含 `## Authorized scope`，用 `git diff --name-only` 核對清單。不讀或印 `.env*`、token、金鑰，不碰正式機。
- **查程式碼／除錯** → MCP `codebase-memory-mcp` 先行（`search_graph`／`trace_path`／`get_code_snippet`）；候選路徑確定後、
  引用圖譜前，對全部證據 paths 批次跑 `check_index_coverage`（否定／窮盡結論含 scopes）；有缺口或版本不符以相關 source
  補查（指定 base 用 `git show <SHA>:<path>`），「零呼叫者／不存在」另跑 `git grep` 並查間接引用／子程序入口，
  零字面命中不證明不存在；陰性證據要標 revision 與搜尋範圍。
- 查碼與同模型簽字邊界見 `docs/decisions/2026-10-04-pi-collaboration-entry.md` §2–3。正式機請求寫到 `/Volumes/JCV-Projects/tools/prod-requests/`，依該目錄 `README.md` 交 MacBook Home Assistant。送單不等於授權；操作前須核對本人明確授權及範圍。

## Notion On This Host

- The user normally reaches this Mac remotely. Remote control is expected and
  is not evidence that Notion is disconnected.
- Notion is maintained jointly by Codex, Claude Code, and the Cowork cloud
  routine (owner ruling R052, 2026-10-01; full rules in
  `docs/decisions/2026-10-01-notion-joint-maintenance.md`). Each side uses its
  own connection and never copies another side's credentials.
- Codex uses the MCP server named `notion`. It is a token-backed stdio server
  so it does not depend on macOS Keychain UI access. Do not route Codex's own
  Notion work through Claude, and do not hand the integration token to Claude.
- Podcast episode pages (recording and transcript pages) are written only by
  the podcast programs; no side (Cowork included) writes them directly through
  a connector. Codex or Claude may run the programs. Only the delivery job
  (`run-podcast-delivery-job.mjs`) takes the production lock; the staged and
  transcript sync tools do not, so run them by hand only when no delivery job
  is running or scheduled for that episode (a procedural rule, not a program
  guarantee). To change an episode page, review the change, edit the source
  file that program reads, then run it; no program reads edit requests from the
  review file. If a program stops with `NOTION_SOURCE_CHANGED_REVIEW_REQUIRED`,
  resolve it by hand instead of forcing it. These programs write with the
  host's local Notion credentials, not the caller's connector; whoever runs
  them must not read, print, or copy the token.
- Other pages: fetch the exact page, make a narrow update, then fetch it again
  to verify block order and counts. If the readback shows changes you did not
  make, stop and report instead of overwriting.
- Do not use the Notion desktop SQLite cache as a substitute for the live page.
- Before claiming Notion is unavailable, run `codex mcp get notion`. The
  expected transport is `stdio`, running `@notionhq/notion-mcp-server`.
- Never print `OPENAPI_MCP_HEADERS`, bearer tokens, integration secrets, or
  cookie contents.

Full recovery steps: `docs/runbooks/notion-mcp-remote-host.md`.
