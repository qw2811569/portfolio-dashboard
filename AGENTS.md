# Codex Workspace Rules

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
Herdr 工作流見 `docs/decisions/2026-11-13-herdr-workflow.md`。

## 協作入口（Pi；2026-11-27）

- repo 派工以 `/Volumes/JCV-Projects/tools/PI-WORKFLOW.md` 為準，優先於下方生成區塊等牴觸的舊規則。助理用 Pi 套 Claude，先複述需求、寫施工單、派工與收審查，不自己寫程式。施工單放 `/Volumes/JCV-Projects/tools/briefs/`，列准改檔案、測試及禁止事項；Pi 無權限模式，不讀或印 `.env*`、token、金鑰，不碰正式機。
- 執行者走 `hc run … pi --provider openai-codex`，一票一可見終端及獨立 worktree。P3 正式製作線相關檔案在 repo 內的修改也走這個入口，仍須列入施工單授權範圍。跑測試、開 PR（含 `## Authorized scope`、`git diff --name-only` 對清單），末行回 `DONE <PR 網址>`，不自行合併。
- L1／L2 小改免 Codex 審查；L3 由助理收 `codex exec -s read-only … </dev/null` 審查，按 `VERDICT` 交回修。第二輪仍有 blocker 就停下回報；只剩 major、沒有 blocker 就回修並自動進第三輪；第三輪仍有 blocker／major 就交使用者決定。鐵律 17 的跨模型複審仍由助理（Claude）讀最終 diff 簽字。最終 head 的 CI 全綠，L3 另須 0 blocker／0 major，助理依鐵律 4 合併；main 紅燈時暫停一般合併。
- **查程式碼／除錯** → MCP `codebase-memory-mcp` 先行（`search_graph`／`trace_path`／`get_code_snippet`）；候選路徑確定後、
  引用圖譜前，對全部證據 paths 批次跑 `check_index_coverage`（否定／窮盡結論含 scopes）；有缺口或版本不符以相關 source
  補查（指定 base 用 `git show <SHA>:<path>`），「零呼叫者／不存在」另跑 `git grep` 並查間接引用／子程序入口，
  零字面命中不證明不存在；陰性證據要標 revision 與搜尋範圍。
- 新流程及舊決策取代範圍：`docs/decisions/2026-11-27-pi-workflow.md`；查碼與同模型簽字邊界仍見 `docs/decisions/2026-10-04-pi-collaboration-entry.md` §2–3。正式機請求寫到 `/Volumes/JCV-Projects/tools/prod-requests/`，依該目錄 `README.md` 交 MacBook Home Assistant。送單不等於授權；操作前須核對本人明確授權及範圍。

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

<!-- prettier-ignore-start -->

<!-- jcv-work-order:begin -->
<!-- generated from qw2811569/jcv-agent-bridge:workflow/AGENTS.shared.md; sha256=44525a13a47f4f004cd8966060858a11109f628c0c3ffd469c225a1d2e6b4b81 -->
## 共用 Herdr 任務規則

規則版本：JCV-HERDR-20261127-v4。載入驗證碼：HERDR-20261127。
本段由 P2 `workflow/AGENTS.shared.md` 產生，勿在各 repo 手改。

- 各 repo 由 `asst-<repo>`（Pi 套 Claude）派工，執行者用 Pi 套 Codex 施工，Codex 只讀審查。同一來源不重複派工。
- 沿用既有 issue／施工清單與授權範圍。任務附目標、必要背景、程式位置、驗收、依賴及短續做紀錄；只存結論與證據位置，不複製聊天歷史、不另行重企畫產品。
- 一個執行者同時一張任務，在該票獨立分支／worktree 施工；不得回退他人修改或擴大寫入範圍。跨 repo 配合交由對方的 `asst-<repo>` 另行派工。
- 審查依 `~/.config/jcv-workflow/installation.json` 的 sourceRoot 下 `workflow/review-policy.md`（JCV-REVIEW-20261127-v2）分級：有效 L1/L2 在原必要同 head checks／證據完整時免逐票 AI review；L3 保留一次合格獨立 review。未知或影響不明從嚴，施工者不得自行降級；原指定 Claude／跨模型／領域門保留，同模型獨立 review 不算跨模型簽字。
- 執行者交付需 commit、PR、實跑測試、proof 及短續做紀錄，最後一行回報 `DONE <PR 網址>`，不自行合併。有效 L1/L2 免逐票 Codex 審查；L3 由 Codex 只讀審查，須達 0 blocker、0 major。第 2 輪仍有 blocker 就交本人；若只剩 major（無 blocker），自動進第 3 輪，第 3 輪仍有 blocker 或 major 才交本人。CI 與必要審查只對同一 head SHA 有效；head 變更須重跑完整 CI 並重做必要審查。免審不免 CI／native／原負件或其他原驗收門。
- 本人授權助理在同一 head SHA 的 CI 全綠、通過原驗收門且符合上一條的分級審查要求後自動合併。先跑 `gh pr update-branch <N>`；若更新失敗（如衝突、權限不足），停止、不合併。合併前須立刻重新 fetch，確認最新 base 分支（多數 repo 是 `origin/main`） 是該 PR head 的祖先，並確認同一 head 的 CI 全綠。若該 repo 的 CI 已有 up-to-date 檢查，同一 head 的這項檢查也必須為綠。不得跳過任何已有但缺少結果或未通過的檢查。上述條件都通過才跑 `gh pr merge <N> --squash --match-head-commit <sha>`；否則先 `gh pr update-branch <N>` 再重新驗證。已知限制：伺服器端沒有分支保護，從確認到合併之間仍有短暫空窗，base 分支可能前進。不得自行部署、force push、關閉原驗收門或擴大 scope。缺依賴一次列明，沿用已授權範圍，不反覆要求同一批准。
<!-- jcv-work-order:end -->

<!-- prettier-ignore-end -->
